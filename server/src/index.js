// Worker entrypoint: the scheduler that drives sync → lock → poll → resolve.
//
// Sized for a few testers over a season. Three cadences:
//   • injuries   — daily, hourly on game days (pre-lock decision support)
//   • scoreboard — game-state + lock detection (each tick)
//   • plays      — live PBP during game windows → resolve live matchups
//
// Run: `node src/index.js` (needs server/.env with the Supabase service key).
import { pathToFileURL } from 'node:url';
import { config } from './config.js';
import './fetchTimeout.js';   // v0.749.2: no outside call can hang the tick forever
import './espnRelay.js';   // v0.741.0 (#1446): ESPN 403s the worker; relay through fantasy-proxy
import { getState } from './sleeper.js';
import { buildPlayerIndex } from './playerIndex.js';
import { getGames, gamesToPollFrom, slateFromGames, espnCurrentWeek } from './poll/scoreboard.js';
import { pollGame, nflWeekForKickoff, nflWeekWindows } from './poll/plays.js';
import { pollInjuries } from './poll/injuries.js';
import { pollCollegeAvailability } from './poll/collegeAvailability.js';
import { sweepMembers } from './poll/members.js';
import { syncTeamOverrides, installTeamOverrides } from './poll/teamOverrides.js';
import { syncDepthChart } from './poll/depthChart.js';
import { syncHeadCoaches } from './poll/coaches.js';
import { pollRosters } from './poll/rosters.js';
import { pollMarket } from './poll/market.js';
import { sweepAdp } from './poll/adp.js';
import { sweepTrending } from './poll/trending.js';
import { sweepProjections, installLiveProjRate } from './poll/projections.js';
import { sweepXref } from './poll/xref.js';
import { sweepCollege } from './poll/college.js';
import { sweepDevyBoard } from './poll/statheadDevy.js';
import { writeCollegeScores } from './poll/collegeScores.js';
import { sweepGraduation } from './poll/graduate.js';
import { sweepDeclared } from './poll/declared.js';
import { sweepOffboardDaily } from './offboard.js';
import { sweepCollegeSlate, COLLEGE_BASE, COLLEGE_WEEKS, BOWL_BASE, bowlSchedule, etTuesdayStart } from './poll/collegeSlate.js';
import { setCollegeProjections } from '../../packages/core/src/engine/projScoring.ts';
import { sweepDynasty } from './poll/dynasty.js';
import { advanceLeagueTiers } from './tiers.js';
import { lockDueMatchups, lockDueWindows, finalizeMatchups, backfillLockAt, materializeAutoLineups, sealDueClassicPicks, teamKickoffs, autoSlotClassicLineups } from './lock.js';
import { LOCK_LEAD_MS } from '../../packages/core/src/data/nflSlate.ts';
import { normTeam } from '../../packages/core/src/data/slugMeta.ts';
import { fixTeam } from '../../scripts/espn/espnAdapter.mjs';
import { ensureSeatAgents } from './agents.js';
import { publishBullseyeCards } from './bullseye.js';
import { resolveMatchup, stampFinals, injectWeekPlays, prefetchTick } from './resolve.js';
import { sweepRescores } from './rescore.js';
import { postWeekReports, sweepRequests } from './report.js';
import { postContestRecaps } from './contestRecap.js';
import { sweepContestSubs, contestSubsEveryMs } from './contestSubs.js';
import { sweepScoreAsIs } from './scoreAsIs.js';
import { syncAllLeagues, syncWeek } from './sync.js';
import { syncCadenceAt } from '../../packages/core/src/data/syncCadence.ts';
import { regularWeekFrom } from '../../packages/core/src/data/seasonWeek.ts';
import { sweepNative } from './native.js';
import { sweepSim } from './simsweep.js';
import { sweepSeatWire } from './seatWire.js';
import { sweepVampireBites } from './vampireBite.js';
import { sweepShotgun } from './shotgun.js';
import { sweepPots } from './pot.js';
import { sweepPush } from './push.js';
import { trueupTick } from './poll/trueup.js';
import { tickSports } from './poll/sportGames.js';
import { loadAdapters, providerOf } from './sports/index.js';
import { syncSportDirectory } from './poll/sportDirectory.js';
import { sweepSportMarket } from './poll/sportMarket.js';
import { lockStartedGames, resolveSportLeagues, sportReplayClocks, refreshTeamAllowed, sportLeagues } from './sportLeague.js';
import { currentSeason } from '../../packages/core/src/sports/league.ts';
import { weekReportRelease } from '../../packages/core/src/data/weekReport.ts';
import { db } from './supabase.js';
import { ensurePods, ensureNextBullseyeBoard } from './pods.js';
import { PRESEASON, REGULAR_SEASON } from './seasonType.js';
import { setRuntimeSlate, PRESEASON_BASE, PRESEASON_WEEKS } from '../../packages/core/src/data/nflSlate.ts';

let playerIndex = null;
let lastInjuryPoll = 0;
let lastCollegeAvail = 0;
// The roster sweep's own clock. Zero means "never run", so the first tick after
// boot takes a census — a deploy is exactly when the table is most likely stale.
let lastRosterPoll = 0;
let lastMarketPoll = 0;
// ctx.tag → when this context last swept the wire. Keyed per CONTEXT rather
// than globally: two active week contexts (preseason beside the regular
// season) would otherwise take turns starving each other of an hourly slot.
const lastSeatWire = new Map();
// Weeks whose simulator ('SIM') rows this process has already purged — see the play tick.
const simPurgedWeeks = new Set();
/** Completed games' last late-pass poll time (eventId → ms). See the tick. */
const finalPolled = new Map();
const FINAL_REPOLL_MS = 10 * 60_000;
let lastSyncedWeek = null;
let lastSyncAt = 0;
let syncStartedAt = 0;   // v0.749.4: how long the running sync pass has been going
let syncing = false;
let manualSyncing = false;

const log = (...a) => console.log(new Date().toISOString(), ...a);

// ── Week contexts ────────────────────────────────────────────────────────────
// The scheduler used to hold exactly ONE current week, with preseason bolted on
// as a process-wide MODE of it (PILOT_SEASON_TYPE=1 → every DB read/write shifted
// by 100). That made the two seasons mutually exclusive: turning preseason on
// silently stopped the Sleeper sync and the pod tick, and leaving the flag set
// past the opener would have stopped Week 1 from ever locking or resolving —
// while the logs looked perfectly healthy.
//
// A CONTEXT is now { seasonType, offset, espnWeek }: which ESPN scoreboard to
// ask for, and what to add to its week number to get the BOARD week. Preseason
// keeps its +100 namespace so it can never collide with the loaded regular
// season. Each tick runs every context that currently has games, so no flag —
// and no deadline to remember — is involved.
const OFFSET_OF = { [PRESEASON]: PRESEASON_BASE, [REGULAR_SEASON]: 0, 3: 0 };

// ESPN's current week per season type, cached 30 min. Sleeper's /state/nfl week
// sits at 0 all August, so it can't drive preseason rollover; keyed by type
// because the two seasons advance independently.
const espnWeekCache = new Map();
async function espnWeekFor(season, seasonType) {
  const hit = espnWeekCache.get(seasonType);
  if (hit && Date.now() - hit.at < 30 * 60e3) return hit.week;
  const week = await espnCurrentWeek(season, seasonType).catch(() => null);
  // A failed lookup keeps the previous value rather than dropping the context.
  const next = week ?? hit?.week ?? null;
  espnWeekCache.set(seasonType, { week: next, at: Date.now() });
  return next;
}

/** First kickoff of regular-season week 1, cached for the process. ESPN answers
 *  correctly when asked with an EXPLICIT `week=1`; it is only the
 *  un-parameterised call whose week number drifts through August. Week 1's
 *  fixtures do not move, so this is fetched once and kept. */
let week1KickoffMs;
async function week1Kickoff(season) {
  if (week1KickoffMs !== undefined) return week1KickoffMs;
  try {
    const g = await getGames(season, 1, REGULAR_SEASON, 24 * 3600e3);
    const ks = g.map((x) => x.kickoffMs).filter(Number.isFinite);
    week1KickoffMs = ks.length ? Math.min(...ks) : null;
  } catch { week1KickoffMs = null; }   // unknown, not zero — the rule handles null
  return week1KickoffMs;
}

/** The regular-season week everything non-preseason keys off.
 *
 *  v0.320.0: this used to be "Sleeper's week, else ESPN's, else 1", and the
 *  middle term is wrong for the six weeks of every year when it is the only
 *  term available. Sleeper sits at 0 all August, and ESPN's regular-season
 *  scoreboard called WITHOUT a `week` parameter reports a number that drifts
 *  forward with the calendar (2 on 19 Aug, 3 on 20 Aug) over a 100-event bag
 *  spanning January playoffs to September. The worker was mirroring rosters
 *  into weeks 2, 3, 4 — weeks nobody can open — while WEEK 1 went unwritten.
 *  See `regularWeekFrom` (core) for the rule and its tests. */
async function regularWeek(season) {
  let sleeperWeek = null, sleeperSeasonType = null;
  // BOTH FIELDS, ALWAYS. `week` alone is the preseason week during August and
  // reading it as a regular-season week is the bug this replaced.
  try { const st = await getState(); sleeperWeek = Number(st.week); sleeperSeasonType = st.season_type ?? null; }
  catch { /* Sleeper down — the rules below cover it */ }
  // Only reach for the kickoff when Sleeper cannot answer — in season the first
  // rule wins and this costs nothing.
  const needGuard = !((sleeperSeasonType === 'regular' || sleeperSeasonType === 'post')
                      && Number.isFinite(sleeperWeek) && sleeperWeek >= 1);
  const [espnWeek, k1] = await Promise.all([
    needGuard ? espnWeekFor(season, REGULAR_SEASON) : Promise.resolve(null),
    needGuard ? week1Kickoff(season) : Promise.resolve(null),
  ]);
  const choice = regularWeekFrom({ sleeperWeek, sleeperSeasonType, espnWeek, week1KickoffMs: k1, nowMs: Date.now() });
  if (choice.reason !== lastWeekReason) {
    log('regular week:', choice.week, `(${choice.reason})`);
    lastWeekReason = choice.reason;
  }
  return choice.week;
}
let lastWeekReason = null;

/** PURE: which contexts to run, given the two week numbers already looked up.
 *  Split out from the I/O so the policy is testable without a network — the
 *  scheduler's whole "which season am I in" decision lives here.
 *
 *  The regular season is always in (it needs lock_at backfill and pod pairing
 *  long before its first kickoff). Preseason joins while ESPN reports a preseason
 *  week in range, and is listed FIRST because in August it's the one with live
 *  games. A forced season type collapses to exactly that one context. */
export function contextsFor(forcedSeasonType, regWeek, preWeek) {
  if (forcedSeasonType != null) {
    const st = forcedSeasonType;
    const week = st === REGULAR_SEASON ? regWeek : preWeek ?? 1;
    return [{ seasonType: st, offset: OFFSET_OF[st] ?? 0, espnWeek: week }];
  }
  const ctxs = [{ seasonType: REGULAR_SEASON, offset: 0, espnWeek: regWeek }];
  if (preWeek != null && preWeek >= 1 && preWeek <= PRESEASON_WEEKS) {
    ctxs.unshift({ seasonType: PRESEASON, offset: PRESEASON_BASE, espnWeek: preWeek });
  }
  return ctxs;
}

/** Every week context worth polling right now. A context whose games are all
 *  complete does no work inside the tick, so the set narrows on its own as
 *  August ends — there is nothing to switch off. */
async function activeContexts(season) {
  const forced = config.forcedSeasonType;
  const [regW, preW, cfbW] = await Promise.all([
    forced != null && forced !== REGULAR_SEASON ? Promise.resolve(1) : regularWeek(season),
    forced === REGULAR_SEASON ? Promise.resolve(null) : espnWeekFor(season, forced ?? PRESEASON),
    forced != null ? Promise.resolve(null) : collegeWeek(season),
  ]);
  const bowlW = forced == null && await collegeInUse() ? await currentBowlWeek(season).catch(() => null) : null;
  return withCollege(contextsFor(forced, regW, preW), cfbW, bowlW);
}

// BOWLS (0375): ESPN's one postseason week, bucketed into board weeks 216+,
// cached 30 min. The bowl context replaces the regular college one from the
// Tuesday that starts bowl season until the last bowl is final.
let bowlHit = null;
async function bowlGames(season) {
  if (!bowlHit || Date.now() - bowlHit.at > 30 * 60e3) {
    const games = await getGames(season, 1, 3, 0, 'college').catch(() => null);
    bowlHit = { sched: games ? bowlSchedule(games) : (bowlHit?.sched ?? []), at: Date.now() };
  }
  return bowlHit.sched;
}
async function currentBowlWeek(season) {
  return bowlWeekNow(await bowlGames(season), Date.now());
}
/** PURE: the bowl board week being played now — from the Tuesday that opens
 *  bowl season, the first bowl week with a game not yet final; null before
 *  bowl season or once every bowl is over. */
export function bowlWeekNow(sched, nowMs) {
  if (!sched?.length) return null;
  if (nowMs < etTuesdayStart(Math.min(...sched.map((g) => g.kickoffMs)))) return null;
  const weeks = [...new Set(sched.map((g) => g.boardWeek))].sort((a, b) => a - b);
  return weeks.find((w) => sched.some((g) => g.boardWeek === w && !g.completed)) ?? null;
}

/** PURE (0371): the college context joins at board week 200 + N while ESPN's
 *  college regular season is in weeks 1..15 and some league uses the college
 *  calendar (collegeWeek answers null otherwise). Last, so the NFL ticks first. */
export function withCollege(ctxs, cfbWeek, bowlWeek = null) {
  // Bowl season (0375) replaces the regular college context: its games come
  // from the bowl schedule at board week 216+.
  if (bowlWeek != null) return [...ctxs, { seasonType: 3, offset: 0, espnWeek: bowlWeek - BOWL_BASE, boardWeek: bowlWeek, sport: 'college' }];
  if (cfbWeek == null || cfbWeek < 1 || cfbWeek > COLLEGE_WEEKS) return ctxs;
  return [...ctxs, { seasonType: REGULAR_SEASON, offset: COLLEGE_BASE, espnWeek: cfbWeek, sport: 'college' }];
}

// ESPN's current college week, cached 30 min — and null (no context at all)
// unless a league is on the college calendar, checked every 10.
let cfbWeekHit = null, cfbInUseHit = null;
async function collegeInUse() {
  if (!cfbInUseHit || Date.now() - cfbInUseHit.at > 10 * 60e3) {
    const { data, error } = await db().rpc('college_calendar_in_use');
    cfbInUseHit = { on: error ? (cfbInUseHit?.on ?? false) : !!data, at: Date.now() };
  }
  return cfbInUseHit.on;
}
async function collegeWeek(season) {
  if (!(await collegeInUse())) return null;
  if (!cfbWeekHit || Date.now() - cfbWeekHit.at > 30 * 60e3) {
    const w = await espnCurrentWeek(season, REGULAR_SEASON, 'college').catch(() => null);
    cfbWeekHit = { week: w ?? cfbWeekHit?.week ?? null, at: Date.now() };
  }
  return cfbWeekHit.week;
}

// MIXED LEAGUES (0372): are there any (10 min), and the NFL week windows a
// college kickoff maps into (30 min; nfl_week_window's rule in SQL).
let mixedHit = null, nflWindowsHit = null;
async function mixedLeaguesExist() {
  if (!mixedHit || Date.now() - mixedHit.at > 10 * 60e3) {
    const { data, error } = await db().rpc('mixed_leagues_exist');
    mixedHit = { on: error ? (mixedHit?.on ?? false) : !!data, at: Date.now() };
  }
  return mixedHit.on;
}
async function cachedNflWeekWindows(season) {
  if (!nflWindowsHit || Date.now() - nflWindowsHit.at > 30 * 60e3) {
    const { data, error } = await db().from('nfl_slate').select('week,kickoff')
      .eq('season', String(season)).gte('week', 1).lte('week', 18);
    const by = new Map();
    for (const r of data ?? []) {
      const t = Date.parse(r.kickoff); if (!Number.isFinite(t)) continue;
      const e = by.get(r.week) ?? { lo: t, hi: t };
      e.lo = Math.min(e.lo, t); e.hi = Math.max(e.hi, t); by.set(r.week, e);
    }
    const windows = nflWeekWindows([...by.entries()].map(([week, e]) => ({ week, first: e.lo, last: e.hi })));
    nflWindowsHit = { windows: error ? (nflWindowsHit?.windows ?? []) : windows, at: Date.now() };
  }
  return nflWindowsHit.windows;
}

// Schools with a rostered player in a college-calendar league (0371), cached
// 5 min: the college context polls only their games out of ~60 a Saturday.
let liveSchoolsHit = null;
async function collegeLiveSchools() {
  if (!liveSchoolsHit || Date.now() - liveSchoolsHit.at > 5 * 60e3) {
    const { data, error } = await db().rpc('college_live_schools');
    liveSchoolsHit = { set: error ? (liveSchoolsHit?.set ?? new Set()) : new Set((data ?? []).map(String)), at: Date.now() };
  }
  return liveSchoolsHit.set;
}

/** Is any game in the tick's pooled slate live, or within ~24h of kickoff? Drives
 *  the injury cadence (hourly near games, daily otherwise). */
/** How often to poll injuries right now: the daily cadence, the game-day
 *  cadence inside a day of a game, and a ramp into the next kickoff. */
export function injuryPollEvery(games, now = Date.now()) {
  const next = Math.min(...games.map((g) => g.kickoffMs).filter((k) => Number.isFinite(k) && k > now));
  const untilKick = Number.isFinite(next) ? next - now : Infinity;
  if (untilKick <= config.injuryRampNearMs) return config.injuryPollNearMs;
  if (untilKick <= config.injuryRampMs) return config.injuryPollRampMs;
  return gameDay(games, now) ? config.injuryPollGamedayMs : config.injuryPollDailyMs;
}

/** How stale Sleeper's injury directory may be (v0.561.2): the game-day
 *  clock on a game day, else undefined (the poller's own 6h). */
export function sleeperInjuryTtl(games, now = Date.now()) {
  return gameDay(games, now) ? config.sleeperInjuryGamedayMs : undefined;
}

function gameDay(games, now = Date.now()) {
  return games.some((g) => g.state === 'in' || (g.kickoffMs && g.kickoffMs - now < 24 * 3600e3 && g.kickoffMs - now > -6 * 3600e3));
}

/** Auto weekly sync: mirror every configured league's schedule + lineups. Fires on
 *  boot and thereafter on the cadence below (to catch lineup changes before lock). Guarded against overlap — at ~100 leagues a sync can run
 *  longer than one play tick, so it lives on its own (slower) interval.
 *
 *  Always the REGULAR-season week, and no preseason early-return. Sleeper has no
 *  preseason pairings, so there is nothing to mirror at an offset week — but the
 *  old version turned that into "skip the sync entirely while preseason is on",
 *  which meant a league that DRAFTED in August got no rosters until someone ran
 *  the CLI by hand. Syncing the regular-season week is both correct and the thing
 *  that fixes that.
 *
 *  v0.319.0: the gap between syncs is no longer a constant. See
 *  `syncCadenceAt` — 20 minutes through the overnight waiver window, hourly
 *  otherwise, and tightening from two hours before each kickoff to one minute
 *  at lock.
 *
 *  WEEK ROLLOVER IS NO LONGER ITS OWN TRIGGER, and does not need to be. It used
 *  to force a sync so a new week's pairings landed promptly; now the cadence
 *  itself is at worst hourly, and a rolled week self-corrects on the first due
 *  tick — every kickoff for the previous week is in the past, so the ramp goes
 *  quiet and the hourly rung fires. Rollover happens midweek, far from any
 *  kickoff, which is precisely when an hour of lag costs nothing. */
/** Every current-season Sleeper league (0422's sleeper_leagues_for_sync),
 *  plus whatever PILOT_LEAGUE_IDS still names. Before 0422 the env list was
 *  the whole set, so a league nobody added to fly.toml never synced; a league
 *  anyone can now bring in on their own must sync without a deploy. The RPC
 *  missing (migration not yet applied) falls back to the env list alone. */
async function leagueIdsToSync(season) {
  const ids = new Set(config.leagueIds);
  try {
    const { data, error } = await db().rpc('sleeper_leagues_for_sync', { p_season: season });
    if (error) throw error;
    for (const r of data ?? []) if (r.sleeper_league_id) ids.add(String(r.sleeper_league_id));
  } catch (e) { log('sync: league list from db unavailable —', e.message); }
  return [...ids];
}

async function syncTick() {
  if (syncing) return;
  const now = Date.now();

  // ── THE CADENCE DECISION (v0.319.0), BEFORE ANY NETWORK CALL ────────────
  // Fixtures come from the opt-in scoreboard cache, so this runs every 30s for
  // the price of some arithmetic. Keyed on the LAST SYNCED WEEK rather than a
  // fresh `regularWeek()` — that is an ESPN round trip, and the week is only
  // needed here to say which kickoffs to read. Before the first sync there is
  // no week yet, and none is needed: `lastSyncAt` is 0, so the boot sync fires
  // unconditionally and establishes it.
  let cadence = { intervalMs: config.syncFloorMs, reason: 'boot' };
  if (lastSyncAt) {
    let kickoffs = [];
    if (lastSyncedWeek != null) {
      try {
        const fixtures = await getGames(config.season, lastSyncedWeek, config.seasonType, config.fixtureCacheMs);
        kickoffs = fixtures.map((g) => g.kickoffMs).filter(Number.isFinite);
      } catch (e) {
        // Fixtures unavailable is not a reason to stop syncing — it is a reason
        // to fall back to the schedule that needs no fixtures at all.
        log('sync cadence: fixtures unavailable —', e.message);
      }
    }
    cadence = syncCadenceAt(now, kickoffs);
    // WEEKLY_SYNC_MS pins the pre-v0.319.0 flat behaviour if it is ever needed;
    // the floor stops a mis-set ramp from hammering Sleeper.
    const pinned = config.weeklySyncRefreshMs;
    const intervalMs = Math.max(config.syncFloorMs, pinned || cadence.intervalMs);
    if (now - lastSyncAt < intervalMs) return;
    cadence = pinned ? { intervalMs, reason: 'pinned by WEEKLY_SYNC_MS' } : { ...cadence, intervalMs };
  }

  const season = config.season;
  const ids = await leagueIdsToSync(season);
  if (!ids.length) { lastSyncAt = now; return; }
  const week = await regularWeek(season);
  syncing = true; syncStartedAt = Date.now();
  try {
    const r = await syncAllLeagues(week, season, playerIndex, ids);
    const took = Date.now() - now;
    lastSyncedWeek = week; lastSyncAt = Date.now();
    log('weekly sync: week', week, '—', `${r.ok}/${r.total} leagues`,
      `(${cadence.reason}, every ${Math.round(cadence.intervalMs / 60_000)}m, took ${(took / 1000).toFixed(1)}s)`);
    // A pass that outruns its own cadence is not broken — the non-reentrancy
    // guard absorbs the next firing — but it means the schedule above is
    // aspirational rather than real, and that should be visible in the log
    // rather than inferred from timestamps weeks later.
    if (took > cadence.intervalMs) {
      log(`weekly sync WARNING: pass took ${(took / 1000).toFixed(1)}s but the cadence asks for one every`,
        `${Math.round(cadence.intervalMs / 60_000)}m — raise SYNC_FLOOR_MS or reduce league count`);
    }
  } catch (e) { log('weekly sync error', e.message); }
  finally { syncing = false; }
}

/** MANUAL REFRESH (0204): service whatever a manager asked for.
 *
 *  The client cannot call Sleeper for us and this worker has no HTTP surface,
 *  so a button writes a `sync_request` row and this drains it on the tick that
 *  is already running. It calls the SAME `syncWeek` the scheduled path calls —
 *  one code path, two triggers — so the manual and automatic refreshes cannot
 *  drift apart.
 *
 *  Its own loop rather than a step inside `tick()`: a Sleeper round trip must
 *  never stretch a play tick, and a request that throws must not take the live
 *  board down with it. Every outcome is written back to the row, including the
 *  failures, because the button is showing a manager what happened.
 */
async function manualSyncTick() {
  if (manualSyncing) return;
  const { data: reqs } = await db().from('sync_request')
    .select('league_id, requested_at')
    .is('finished_at', null)
    .order('requested_at', { ascending: true })
    .limit(5);                                   // a burst is drained over a few ticks, not in one
  if (!reqs?.length) return;
  manualSyncing = true;
  try {
    const season = config.season;
    const week = await regularWeek(season);
    for (const r of reqs) {
      // Claim it first. A crash mid-sync then leaves a row with started_at set
      // and finished_at null, which reads as "in flight" rather than silently
      // re-running on every tick forever.
      await db().from('sync_request').update({ started_at: new Date().toISOString() })
        .eq('league_id', r.league_id).is('started_at', null);
      const { data: lg } = await db().from('league')
        .select('sleeper_league_id, provider').eq('id', r.league_id).single();
      let ok = false, note = null;
      if (!lg || lg.provider !== 'sleeper' || !lg.sleeper_league_id) {
        note = 'not a Sleeper league';           // the RPC guards this too; belt and braces
      } else {
        try {
          await syncWeek(lg.sleeper_league_id, week, season, playerIndex);
          ok = true; note = `week ${week}`;
        } catch (e) { note = String(e?.message ?? e).slice(0, 200); }
      }
      await db().from('sync_request')
        .update({ finished_at: new Date().toISOString(), ok, note })
        .eq('league_id', r.league_id);
      log('manual sync', r.league_id, ok ? 'ok' : `failed — ${note}`);
    }
  } catch (e) { log('manual sync tick error', e.message); }
  finally { manualSyncing = false; }
}

/** How often a complete-but-unreported week's finals are re-resolved. */
const RESTAMP_MS = 10 * 60_000;
const lastRestamp = new Map();   // week → ms of the last re-stamp
const releaseCache = new Map();  // `${season}:${week}` → the report's release instant
/** The week's 4 AM Eastern release (core's rule), off its last kickoff. */
async function reportReleaseAt(week, season) {
  const key = `${season}:${week}`;
  if (releaseCache.has(key)) return releaseCache.get(key);
  const { data } = await db().from('nfl_slate').select('kickoff')
    .eq('week', week).eq('season', String(season)).order('kickoff', { ascending: false }).limit(1);
  const at = weekReportRelease(data?.[0]?.kickoff ? Date.parse(data[0].kickoff) : null);
  releaseCache.set(key, at);
  return at;
}

/** One context's pass: fetch its scoreboard, then lock → poll → resolve →
 *  finalize at its BOARD week. Returns the games it saw (the caller pools them
 *  for the injury cadence) — or null when the context has nothing live. */
/** CLOSE A WEEK whose games are all complete: flip the last 'live' matchups
 *  to 'final', stamp their finals, and (regular season) post the weekly
 *  report. Called from the current context's completed branch, and — since
 *  v0.393.3 — for the PRIOR week on every tick: Sleeper rolls its week on
 *  Tuesday morning, and a Monday-night final that lands after the roll used
 *  to belong to a week nobody ticked any more. Week 1's report never posted
 *  for exactly that reason. */
async function closeWeek(tag, week, games, season, regular) {
  // Unmanaged seats resolved at the close rank college players too (0373) —
  // even on a cold start, before any live tick installed their lines.
  await installCollegeProj(week);
  const slate = slateFromGames(games);
  setRuntimeSlate(week, slate.map((g) => ({ away: g.away, home: g.home, aScore: 0, hScore: 0, win: g.win, kickoff: g.kickoff ? Date.parse(g.kickoff) : undefined })));
  // A SHORT SCOREBOARD IS NOT A FINISHED WEEK (v0.457.0). Both callers gate on
  // `games.every((g) => g.completed)`, and that is vacuously TRUE over a list
  // missing the game still being played — which is how a week-2 report went
  // out mid-Monday-night with the Rams game still on, freezing every final in
  // the league 35 points light. The schedule is the second opinion: fewer
  // games in hand than the slate says the week has, and the week is not over,
  // whatever the games we DID get say about themselves.
  const { count: slateGames } = await db().from('nfl_slate')
    .select('*', { count: 'exact', head: true }).eq('week', week).eq('season', String(season));
  if (slateGames && games.length < slateGames) {
    log(`[${tag}] NOT closing: scoreboard has ${games.length} of ${slateGames} scheduled games`);
    return;
  }
  // THE LAST GAME GETS ITS FINAL PASS TOO (v0.533.0). Finals are re-polled
  // only from the live loop, which a week stops reaching the moment every game
  // reads completed — so Monday night's last plays and its game-summary rows
  // (points/yards allowed, the coaches' result) could be missed for good.
  // Until the report goes out, every final is re-polled here on the same
  // FINAL_REPOLL_MS cadence; after release the week is frozen anyway.
  {
    const due0 = regular ? await reportReleaseAt(week, season) : 0;
    if (due0 > 0 && Date.now() < due0) {
      const finals = games.filter((g) => g.completed && (finalPolled.get(g.eventId) ?? 0) <= Date.now() - FINAL_REPOLL_MS);
      let wrote = 0;
      for (const g of finals) {
        finalPolled.set(g.eventId, Date.now());
        try { wrote += await pollGame(g.eventId, week, playerIndex); } catch (e) { log(`[${tag}] final pass`, g.eventId, e.message); }
      }
      if (finals.length) log(`[${tag}] final pass:`, finals.length, 'games,', wrote, 'rows');
    }
  }
  const f = await finalizeMatchups(week, true);
  if (f) log(`[${tag}] finalized`, f, 'matchups');
  try {
    // UNTIL THE REPORT GOES OUT, THE NUMBERS STAY LIVE (v0.457.0). stampFinals
    // stamps a final matchup once and never revisits it, so a stamp taken a
    // moment too early used to stand forever — in the standings, the report
    // and the playoff seeding alike. Between the last whistle and the 4 AM
    // release the finals are re-resolved instead, throttled, so a late
    // correction or a game the feed was slow to hand over lands before the
    // league is told anything. After release they freeze, which is what a
    // final is for.
    const due = regular ? await reportReleaseAt(week, season) : 0;
    const pre = due > 0 && Date.now() < due;
    const restamp = pre && Date.now() - (lastRestamp.get(week) ?? 0) >= RESTAMP_MS;
    if (restamp) lastRestamp.set(week, Date.now());
    const stamped = await stampFinals(week, playerIndex, { restamp });
    if (stamped) log(`[${tag}] stamped finals on`, stamped, 'matchups', restamp ? '(re-stamp)' : '');
  } catch (e) { log(`[${tag}] stamp finals`, e.message); }
  // THE WEEKLY REPORT (v0.391.0): once a league's finals are all stamped,
  // its week gets written up and posted into its chat. Idempotent per
  // league-week; regular season only (a preseason "week" has no matchups).
  if (regular) {
    try {
      const posted = await postWeekReports(week, season);
      if (posted) log(`[${tag}] posted`, posted, 'weekly reports');
    } catch (e) { log(`[${tag}] weekly reports`, e.message); }
    // THE CONTEST RECAP (v0.668.1): the week's result card into every contest
    // league's chat, on the same morning-after release.
    try {
      const carded = await postContestRecaps(week, season);
      if (carded) log(`[${tag}] posted`, carded, 'contest recaps');
    } catch (e) { log(`[${tag}] contest recaps`, e.message); }
  }
}

/** THE PRIOR WEEK, every tick (v0.393.3), throttled to once in five minutes:
 *  fetch its scoreboard and, if every game is complete, close it. Nothing to
 *  do while its games are still on (the current context has them) or once
 *  every final is stamped and reported (each step is idempotent and cheap). */
const PRIOR_WEEK_MS = 5 * 60_000;
let lastPriorClose = 0;
async function closePriorWeek(regWeek, season) {
  if (regWeek <= 1 || Date.now() - lastPriorClose < PRIOR_WEEK_MS) return;
  lastPriorClose = Date.now();
  const prior = regWeek - 1;
  const games = await getGames(season, prior, REGULAR_SEASON);
  if (!games.length || !games.every((g) => g.completed)) return;
  await closeWeek(`wk ${prior}`, prior, games, season, true);
}

// 0373: college projections, per board week, refreshed every 15 minutes.
const collegeProjAt = new Map();
async function installCollegeProj(week) {
  if (Date.now() - (collegeProjAt.get(week) ?? 0) < 15 * 60e3) return;
  collegeProjAt.set(week, Date.now());
  try {
    const { data, error } = await db().rpc('college_proj_lines', { p_week: week });
    if (error) { log('college projections', error.message); return; }
    setCollegeProjections(Array.isArray(data) ? data : [], week);
  } catch (e) { log('college projections', e.message); }
}

/** The college twin of closePriorWeek (0371): ESPN rolls its college week
 *  early in the week, so last Saturday's matchups are closed from here. No
 *  reports (NFL only), same five-minute throttle. */
let lastPriorCollegeClose = 0;
async function closePriorCollegeWeek(board, season) {
  if (board <= COLLEGE_BASE + 1 || Date.now() - lastPriorCollegeClose < PRIOR_WEEK_MS) return;
  lastPriorCollegeClose = Date.now();
  const prior = board - 1;
  // The week before a bowl week is a bowl week (0375), or regular Week 15.
  const games = prior > BOWL_BASE
    ? (await bowlGames(season)).filter((g) => g.boardWeek === prior)
    : await getGames(season, prior - COLLEGE_BASE, REGULAR_SEASON, 0, 'college');
  // Last Saturday's scores for the games nobody polled (v0.560.1) — ESPN
  // may have rolled its week before the tick saw them go final.
  try {
    const schools = await collegeLiveSchools();
    const polled = new Set(games.filter((g) => (g.teamIds ?? []).some((id) => schools.has(id))).map((g) => g.eventId));
    const n = await writeCollegeScores(prior, games, polled);
    if (n) log(`[cfb ${prior - COLLEGE_BASE}] wrote`, n, 'college scores');
  } catch (e) { log('college prior scores', e.message); }
  if (!games.length || !games.every((g) => g.completed)) return;
  await closeWeek(prior > BOWL_BASE ? `bowl ${prior - BOWL_BASE}` : `cfb ${prior - COLLEGE_BASE}`, prior, games, season, false);
}

async function tickContext(ctx, season) {
  const week = ctx.boardWeek ?? (ctx.espnWeek + ctx.offset);
  const sport = ctx.sport ?? 'nfl';
  // A bowl week (0375) is a slice of ESPN's single postseason week.
  const games = ctx.boardWeek != null
    ? (await bowlGames(season)).filter((g) => g.boardWeek === ctx.boardWeek)
    : await getGames(season, ctx.espnWeek, ctx.seasonType, 0, sport);

  // FINAL STATES OUTLIVE THE POLL SET (v0.342.1). gamesToPollFrom drops a game
  // the moment the SCOREBOARD reports it post+completed — but game_feed.state
  // is written by pollGame from the SUMMARY, so a row keeps whatever state its
  // last poll happened to see. ESPN flips both feeds within the same tick often
  // enough that the 2026 preseason week-3 Friday slate ended with all five
  // finals stuck at 'in': the ALL GAMES board never sank or bannered them
  // (v0.342.0 keys on 'post'), and window-pot settlement's primary signal
  // (0117) never fired. The scoreboard in hand is the authority on OVER, so
  // sweep it onto the rows directly. Runs BEFORE the completed-week early
  // return below — the week's LAST game is exactly the one whose post flip
  // lands after every game reads completed — and the or-filter also catches a
  // pre-0103 null state, which .neq alone would skip past. Once every row says
  // 'post' the filter matches nothing and the sweep is a no-op.
  const ended = games.filter((g) => g.state === 'post').map((g) => g.eventId);
  if (ended.length) {
    const { error: stErr } = await db().from('game_feed')
      .update({ state: 'post' }).eq('week', week).in('game_id', ended)
      .or('state.neq.post,state.is.null');
    if (stErr) log(`[${ctx.tag}] feed final sweep`, stErr.message);
  }

  // COLLEGE: which games are worth a play-by-play poll (0371), and a
  // scores-only feed for all the rest (v0.560.1) — BEFORE the completed-week
  // return, so Saturday's finals land even when the tick first sees the week
  // already over.
  let collegeWant = null;
  if (sport === 'college') {
    const schools = await collegeLiveSchools();
    collegeWant = new Set(games.filter((g) => (g.teamIds ?? []).some((id) => schools.has(id))).map((g) => g.eventId));
    try {
      const n = await writeCollegeScores(week, games, collegeWant);
      if (n) log(`[${ctx.tag}] wrote`, n, 'college scores');
    } catch (e) { log(`[${ctx.tag}] college scores`, e.message); }
  }

  // A context whose week is over contributes nothing and is skipped rather than
  // switched off: once the last preseason game finishes, preseason simply stops
  // doing work, and it resumes by itself if ESPN rolls to another week.
  if (!games.length || games.every((g) => g.completed)) {
    // A completed week still needs CLOSING, in two steps that the live resolve
    // loop below never reaches on this branch: finalizeMatchups flips the last
    // 'live' rows to 'final', and stampFinals then resolves them so their
    // home_final/away_final and weekly coin actually get written. Without the
    // second step a finished week's scores stay NULL forever — standings,
    // playoffs, the guillotine and coin all stall. The runtime slate is set
    // first so the final resolve derives the real windows even on a cold start
    // (a worker restart between the last live tick and this one).
    if (games.length) await closeWeek(ctx.tag, week, games, season, ctx.seasonType === REGULAR_SEASON && sport === 'nfl');
    return games;
  }

  // Keep the live slate fresh (overrides baked 2025) so lock/resolve slate-gate
  // the AI lineup against the real current windows + byes.
  const slate = slateFromGames(games);
  setRuntimeSlate(week, slate.map((g) => ({ away: g.away, home: g.home, aScore: 0, hScore: 0, win: g.win, kickoff: g.kickoff ? Date.parse(g.kickoff) : undefined })));
  // Persist the preseason slate at the offset week so the client can load it. The
  // regular-season slate arrives via migration + the weekly sync instead.
  if (ctx.offset && slate.length) {
    try {
      await db().from('nfl_slate').upsert(
        slate.map((g) => ({ season, week, home: g.home, away: g.away, win: g.win, kickoff: g.kickoff, game_id: g.gameId ?? null })),
        { onConflict: 'season,week,home' },
      );
    } catch (e) { log(`[${ctx.tag}] slate upsert`, e.message); }
  }

  // Fill lock_at on scheduled matchups created without it (in-app "sync week",
  // the practice build) from this week's first kickoff — already in `games`.
  const kicks = games.map((g) => g.kickoffMs).filter(Number.isFinite);
  if (kicks.length) {
    const filled = await backfillLockAt(week, Math.min(...kicks) - config.lockLeadMs);
    if (filled) log(`[${ctx.tag}] backfilled lock_at on`, filled, 'matchups');
  }

  // First kickoff per window (ms) — drives per-window pick sealing.
  const winKicks = {};
  for (const g of slate) {
    const ms = g.kickoff ? Date.parse(g.kickoff) : NaN;
    if (Number.isFinite(ms)) winKicks[g.win] = Math.min(winKicks[g.win] ?? Infinity, ms);
  }
  const wk = Object.keys(winKicks).length ? winKicks : null;

  // AUTO-SLOT (v0.247.0): a classic team starts the week with the best
  // projected lineup its roster can field, which the manager then adjusts.
  // BEFORE lockDueMatchups, so a week that comes due on this same tick seals a
  // real lineup rather than a blank card. Idempotent — it only writes spots
  // that have no row, so a set lineup costs one read and nothing else.
  try {
    // SEAT AGENTS (0180) first, so a just-created league's empty seats are
    // agented before the same tick's auto-slot writes lineups.
    const agents = await ensureSeatAgents();
    if (agents) log(`[${ctx.tag}] provisioned`, agents, 'seat agents');
  } catch (e) { log(`[${ctx.tag}] seat agents`, e.message); }
  // The live season rate (v0.519.0): every AI ranking below reads the same
  // projection the manager's board shows, not the August bake.
  // Current teams (v0.528.0): the fill and its wrong-window re-plan place
  // players by where they play NOW, trades since the bake included.
  try { await installTeamOverrides(log); } catch (e) { log(`[${ctx.tag}] team overrides`, e.message); }
  await installLiveProjRate(log);
  // College players' per-game lines and this week's has-a-game (0373), so the
  // fill, the AI seats and the seat wire rank them instead of seeing zeros.
  await installCollegeProj(week);
  // BULLSEYE (0446): the week's card is published BEFORE the fill, so the
  // lineup a seat starts the week with is aimed at the card the league sees.
  // Idempotent — one insert per league-week, then a no-op every tick.
  try {
    const dealt = await publishBullseyeCards(week, log);
    if (dealt) log(`[${ctx.tag}] bullseye dealt`, dealt, 'cards');
  } catch (e) { log(`[${ctx.tag}] bullseye deal`, e.message); }
  try {
    // The tick's own slate rides along (v0.252.0) so the fill can prove byes;
    // injuries come from injury_status inside.
    const auto = await autoSlotClassicLineups(week, slate);
    if (auto) log(`[${ctx.tag}] auto-slotted`, auto, 'classic spots');
  } catch (e) { log(`[${ctx.tag}] auto-slot`, e.message); }
  // HOURLY, not every tick (v0.338.1). The tick is 25 seconds, which made an
  // agent seat take every player the moment he cleared — at 3am, ahead of every
  // human in the league — and re-file the same pending claim ~3,000 times a day
  // for the RPC to refuse. An hour is fast enough that an injury is answered
  // the same afternoon and slow enough that the seat behaves like a manager who
  // checks in, rather than a bot camping the wire.
  //
  // AFTER the lineup fill, deliberately: the wire's whole notion of a "hole" is
  // a starting spot the roster cannot answer, so it must read the lineup the
  // fill has already settled — running first would have it transact for holes
  // auto-slot was about to close from the bench.
  if (Date.now() - (lastSeatWire.get(ctx.tag) ?? 0) >= config.seatWireMs) {
    lastSeatWire.set(ctx.tag, Date.now());   // before the await: a slow sweep must not queue a second
    try {
      const wired = await sweepSeatWire(week, slate, log);
      if (wired) log(`[${ctx.tag}] seat wire`, wired, 'agent transactions');
    } catch (e) { log(`[${ctx.tag}] seat wire`, e.message); }
    // THE BOT VAMPIRE BITES (v0.427.0), on the same hourly slot: a win is
    // fresh for a week, and an hour after the finals is soon enough.
    try {
      const bites = await sweepVampireBites(log);
      if (bites) log(`[${ctx.tag}] vampire`, bites, 'bites');
    } catch (e) { log(`[${ctx.tag}] vampire bites`, e.message); }
    // TIERS INSIDE A LEAGUE (0507, v0.728.0): when a period's last week is
    // final, its movers swap tiers and the next period's in-tier schedule is
    // built. Idempotent per period, so the hour is only how soon.
    try {
      const moved = await advanceLeagueTiers(log);
      if (moved) log(`[${ctx.tag}] tiers`, moved, 'teams moved');
    } catch (e) { log(`[${ctx.tag}] tiers`, e.message); }
  }

  const locked = await lockDueMatchups(new Date(), wk, week);
  if (locked) log(`[${ctx.tag}] locked`, locked, 'matchups');
  const sealed = await lockDueWindows(week, wk);
  if (sealed) log(`[${ctx.tag}] sealed`, sealed, 'window picks');
  // CLASSIC late swap (0178): weekly picks seal one player at a time, at their
  // own team's kickoff — so a Thursday game no longer freezes Sunday's lineup.
  try {
    const swapped = await sealDueClassicPicks(week, teamKickoffs(slate));
    if (swapped) log(`[${ctx.tag}] sealed`, swapped, 'classic picks (per player)');
  } catch (e) { log(`[${ctx.tag}] classic seal`, e.message); }
  // College players (0371/0372) seal at their own game by the database's rule
  // (classic_kickoff_for): their pool team is blank, so the map above can't.
  try {
    const { data: cs, error: csErr } = await db().rpc('seal_due_college_picks', { p_week: week });
    if (csErr) log(`[${ctx.tag}] college seal`, csErr.message);
    else if (cs) log(`[${ctx.tag}] sealed`, cs, 'college picks');
  } catch (e) { log(`[${ctx.tag}] college seal`, e.message); }

  // Poll live games → plays, keyed at the board week. Reuses the scoreboard above.
  // FINALS GET A LATE PASS (v0.388.12): a completed game is re-polled every
  // FINAL_REPOLL_MS for the rest of its week. ESPN corrects stats after the
  // whistle, and an adapter fix shipped mid-Sunday (the Mi./Ma.Wilson
  // prefixes) has to reach games that had already gone final — polling only
  // 'in' and 'post && !completed' left Michael Wilson's 5-56 unreachable
  // until someone ran the CLI by hand. pollGame upserts on the play key, so
  // a re-poll is idempotent; ~13 finals × 6/hour is a rounding error.
  const finalsDue = (games ?? []).filter((g) => g.state === 'post' && g.completed
    && (finalPolled.get(g.eventId) ?? 0) <= Date.now() - FINAL_REPOLL_MS).map((g) => g.eventId);
  for (const id of finalsDue) finalPolled.set(id, Date.now());
  let toPoll = [...gamesToPollFrom(games), ...finalsDue];
  // COLLEGE (0371): ~60 FBS games a Saturday, and only the ones with a
  // rostered player in a college-calendar league are worth a request.
  if (collegeWant) toPoll = toPoll.filter((id) => collegeWant.has(id));
  // SIMULATOR ROWS NEVER OUTLIVE THE REAL FEED (v0.387.2). live_play and
  // game_feed key on WEEK alone — no season — so a June dress rehearsal that
  // replayed baked 2025 Week 1 into week 1 (game_id 'SIM' / 'SIM:LV@NE') was
  // still there when the real 2026 Week 1 feed started landing in the same
  // rows. Every player who played in 2025 Week 1 then carried last year's
  // plays into this year's window (TreVeyon Henderson, OUT, "had" 27 rushing
  // yards on the Wednesday opener) and New England's field showed the 2025
  // Raiders game. The moment there is a real game to poll for a week, the
  // simulator's rows for that week go. Once per process per week; the
  // simulator itself now refuses to run over a week with real rows.
  if (toPoll.length && !simPurgedWeeks.has(week)) {
    simPurgedWeeks.add(week);
    try {
      const { data: lp } = await db().from('live_play').delete().eq('week', week).eq('game_id', 'SIM').select('id');
      const { data: gf } = await db().from('game_feed').delete().eq('week', week).like('game_id', 'SIM:%').select('game_id');
      if (lp?.length || gf?.length) log(`[${ctx.tag}] purged simulator rows from week`, week, '·', lp?.length ?? 0, 'plays,', gf?.length ?? 0, 'game feeds');
    } catch (e) { simPurgedWeeks.delete(week); log(`[${ctx.tag}] sim purge`, e.message); }
  }
  let wrote = 0;
  // Mixed leagues read college plays at the NFL week holding the kickoff.
  const mirrorOf = new Map();
  if (sport === 'college' && await mixedLeaguesExist()) {
    const windows = await cachedNflWeekWindows(season);
    for (const g of games) { const w = nflWeekForKickoff(g.kickoffMs, windows); if (w != null) mirrorOf.set(g.eventId, w); }
  }
  for (const eventId of toPoll) {
    try { wrote += await pollGame(eventId, week, playerIndex, sport, { mirrorWeek: mirrorOf.get(eventId) ?? null }); }
    catch (e) { log(`[${ctx.tag}] poll game`, eventId, e.message); }
  }
  if (toPoll.length) log(`[${ctx.tag}] polled`, toPoll.length, 'games,', wrote, 'play rows');

  const { data: live } = await db().from('matchup').select('*').eq('week', week).in('status', ['live', 'final']);
  if (live?.length) {
    await injectWeekPlays(week);
    const rctx = await prefetchTick(live, week);
    const nowMs = Date.now();
    // TWO clocks on purpose (v0.341.1): the fill/seal set runs on LOCK time
    // (kickoff − 1h, matching enforce_window_lock), so fills land already
    // sealed the moment editing ends; startedWins stays on KICKOFF for the
    // resolver, so matchup_state never publishes rows for a window that
    // hasn't actually started — and since 0262 the sealed_select RLS holds
    // the opponent's read to that same kickoff, so nothing reveals early.
    const startedWins = wk ? new Set(Object.keys(wk).filter((w) => wk[w] <= nowMs)) : null;
    // Teams whose game ESPN marks completed — their players' cards cool off
    // (resolve.js gameOver; v0.388.13). Same fixTeam/normTeam the index uses.
    const doneTeams = new Set((games ?? []).filter((g) => g.completed).flatMap((g) => [g.home, g.away]).filter(Boolean).map((t) => normTeam(fixTeam(t))));
    // Each team's kickoff this week (v0.434.4): the resolver keeps a player
    // added AFTER his kickoff out of the fills — a pickup counts from the
    // game he was owned for.
    const teamKicks = teamKickoffs(slate);
    const lockedWins = wk ? new Set(Object.keys(wk).filter((w) => wk[w] - LOCK_LEAD_MS <= nowMs)) : null;
    // Fill-only auto-lineups (0170.8): later windows of an ALREADY-live week
    // come due long after the scheduled→live pass ran, so empty slots (a
    // partial human, an AI seat's later windows) fill here as the week runs.
    // Idempotent — a seat with no empty slots writes nothing.
    try { await materializeAutoLineups(live.map((m) => m.id), new Date(nowMs).toISOString(), lockedWins, true); }
    catch (e) { log(`[${ctx.tag}] window fill`, e.message); }
    let done = 0;
    for (let i = 0; i < live.length; i += 20) {
      await Promise.all(live.slice(i, i + 20).map((m) =>
        resolveMatchup(m, playerIndex, undefined, { playsInjected: true, ctx: rctx, startedWins, doneTeams, teamKicks }).then(() => { done++; }).catch((e) => log(`[${ctx.tag}] resolve`, m.id, e.message))));
    }
    log(`[${ctx.tag}] resolved`, done, '/', live.length, 'matchups');
  }

  // (No completed-week close here: reaching this line means at least one game
  // is NOT complete — the branch above already returned for a fully-complete
  // week. The old `if (games.every(completed))` finalize here was dead, and its
  // presence hid that the CLOSE was missing a resolve pass. Closing lives in
  // the early-return branch above, where the week actually ends.)
  return games;
}

// WHERE A STUCK TICK IS (v0.740.4, #1446). The guard below skips a firing
// while the previous tick runs, which is right for a slow tick and silent for
// a hung one: week 13 never locked and stored no plays while every firing
// logged the same bare "tick skipped". tickStep names the context (or the
// sweeps after them) the running tick is in, so the skip says where it hangs.
let tickStep = 'start';
async function tick() {
  tickStep = 'contexts';
  const season = config.season;
  const contexts = (await activeContexts(season)).map((c) => ({
    ...c, tag: c.boardWeek != null ? `bowl ${c.espnWeek}` : c.sport === 'college' ? `cfb ${c.espnWeek}` : c.seasonType === PRESEASON ? `pre ${c.espnWeek}` : `wk ${c.espnWeek}`,
  }));
  // The NFL's own contexts: the per-week sweeps below (projections, weekly
  // budgets, the prior-week close) are NFL business and never see week 201+.
  const nflContexts = contexts.filter((c) => c.sport !== 'college');

  // Every active context, in order (preseason first — it's the one with live
  // games in August). Sequential rather than parallel: they share the player
  // index and the ESPN budget, and a tick has seconds of headroom.
  const seen = [];
  for (const c of contexts) {
    tickStep = c.tag;
    try { const games = await tickContext(c, season); if (games) seen.push(...games); }
    catch (e) { log(`[${c.tag}] tick error`, e.message); }
  }

  // ADMIN REPORT REQUESTS (0277) are swept every tick, whatever the week is
  // doing, and the week Sleeper just rolled off gets closed (v0.393.3).
  tickStep = 'sweeps';
  const reg = nflContexts.find((c) => c.seasonType === REGULAR_SEASON);
  const cfb = contexts.find((c) => c.sport === 'college');
  if (cfb) {
    try { await closePriorCollegeWeek(cfb.boardWeek ?? (COLLEGE_BASE + cfb.espnWeek), season); }
    catch (e) { log('prior college week close error', e.message); }
  }
  if (reg) {
    try { const forced = await sweepRequests(season); if (forced) log('forced', forced, 'weekly reports'); }
    catch (e) { log('report requests error', e.message); }
    try { await closePriorWeek(reg.espnWeek + reg.offset, season); }
    catch (e) { log('prior week close error', e.message); }
  }

  // THE COMMISSIONER'S RE-SCORES (0353): preview or apply a finished classic
  // week the console asked about. Swept every tick, whatever the week is
  // doing — the queue is almost always empty, which is one SELECT.
  try { const rs = await sweepRescores(playerIndex, log); if (rs) log('rescore:', rs, 'request(s) closed'); }
  catch (e) { log('rescore sweep error', e.message); }
  try { const sa = await sweepScoreAsIs(playerIndex, log); if (sa) log('score-as-is:', sa, 'request(s) closed'); }
  catch (e) { log('score-as-is error', e.message); }

  // Week-agnostic work, once per tick regardless of how many contexts ran.
  //
  // THE INJURY POLL RAMPS INTO KICKOFF (v0.432.1). Founder: "AI to make optimal
  // line up moves regularly throughout the day and with increasing frequency
  // before games and during Sundays." The lineup fill already re-plans every
  // tick; what it re-plans FROM is this poll, and inactives drop about ninety
  // minutes before kickoff — an hourly poll could carry a scratch past his
  // own kickoff. Inside two hours of the NEXT kickoff the poll runs every ten
  // minutes, inside forty-five every three; keyed on the next kickoff rather
  // than "a game is on", so the late window's inactives are caught while the
  // early games play.
  const injEvery = injuryPollEvery(seen, Date.now());
  if (Date.now() - lastInjuryPoll >= injEvery) {
    try {
      const r = await pollInjuries(playerIndex, { sleeperTtlMs: sleeperInjuryTtl(seen, Date.now()) });
      lastInjuryPoll = Date.now();
      // v0.489.0: both sources, and what was CLEARED. A poll that pruned 40
      // designations and one that could not prune at all read identically as
      // a bare count, and the second is the one worth noticing.
      log(`injuries: ${r.count} standing (espn ${r.espn}, sleeper ${r.sleeper ?? 'none'})`,
        r.malformed ? `— ${r.malformed} MALFORMED, prune skipped`
          : r.prunedSkipped ? '— prune SKIPPED, write or feed incomplete' : `— ${r.pruned} cleared`,
        '@', r.feedTimestamp);
    }
    catch (e) { log('injury poll error', e.message); }
  }

  // THE COLLEGE AVAILABILITY REPORTS (v0.615.0). Founder: "We need to know
  // status BEFORE the game so people can make roster changes." The Power
  // Four's conference availability reports, written into injury_status under
  // c- slugs (see poll/collegeAvailability.js). Its own slow clock: four
  // multi-megabyte reads, posted on a schedule no faster than hourly. The
  // clock is set before the read so a failing publisher is retried on the
  // cadence, not every tick.
  const availEvery = cfb ? (gameDay(seen, Date.now()) ? config.collegeAvailGamedayMs : config.collegeAvailPollMs) : config.collegeAvailIdleMs;
  if (Date.now() - lastCollegeAvail >= availEvery) {
    lastCollegeAvail = Date.now();
    try {
      const r = await pollCollegeAvailability({ log });
      const confs = Object.entries(r.conferences).map(([c, v]) => `${c} ${v.error ? 'ERR ' + v.error : `${v.reports} ${v.types.join('/') || '—'}`}`).join(', ');
      log(`college availability: ${r.designated} designated (${r.carried} carried) across ${r.schools} schools — ${r.wrote} written, ${r.pruned} cleared${r.prunedSkipped ? ' (prune SKIPPED, a conference did not answer)' : ''}, ${r.unmatched.length} unmatched · ${confs}`);
      for (const u of r.unmatched.slice(0, 8)) log(`  unmatched ${u.why}: ${u.conf} ${u.team} — ${u.pos} #${u.jersey} ${u.name} (${u.raw})`);
    } catch (e) { log('college availability error', e.message); }
  }

  // WHERE EVERY PLAYER PLAYS (v0.305.0), on the tick rather than on the daily
  // directory refresh: 32 small ESPN fetches, so a cut, a signing or a
  // practice-squad elevation reaches the app the same afternoon it happens.
  if (Date.now() - lastRosterPoll >= config.rosterPollMs) {
    lastRosterPoll = Date.now();   // set BEFORE the await: a slow sweep must not queue a second one
    try {
      const r = await pollRosters(playerIndex);
      log(`rosters: ${r.teams}/32 teams, ${r.athletes} athletes — ${r.standing} standing (${r.changed} changed)`);
    } catch (e) { log('roster sweep error', e.message); }
  }

  // HOW WIDELY EACH PLAYER IS ROSTERED (0202): ESPN's ownership percentages,
  // which the wire and the draft board sort by. Cheap enough (105KB) to keep
  // current; the platform's own league-derived count stays the fallback.
  if (Date.now() - lastMarketPoll >= config.marketPollMs) {
    lastMarketPoll = Date.now();   // before the await, same reason as the sweep
    try {
      const r = await pollMarket(playerIndex, config.season);
      log(`market: ${r.rows} rows (${r.priced} with ADP) from ${r.seen} listed (${r.unresolved} unresolved)`);
    } catch (e) { log('market poll error', e.message); }
  }

  // THE ADP BOARD (0334). Daily, gated inside the sweep: the published
  // Sleeper draft-room market, priced per format, so the draft board stops
  // depending on somebody remembering to rebake adp2026.ts.
  try {
    const a = await sweepAdp(config.season, playerIndex, log);
    if (a.rows) log(`adp board: ${a.rows} rows, ${a.placed}/${a.priced} placed on a slug (source stamp ${a.fetchedAt ?? 'none'})`);
  } catch (e) { log('adp sweep error', e.message); }

  // WHAT THE WIRE IS DOING (0340). Hourly, gated inside the sweep: Sleeper's
  // own trending adds and drops, the one signal neither ESPN nor the bakes
  // carry — a level says who is owned, this says who is being grabbed now.
  try {
    const tr = await sweepTrending(playerIndex, log);
    if (tr.rows) log(`trending: ${tr.rows} rows, ${tr.placed}/${tr.seen} placed on a slug, ${tr.pruned} pruned (${tr.hours}h window)`);
  } catch (e) { log('trending sweep error', e.message); }

  // THE WEEK'S NUMBER AND THE NEWS (0329). Hourly, gated inside the sweep:
  // a projection an hour stale is still this week's, and a headline an hour
  // late is still news. Every active week gets a pass, so a Tuesday poll
  // fills next week while the current one is still being played.
  try {
    const pr = await sweepProjections(config.season, nflContexts.map((c) => c.espnWeek + c.offset), log, playerIndex);
    if (pr.projections || pr.news || pr.season) log('projections:', pr.projections, 'player-weeks,', pr.season, 'season lines,', pr.news, 'news items');
  } catch (e) { log('projection sweep error', e.message); }

  // THE CROSSWALK (0331). Daily, gated inside the sweep: an id is assigned
  // once and never changes, so this is here for the rookie who gets his the
  // week after the draft.
  try {
    const xr = await sweepXref(config.season, log);
    if (xr.rows) log('crosswalk:', xr.rows, 'players');
  } catch (e) { log('crosswalk sweep error', e.message); }

  // THE COLLEGE DIRECTORY (0365). Weekly in season, daily Feb–Aug. About 150
  // roster requests, so it runs detached: the tick starts it and moves on.
  try { sweepCollege(config.season, log); }
  catch (e) { log('college sweep error', e.message); }
  // StatHead's devy board (v0.592.0): reprice the devy market the moment a
  // new week of profiles lands (profilesThrough moves) — the Sunday rescore.
  try { sweepDevyBoard((fn, args) => db().rpc(fn, args), log); }
  catch (e) { log('stathead devy watch error', e.message); }
  // THE COLLEGE SLATE (0371), daily: all fifteen weeks at board week 200 + N,
  // so a league switched to the college calendar can lay its schedule at once.
  try {
    const cs = await sweepCollegeSlate(config.season, log);
    if (cs.rows) log('college slate:', cs.rows, 'games over', cs.weeks, 'weeks');
  } catch (e) { log('college slate error', e.message); }

  // DEVY GRADUATION (0367). Daily, detached: a college player ESPN now lists
  // on an NFL team moves to his NFL slug in every league holding him.
  try { sweepGraduation(playerIndex, log); }
  catch (e) { log('graduation sweep error', e.message); }
  // DECLARED (0409). Daily between the bowls and the draft, detached: this
  // year's NFL draft prospect pool by college ESPN id, for the DECLARED tag.
  try { sweepDeclared(log); }
  catch (e) { log('declared sweep error', e.message); }
  // OFFBOARDING (0422, v0.612.0). Daily, detached: tell an inactive account
  // it will be removed, remove one whose notice has run out. Fails closed
  // without mail credentials (nothing told, nothing removed).
  try { sweepOffboardDaily(log); }
  catch (e) { log('offboard sweep error', e.message); }

  // THE DYNASTY BOARD (0335). Weekly, gated inside the sweep: a dynasty value
  // is a long-horizon opinion of a career and does not move on a Tuesday.
  try {
    const d = await sweepDynasty(playerIndex, log);
    if (d.rows) log(`dynasty: ${d.players} players (${d.placed} placed), ${d.picks} picks, stamp ${d.stamp ?? 'none'}`);
  } catch (e) { log('dynasty sweep error', e.message); }

  // Native leagues: advance live draft clocks, clear due waiver claims, and
  // drop each active week's coin allowance (idempotent — see native.js).
  try {
    const nat = await sweepNative(log, nflContexts.map((c) => c.espnWeek + c.offset));
    if (nat.autopicks || nat.claimsWon || nat.claimsLost || nat.allowance || nat.drafted) {
      log('native sweep:', nat.autopicks, 'autopicks,', nat.claimsWon, 'claims won,', nat.claimsLost, 'lost,', nat.allowance, 'allowances,', nat.drafted, 'drafts started');
    }
    if (nat.generated || nat.advanced || nat.eliminated) {
      log('progression:', nat.generated, 'brackets built,', nat.advanced, 'rounds advanced,', nat.eliminated, 'guillotine cuts');
    }
  } catch (e) { log('native sweep error', e.message); }

  // SHOTGUN WEDDING (0453): Tuesday's 2-for-2s, and the 8 PM deadline. Both
  // halves are idempotent and self-throttled (docs/shotgun-wedding.md).
  try {
    const sg = await sweepShotgun(log);
    if (sg.proposed || sg.married || sg.failed) log('shotgun:', sg.proposed, 'proposed,', sg.married, 'married,', sg.failed, 'failed');
  } catch (e) { log('shotgun sweep error', e.message); }

  // Board-driven dress rehearsals (0251): advance any running sim_run — drip
  // the due baked plays, resolve, finalize when the feed is spent. A quiet
  // pass (no runs) is one SELECT.
  try {
    const sim = await sweepSim(log, playerIndex);
    if (sim.runs) log('sim sweep:', sim.runs, 'running,', sim.released, 'plays released,', sim.finished, 'finished');
  } catch (e) { log('sim sweep error', e.message); }

  // Members (0133): re-pull Sleeper users/rosters for poked leagues (a claimant
  // bounced off redeem_invite and asked) and, on a slow cadence, every
  // current-season sleeper league — so "refresh members" stops being a button
  // the commissioner has to remember during a join rush. Runs every tick
  // because the poked path is latency-sensitive: the claim screen is polling.
  try {
    const ms = await sweepMembers(log, season);
    if (ms.synced || ms.failed) log('member sweep:', ms.synced, 'synced,', ms.failed, 'failed');
  } catch (e) { log('member sweep error', e.message); }

  // Window Pot (0117): void offers nobody matched and freeze live ladders at
  // picks lock, then settle windows that have gone final. Week-agnostic like the
  // native sweep — pot_sweep(null) walks every open pot — and it runs after the
  // context loop above, so a window settling this tick pays out of the
  // matchup_state rows resolve just published. Idempotent; a no-op while every
  // league sits at pot_ante = 0, which is all of them until the flag is flipped.
  try { await sweepPots(log); } catch (e) { log('window pot sweep error', e.message); }
}

async function main() {
  log('worker starting; season', config.season);
  // v0.597.0 (0414): reopen classic picks an older worker sealed before their
  // player's kickoff (the Rams, LAR vs LA, #1095). A no-op once none are left.
  try {
    const { data, error } = await db().rpc('unseal_early_classic_picks');
    if (error) log('unseal early picks', error.message); else if (data) log('reopened', data, 'classic picks sealed before kickoff');
  } catch (e) { log('unseal early picks', e.message); }
  playerIndex = await buildPlayerIndex();
  log('player index built:', playerIndex.size, 'players');
  // Publish baked-vs-live team drift (0142) whenever the directory is fresh —
  // at boot (a deploy may carry a new bake that shrinks the table) and on the
  // daily refresh below. Failures only log: team display drift never blocks
  // game ops.
  const pushTeams = async () => {
    try {
      const r = await syncTeamOverrides(playerIndex);
      log(`team overrides: ${r.standing} standing (${r.changed} changed, ${r.cleared} cleared)`);
    } catch (e) { log('team override sync', e.message); }
    // The depth chart rides the same directory (0293) — it is the same pull,
    // and it changes for the same reasons. Its own try/catch: a depth failure
    // must not take the team drift down with it, and neither blocks game ops.
    try {
      const d = await syncDepthChart(playerIndex);
      log(`depth chart: ${d.standing} ranked (${d.changed} changed, ${d.cleared} cleared)`);
    } catch (e) { log('depth chart sync', e.message); }
    // WHO THE HEAD COACH IS (0468): ESPN's directory, on the same daily clock,
    // so a HEAD COACH spot reads "Liam Coen" and a Monday firing shows by
    // Tuesday. Names only — the unit's number is the team's.
    try {
      const c = await syncHeadCoaches(config.season);
      log(`head coaches: ${c.scanned} scanned, ${c.changed} changed, ${c.pushed} names pushed${c.names.length ? ` (${c.names.join(', ')})` : ''}`);
    } catch (e) { log('head coach scan', e.message); }
  };
  await pushTeams();
  // Refresh the player directory daily.
  setInterval(async () => {
    try {
      playerIndex = await buildPlayerIndex();
      log('player index refreshed');
      await pushTeams();
    } catch (e) { log('index refresh', e.message); }
  }, config.directoryRefreshMs);

  // NON-REENTRANT (0199.3). On a busy slate a tick (many games polled, ESPN
  // slow) can outlast playsPollMs; overlapping ticks interleave their contexts'
  // play injections and resolves against the shared engine store, which is how
  // the 8/15 Saturday windows resolved to zeros while their plays sat in the
  // database. A tick that's still running simply absorbs the next firing.
  let ticking = false, tickStartedAt = 0;
  const TICK_HUNG_MIN = Number(process.env.TICK_HUNG_MIN || 30);
  const guardedTick = async () => {
    if (ticking) {
      const mins = Math.round((Date.now() - tickStartedAt) / 60e3);
      log(`tick skipped — previous tick still running (${mins}m, in ${tickStep})`);
      // THE WATCHDOG (v0.749.2): a tick this long is hung, not slow (#1446,
      // and Dec 21 → 24, week 15 never closed). Exit; Fly restarts the
      // machine and the next boot picks the week up where it stopped.
      if (mins >= TICK_HUNG_MIN) {
        log(`tick hung for ${mins}m in ${tickStep} — exiting so the machine restarts`);
        setTimeout(() => process.exit(1), 2000);
      }
      return;
    }
    ticking = true; tickStartedAt = Date.now();
    try { await tick(); } catch (e) { log('tick error', e.message); } finally { ticking = false; }
  };
  // NOTHING AT BOOT WAITS ON ANYTHING ELSE (v0.749.3). The first tick, the
  // devy clock, the push sweep and the true-up were each AWAITED in turn, and
  // the weekly Sleeper sync was only started after all of them — so one slow
  // or stuck boot step meant no rosters for the new week (Gridiron Gang's
  // week 16, after the Dec 24 restart) and, with the first tick awaited,
  // not even the hung-tick watchdog below was scheduled yet. Each loop now
  // starts on its own, the roster sync first.
  setInterval(() => { void guardedTick(); }, config.playsPollMs);
  void guardedTick();
  log('boot: weekly sync started');
  // THE HEARTBEAT (v0.749.4). Dec 25: live scoring ran while the roster sync
  // and the hourly projection pull both went quiet, and nothing in the log
  // said so. Every 10 minutes, one line of where each loop stands — and the
  // sync gets the tick's watchdog: a pass running 20 minutes is hung, so the
  // worker exits and Fly restarts it (the boot sync then runs first).
  const SYNC_HUNG_MIN = Number(process.env.SYNC_HUNG_MIN || 20);
  setInterval(() => {
    const ago = (t) => (t ? `${Math.round((Date.now() - t) / 60e3)}m ago` : 'never');
    const syncMins = syncing ? Math.round((Date.now() - syncStartedAt) / 60e3) : 0;
    log(`heartbeat: tick ${ticking ? `running ${Math.round((Date.now() - tickStartedAt) / 60e3)}m in ${tickStep}` : 'idle'} · last sync ${ago(lastSyncAt)} (week ${lastSyncedWeek ?? '—'})${syncing ? ` · sync running ${syncMins}m` : ''}`);
    if (syncing && syncMins >= SYNC_HUNG_MIN) {
      log(`sync hung for ${syncMins}m — exiting so the machine restarts`);
      setTimeout(() => process.exit(1), 2000);
    }
  }, 10 * 60e3);
  void syncTick().catch((e) => log('sync tick error', e.message));
  setInterval(() => syncTick().catch((e) => log('sync tick error', e.message)), config.syncCheckMs);

  // Manual refresh queue (0204) — its own loop at the play cadence, so a
  // manager's button answers in ~25s without a Sleeper round trip ever landing
  // inside a play tick.
  setInterval(() => manualSyncTick().catch((e) => log('manual sync error', e.message)), config.playsPollMs);

  // DEVY LAUNCHES (0407): open the weekly / catch-up windows and fill the ones
  // that have closed. Its own 5-minute loop — the clock of a sealed window,
  // not a scoring tick, so it never waits on one.
  const launchTick = async () => {
    const { data, error } = await db().rpc('devy_launch_tick');
    if (error) log('devy launch tick', error.message);
    else if (data?.opened || data?.filled) log(`devy launches: ${data.opened ?? 0} opened, ${data.filled ?? 0} filled`);
  };
  void launchTick().catch((e) => log('devy launch tick', e.message));
  setInterval(() => launchTick().catch((e) => log('devy launch tick', e.message)), 5 * 60_000);

  // App push notifications (0150): detect + deliver on a 60s sweep, its own
  // loop — a slow FCM round must never stretch a play tick.
  void sweepPush().catch((e) => log('push sweep error', e.message));
  setInterval(() => sweepPush().catch((e) => log('push sweep error', e.message)), 60_000);

  // nflverse true-up (0169): QB hits + passes defended, ~a day behind the
  // games — ESPN's live text can't carry them; nflverse's nightly pbp can.
  // Sweeps the current regular-season week and the three before it (late
  // stat corrections), every 6h. A 404 before the season's first data drop
  // just logs — the regular season is the product this loop serves, and
  // nflverse doesn't publish preseason pbp at all.
  const trueup = async () => {
    const wk = await regularWeek(config.season);
    const weeks = []; for (let w = Math.max(1, wk - 3); w <= wk; w++) weeks.push(w);
    const r = await trueupTick(Number(config.season), weeks, playerIndex);
    if (r.rows) log(`true-up: ${r.rows} qbhit/pd rows current`);
  };
  void trueup().catch((e) => log('true-up error', e.message));
  setInterval(() => trueup().catch((e) => log('true-up error', e.message)), 6 * 3600e3);

  // THE DAILY SPORTS (v0.616.0): sport_game + game_stat_line for whatever
  // SPORTS= names. Its own loop, never inside a play tick — an NHL box score
  // that hangs must not stretch an NFL window. Self-paced: the next pass is
  // scheduled when this one ends, tight while any game is live, relaxed when
  // none is, and never overlapping.
  if (config.sports.length) {
    const sportsLoop = async () => {
      let live = false, nextStartMs = null;
      try {
        // REPLAY LEAGUES (v0.626.0) read a past season on a shifted clock; the
        // tick polls their virtual days beside the real ones.
        const clocks = {};
        for (const sport of config.sports) {
          try { clocks[sport] = await sportReplayClocks(sport); } catch (e) { log(`sport replay clocks ${sport}:`, e.message); }
        }
        const r = await tickSports(config.sports, new Date(), clocks);
        live = r.live; nextStartMs = r.nextStartMs;
        // THE SHADOW READ (v0.634.0): each final once, Stathead beside the
        // public feed, in the log. Nothing written.
        for (const sport of shadowSports) {
          try { await shadowOnTick(sport, r.games[sport] ?? [], { log }); } catch (e) { log(`shadow ${sport}:`, e.message); }
        }
        // Then the leagues (0426): lock what just started, score what is live.
        for (const sport of config.sports) {
          try {
            // ONE GAME (0527): the auto pick ranks opponents by what they
            // allow; refreshed hourly from the finals, before the locks.
            try { await refreshTeamAllowed(sport, (await sportLeagues(sport)).map((l) => l.season)); } catch (e) { log(`sport allowed ${sport}:`, e.message); }
            let locked = await lockStartedGames(sport, r.games[sport] ?? []);
            for (const b of r.replays?.[sport] ?? []) locked += await lockStartedGames(sport, b.games, b.nowMs, b.offsetDays);
            const c = await resolveSportLeagues(sport);
            if (locked || c.matchups || c.filled) log(`sport leagues ${sport}: ${locked} slot-days locked, ${c.filled ?? 0} best-ball seat-days filled, ${c.matchups} matchups scored, ${c.finals} final`);
          } catch (e) { log(`sport leagues ${sport}:`, e.message); }
        }
      } catch (e) { log('sports tick error', e.message); }
      // Wake for the next tip-off rather than sleep through it: the DB
      // trigger keeps lineups honest either way, but a lock taken at the
      // start is what a manager expects to see.
      let wait = live ? config.sportsLivePollMs : config.sportsIdlePollMs;
      if (!live && nextStartMs != null) wait = Math.max(config.sportsLivePollMs, Math.min(wait, nextStartMs - Date.now() + 5000));
      setTimeout(() => { void sportsLoop(); }, wait);
    };
    await loadAdapters();
    log('daily sports:', config.sports.map((sp) => `${sp} (${providerOf(sp)})`).join(', '));
    // THE SHADOW READ (v0.634.0): the sports read from Stathead beside their
    // public feed — SPORT_SHADOW, or 'all' for every public-provided sport.
    const shadowSports = config.statheadToken
      ? (config.sportShadow.includes('all') ? config.sports : config.sportShadow).filter((sp) => config.sports.includes(sp) && providerOf(sp) === 'public')
      : [];
    const { shadowOnTick, shadowBoot } = await import('./poll/sportShadow.js');
    if (shadowSports.length) log(`shadow read: ${shadowSports.join(', ')} compared against Stathead as finals land`);
    // THE STATHEAD BOOT REPORT (v0.633.1): what the feed holds and whether
    // every pool key resolves; then the fixture days and yesterday in shadow
    // (v0.634.0). Read-only, detached, and a failure is a log line.
    import('./stathead.js').then((m) => m.statheadBootReport({ log })).then(() => shadowBoot(shadowSports, { log })).catch((e) => log('stathead:', e.message));
    if (config.sportsPending.length) log(`soccer named in SPORTS but not polled yet (no Stathead token): ${config.sportsPending.join(', ')}`);
    void sportsLoop();
    // The directory (0425): at boot and daily, detached from the game loop.
    const sweep = async () => {
      for (const sport of config.sports) {
        try { const r = await syncSportDirectory(sport, currentSeason(sport)); log(`sport directory ${sport}: ${r.players} players, ${r.retired} retired`); }
        catch (e) { log(`sport directory ${sport}:`, e.message); }
        // THE MARKET (v0.627.0): ADP and the season's calendar, after the directory it matches against.
        try {
          const m = await sweepSportMarket(sport, currentSeason(sport));
          log(`sport market ${sport}: ${m.adp ? (m.adp.skipped ? `ADP: ${m.adp.skipped}` : `${m.adp.matched}/${m.adp.parsed} ADP matched${m.adp.source ? ` (${m.adp.source})` : ''}`) : `ADP: ${m.adpError}`}; ${m.calendar ? (m.calendar.skipped ? `calendar: ${m.calendar.skipped}` : `${m.calendar.games} games ${m.calendar.from}→${m.calendar.to}`) : `calendar: ${m.calendarError}`}`);
        } catch (e) { log(`sport market ${sport}:`, e.message); }
      }
    };
    void sweep();
    setInterval(() => { void sweep(); }, 24 * 3600e3);
  }

  // Weekly schedule + lineup auto-sync for every current-season Sleeper
  // league (separate, slower loop — a 100-league sync can outlast one play
  // tick). Since 0422 the list comes from the database each pass, so this
  // runs whether or not PILOT_LEAGUE_IDS is set; an empty list is a no-op.
  // Public pods (0089): deal rosters + pair matchups for the current week.
  // Own cadence. Always the REGULAR-season week — pods are a regular-season
  // product, and preseason no longer switches them off (it used to, purely
  // because both keyed off the same single week).
  const podTick = async () => {
    const season = config.season;
    const week = await regularWeek(season);
    const r = await ensurePods(week, season, playerIndex);
    // The open Bullseye contest can open the coming week first (0462).
    await ensureNextBullseyeBoard(season, week + 1, playerIndex).catch(() => {});
    if (r.dealt || r.matchups || r.tossed) log('pods:', JSON.stringify(r), 'week', week);
  };
  await podTick().catch((e) => log('pod tick error', e.message));
  setInterval(() => podTick().catch((e) => log('pod tick error', e.message)), config.podCheckMs);
  // THE SWAP MADE FOR YOU (v0.669.0): a ruled-out contest pick is swapped in
  // the minutes before his kickoff (CPU seats any time before it). Its own
  // five-minute clock — the hourly pod tick is too coarse for a kickoff window.
  const subTick = async () => {
    const season = config.season;
    const week = await regularWeek(season);
    const n = await sweepContestSubs(week, season);
    if (n) log('contest subs:', n, 'week', week);
  };
  await subTick().catch((e) => log('contest sub error', e.message));
  setInterval(() => subTick().catch((e) => log('contest sub error', e.message)), contestSubsEveryMs());
}

// Only when run as the entrypoint. `contextsFor` is exported for its test, and
// importing this module must not start a scheduler that polls ESPN and writes to
// Supabase as a side effect of loading it.
const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : null;
if (import.meta.url === entry) main().catch((e) => { console.error(e); process.exit(1); });
