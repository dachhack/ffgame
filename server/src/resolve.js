// Server-authoritative resolution.
//
// When BOTH managers are enrolled, this runs the REAL Drip engine (the same
// src/engine/sim.ts the client runs, via server/src/engine.js): each side's
// sealed picks are paired by (game_window, roster_slot) and resolved with full
// metric effects (nuke/erase/streak/drip). When an opponent is NOT enrolled, we
// fall back to base fantasy points off their real Sleeper starters (no hidden
// metrics to resolve) — see baseScore.
//
// Inputs:
//   • live_play rows for the week → injected into the engine via injectWeek so
//     resolveSlot reads them through realPbpFor(week, slug).
//   • sealed_pick rows (enrolled, post-lock) or sleeper_lineup (fallback).
//
// The live H2H path runs the shared resolver (src/engine/liveResolve.ts) — the
// SAME one the in-browser admin force-resolve uses — so the worker and the
// founder's preview produce identical scores. It layers cross-window Field
// General + best-ball backups on top of per-slot resolveSlot. DEF suppress,
// cross-window TE-TD nukes, and the K banker bonus remain simplified there.
import { db } from './supabase.js';
import { installCollegeMetaFor } from './lock.js';
import { config } from './config.js';
import { injectWeek, makePlayer, resolveLiveMatchup, resolveWindow, rowsToPbp, autoLineup, EMPTY, resolveClassicMatchup, CLASSIC_WIN, classicSlots, leagueSlotDefs, leagueBestball, assignSealedRows, playsFor, playEventsFor, latePointsFor } from './engine.js';
import { matchupPremium, premiumTier, hasPremiumContent, gateSide, hasPremiumTargeted, gateTargeted } from './premium.js';
import { slugMeta, normTeam } from '../../packages/core/src/data/slugMeta.ts';
import { starterSlugs } from '../../packages/core/src/data/poolEntry.ts';
// Shared with the client and migration 0110: board weeks above PRESEASON_BASE
// are throwaway practice and never move real coin.
import { isPreseasonWeek as isPracticeWeek } from '../../packages/core/src/data/nflSlate.ts';
import { setLeagueScoring, parseScoring } from '../../packages/core/src/engine/leagueScoring.ts';
import { setLeagueGolf } from '../../packages/core/src/engine/golf.ts';
import { leagueGolfZeroPtsOf } from '../../packages/core/src/engine/classic.ts';
import { setLeagueProjScoring, leagueCatalogOf } from '../../packages/core/src/engine/projScoring.ts';
import { setLeagueFlags, setLeagueAdjustments, hurtFor } from '../../packages/core/src/data/commish.ts';
import { setLiveGameFeed, feedRowsToWeek } from '../../packages/core/src/data/gameFeed.ts';
import { ruledOutSlugs, injuryStatusMap, hurtInGameSlugs } from './injuries.js';
import { playRisk } from '../../packages/core/src/engine/golfFloor.ts';
import { installBullseye, bullseyeCardsFor, bullseyeCfgOf } from './bullseye.js';
import { contestConfigOf, contestCard, contestSquadOf, scoreContest, contestTiebreak, contestScoreAs, contestRedeal } from '../../packages/core/src/engine/contest.ts';
import { classicPoints } from '../../packages/core/src/engine/classic.ts';

/** PPR + K + DST points from a player's RealPlay rows (unenrolled-opponent fallback). */
export function baseScore(plays) {
  let recYds = 0, rushYds = 0, passYds = 0, rec = 0, rushTd = 0, recTd = 0, passTd = 0, sp = 0;
  for (const p of plays) {
    if (p.k === 'pass') { passYds += p.y; if (p.td) passTd++; }
    else if (p.k === 'rush') { rushYds += p.y; if (p.td) rushTd++; }
    else if (p.k === 'rec') { rec++; recYds += p.y; if (p.td) recTd++; }
    else if (p.k === 'fg') sp += p.y < 40 ? 3 : p.y < 50 ? 4 : 5;
    else if (p.k === 'xp') sp += 1; else if (p.k === 'sack') sp += 1;
    else if (p.k === 'int') sp += 3; else if (p.k === 'fumrec') sp += 2;
    else if (p.k === 'dst_td') sp += 6; else if (p.k === 'safety') sp += 2;
  }
  return Math.round((rec + recYds * 0.1 + rushYds * 0.1 + (rushTd + recTd) * 6 + passYds * 0.04 + passTd * 4 + sp) * 10) / 10;
}

async function weekPlayRows(week) {
  // Page through the full week. PostgREST caps an un-ranged select at its
  // max-rows default (1000); a busy Sunday runs to several thousand plays, so an
  // un-paged read would silently truncate and the worker would compute the
  // AUTHORITATIVE scores off an incomplete play set.
  const PAGE = 1000;
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db().from('live_play')
      // EVERY FLAG THE FEED WRITES (v0.533.0). This read stopped at "to", so
      // the first-down, completion/incompletion, sack-taken, kick-vs-punt
      // return, solo/assist, split-sack and pick-six flags never reached the
      // scorer that stamps official finals — every knob keyed on them scored 0
      // there (and a split sack scored whole) while the boards, whose read
      // (liveApi weekLivePlays) has always taken them, showed the points.
      .select('player_slug,c,t,pid,k,y,td,ca,tg,"to",fd,cp,ic,sk,rk,tt,hf,p6')
      .eq('week', week)
      .order('id', { ascending: true }) // stable total order (bigint PK) for paging
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const page = data ?? [];
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows;
}

/** Fetch the week's plays ONCE and inject them into the engine's PBP cache. Call
 *  this once per tick before resolving many matchups — they all read the same
 *  global week feed, so per-matchup re-fetching is pure waste at scale. */
export async function injectWeekPlays(week) {
  const rows = await weekPlayRows(week);
  const by = rowsToPbp(rows);
  injectWeek(week, by);

  // THE POSSESSION GATE (v0.339.5). A drip accrues per minute of OFFENSE:
  // sim.offSecs gates it on possession intervals from realPossFor — which
  // reads the baked week cache only the client's HTTP fetch ever fills —
  // falling back (v0.339.2) to feedPossFor, which reads the game-feed store.
  // This worker filled NEITHER: it injected plays and nothing else, so offSecs
  // hit its unknown-data fallback (`return t1 - t0`) and every drip this
  // worker EVER RESOLVED accrued on every game minute. That over-credit is
  // the 11.7 the app published for a 32-yard receiver the web's own engine
  // settled at 5.5 — roughly 2× on a ~50% possession split — and since these
  // rows decide window battles, it flipped a window from LOST to WON.
  //
  // Same table, same shape the web installs (weekGameFeeds → feedRowsToWeek);
  // the `tm` on each play is what possFromPlays derives possession from.
  // An empty week installs an empty feed and drips stay ungated — "unknown"
  // degrades soft by design (offSecs), so a feed outage over-credits rather
  // than zeroing every drip. On a query ERROR, install nothing: the process
  // may still hold last tick's feed, and stale possession beats none.
  const { data: feeds, error: feedErr } = await db().from('game_feed')
    .select('key, away, home, plays, state').eq('week', week);
  if (feedErr) console.error(new Date().toISOString(), 'inject wk', week, 'game_feed read failed (drips run ungated):', feedErr.message);
  else setLiveGameFeed(week, feedRowsToWeek(feeds ?? []));

  console.log(new Date().toISOString(), 'inject wk', week, rows.length, 'plays,', Object.keys(by).length, 'players,',
    feedErr ? 'feed ERR' : `${(feeds ?? []).length} game feeds`);
}

// The per-matchup gatherers below take an optional `ctx` (from prefetchTick). When
// present they read from the bulk-prefetched maps — no per-matchup query — which is
// what keeps the Sunday tick fast at ~100 leagues (one tick = ~5 bulk reads instead
// of ~6 × 600). When `ctx` is absent (sim / single-matchup CLI) they self-fetch,
// byte-identical to before.

/** Enrolled side's revealed picks: [{ win, slot, slug, metric }] — LOCKED rows
 *  only (windows seal at their own kickoff, so mid-week this is the windows
 *  already underway). Returns [] when the manager HAS picks but none are sealed
 *  yet (e.g. a deliberately-empty TNF — nothing fields until Sunday); null only
 *  when they have no picks at all (caller then uses the auto-lineup fallback).
 *  Without the distinction, a manager's real-but-unsealed week would resolve as
 *  a phantom AI lineup until their first window locked. */
// Saved picks score for ANY claimed seat (founder's ruling, live playtest
// 8/15): a manager who set a lineup gets scored on it whether or not the seat
// is "enrolled" — what the board reveals is what the resolver fields.
// Enrollment still gates everything else it gated; it just no longer zeroes a
// lineup somebody actually set. Truly empty/absent seats keep the aiSide /
// policy fallbacks below.
/** Every sealed row on a matchup, ALL authors — the seat-assignment pass
 *  (assignSealedRows) decides which seat each row belongs to. Fetching by
 *  author was the vacated-seat bug: rows outlive a seat reassignment, so a
 *  previous occupant's locked lineup rendered on the board (getRevealedPicks
 *  reads by matchup) while the resolver, matching rows to the CURRENT
 *  membership, fielded nothing. */
async function matchupSealedRows(matchup, ctx) {
  if (ctx) return ctx.allPicks.get(matchup.id) ?? [];
  const { data } = await db().from('sealed_pick')
    .select('app_user_id,game_window,roster_slot,player_slug,metric_id,locked')
    .eq('matchup_id', matchup.id).not('player_slug', 'is', null);
  return data ?? [];
}

/** A seat's rows → the resolver's pick shape. null = the seat has NO rows at
 *  all (fallbacks apply); [] = rows exist but none locked yet (a set-but-unsealed
 *  lineup fields empty rather than getting an AI rebuild — same distinction
 *  enrolledPicks drew). */
const seatPicks = (rows) => {
  if (!rows.length) return null;
  return rows.filter((p) => p.locked).map((p) => ({ win: p.game_window, slot: p.roster_slot, slug: p.player_slug, metric: p.metric_id }));
};

/** A roster's real Sleeper STARTERS (the unenrolled-opponent fallback / player pool).
 *
 *  starters_json now holds the manager's whole roster — starters, bench, IR,
 *  taxi — because a human fielding a lineup should be able to pick anyone they
 *  own. This fallback deliberately does NOT widen with it: it stands in for an
 *  absent manager, and the lineup an absent manager would have fielded is the
 *  one Sleeper has them starting, not their IR stash. Filtering here keeps the
 *  scoring rule exactly what it was. */
async function lineupSlugs(matchup, rosterId, ctx) {
  if (ctx) return ctx.lineups.get(`${matchup.league_id}:${rosterId}`) ?? [];
  const { data } = await db().from('sleeper_lineup').select('starters_json')
    .eq('league_id', matchup.league_id).eq('week', matchup.week).eq('roster_id', rosterId).maybeSingle();
  return starterSlugs(data?.starters_json);
}

/** A side's armed loadout (applied_state.payload_json) for this matchup — buffs and
 *  metric unlocks bought via the arm RPCs / the AI budget pass. Empty when none. */
async function loadout(matchupId, appUserId, ctx) {
  if (!appUserId) return {};
  if (ctx) return ctx.applied.get(`${matchupId}:${appUserId}`) ?? {};
  const { data } = await db().from('applied_state').select('payload_json')
    .eq('matchup_id', matchupId).eq('app_user_id', appUserId).maybeSingle();
  return data?.payload_json ?? {};
}
/** The league's scoring adjustments (0143) — raw settings_json.scoring or null. */
async function leagueScoringOf(leagueId, ctx) {
  if (ctx) return ctx.scoring?.get(leagueId) ?? null;
  const { data } = await db().from('league').select('settings_json').eq('id', leagueId).maybeSingle();
  return data?.settings_json?.scoring ?? null;
}

/** The league's game mode (0157): 'drip' (default) | 'classic', plus the
 *  classic PPR knob and the best-ball slot set (0159). Classic resolves
 *  through resolveClassicMatchup below.
 *
 *  EXPORTED because settings_json's key names are not the engine's: the builder
 *  spec is stored as `roster_slots` and read as `slots`. Handing raw
 *  settings_json to leagueSlotDefs doesn't fail — it silently returns the
 *  DEFAULT nine spots, so a builder league gets a lineup written against slots
 *  it does not have. One mapper, and every caller goes through it. */
export const modeOfSettings = (s) => ({
  mode: s?.game_mode === 'classic' ? 'classic' : 'drip',
  ppr: Number.isFinite(Number(s?.ppr)) ? Number(s.ppr) : 1,
  bestball: Array.isArray(s?.bestball) ? s.bestball.map(String) : [],
  // The commissioner's classic scoring overrides (0160) — raw; the engine's
  // normalizeClassicScoring supplies every default.
  scoring: (s?.scoring_classic && typeof s.scoring_classic === 'object') ? s.scoring_classic : null,
  // The configured starting lineup (0161) — raw counts; classicSlots defaults.
  roster: (s?.roster_classic && typeof s.roster_classic === 'object') ? s.roster_classic : null,
  // The roster BUILDER spec (0163) — ordered spots with per-spot eligibility +
  // best ball; when present it wins over roster/bestball (leagueSlotDefs /
  // leagueBestball resolve the precedence engine-side).
  slots: Array.isArray(s?.roster_slots) ? s.roster_slots : null,
  // GOLF (0200): lowest weekly total wins. Carried here because everything
  // that ranks a player — the resolver's best-ball fill, the auto-slot, the
  // seat agents — has to know, and they all read the league through this
  // mapper. The SCORES don't change; which end of them is good does.
  golf: s?.golf === true,
  // BULLSEYE (0446): the variant ('slots' | 'total') and the radius override,
  // raw — the engine's bullseyeConfigOf owns the defaults and the clamps.
  bullseye: s?.bullseye === 'slots' || s?.bullseye === 'total' ? s.bullseye : null,
  bullseye_radius: Number.isFinite(Number(s?.bullseye_radius)) ? Number(s.bullseye_radius) : null,
  bullseye_deal: s?.bullseye_deal === 'team' ? 'team' : null,
  // DFS BULLSEYE (0462): a salary-cap contest league scored by the dart.
  dfs_bullseye: s?.dfs_bullseye === true,
  // CONTEST LEAGUES (0466): the settings the contest engine reads, raw.
  contest: s?.contest === 'high' || s?.contest === 'golf' || s?.contest === 'bullseye' ? s.contest : null,
  contest_format: s?.contest_format === 'h2h' || s?.contest_format === 'board' ? s.contest_format : null,
  budget: Number.isFinite(Number(s?.budget)) ? Number(s.budget) : null,
  // DRIP COIN (v0.699.2, founder: "Double or nothing still not showing the doubled score"): whether the league's
  // coin is on. The resolver loads a week's plays only when it is — and this mapper never carried it, so no play
  // ever scored on the worker (the board showed the chip; the stored final read the raw points).
  coin: s?.coin === true,
});
async function leagueModeOf(leagueId, ctx) {
  if (ctx) return ctx.mode?.get(leagueId) ?? { mode: 'drip', ppr: 1, bestball: [], scoring: null, roster: null, slots: null, golf: false, bullseye: null, bullseye_radius: null, bullseye_deal: null };
  const { data } = await db().from('league').select('settings_json').eq('id', leagueId).maybeSingle();
  return modeOfSettings(data?.settings_json);
}

/** The league's player flags (0144) — rows for the engine cache, [] when none. */
async function leagueFlagsOf(leagueId, ctx) {
  if (ctx) return ctx.flags?.get(leagueId) ?? [];
  const { data } = await db().from('player_flag').select('slug,label,rules').eq('league_id', leagueId);
  return (data ?? []).map((r) => ({ slug: r.slug, label: r.label, rules: r.rules ?? {} }));
}

/** The commissioner's point adjustments (0355) for a league-week — rows for
 *  the engine cache, [] when none. Classic only; the drip branches never read
 *  them. */
async function leagueAdjustmentsOf(leagueId, week, ctx) {
  if (ctx?.adjust) return ctx.adjust.get(leagueId) ?? [];
  const { data } = await db().from('player_adjustment').select('week,slug,points,hurt')
    .eq('league_id', leagueId).eq('week', week);
  return data ?? [];
}

/** Seats whose roster is illegal right now (0360), as a Set of roster ids —
 *  their best-ball spots don't fill. */
async function illegalRostersOf(leagueId, ctx) {
  if (ctx?.illegal) return ctx.illegal.get(leagueId) ?? new Set();
  const { data } = await db().rpc('league_illegal_rosters', { p_league_ids: [leagueId] });
  return new Set((data ?? []).map((r) => r.roster_id));
}

/** The league's missed-pick policy: 'best_lineup' (default) | 'ai' | 'empty'. */
async function lineupPolicy(leagueId, ctx) {
  if (ctx) return ctx.policy.get(leagueId) ?? 'best_lineup';
  const { data } = await db().from('league').select('lineup_policy').eq('id', leagueId).maybeSingle();
  return data?.lineup_policy ?? 'best_lineup';
}

/** Bulk-load everything the gatherers above read, for a whole tick's live matchups,
 *  in ~5 queries instead of ~6 per matchup — the round-trip cost the 100-league
 *  load test surfaced (the 0034-indexed scan itself is negligible). Returns a `ctx`
 *  to pass as resolveMatchup's `opts.ctx`. `week` is the tick's week (lineups are
 *  week-scoped; a tick's live matchups all share one week). Without it, resolveMatchup
 *  self-fetches per matchup exactly as before. */
export async function prefetchTick(live, week) {
  const leagueIds = [...new Set(live.map((m) => m.league_id))];
  const matchupIds = live.map((m) => m.id);
  const [mem, lg, lu, ap, pk, fl, ag, adj] = await Promise.all([
    db().from('league_membership').select('league_id,sleeper_roster_id,app_user_id,enrolled,controller').in('league_id', leagueIds),
    db().from('league').select('id,lineup_policy,settings_json').in('id', leagueIds),
    db().from('sleeper_lineup').select('league_id,roster_id,starters_json').in('league_id', leagueIds).eq('week', week),
    db().from('applied_state').select('matchup_id,app_user_id,payload_json').in('matchup_id', matchupIds),
    db().from('sealed_pick').select('matchup_id,app_user_id,game_window,roster_slot,player_slug,metric_id,locked').in('matchup_id', matchupIds).not('player_slug', 'is', null),
    db().from('player_flag').select('league_id,slug,label,rules').in('league_id', leagueIds),
    db().from('seat_agent').select('league_id,roster_id,agent_user_id').in('league_id', leagueIds),
    db().from('player_adjustment').select('league_id,week,slug,points,hurt').in('league_id', leagueIds).eq('week', week),
  ]);
  const members = new Map();   // leagueId -> Map(roster -> member)
  for (const m of mem.data ?? []) {
    if (!members.has(m.league_id)) members.set(m.league_id, new Map());
    members.get(m.league_id).set(m.sleeper_roster_id, m);
  }
  const policy = new Map((lg.data ?? []).map((r) => [r.id, r.lineup_policy ?? 'best_lineup']));
  const scoring = new Map((lg.data ?? []).map((r) => [r.id, r.settings_json?.scoring ?? null]));
  const mode = new Map((lg.data ?? []).map((r) => [r.id, modeOfSettings(r.settings_json)]));
  const flags = new Map();     // leagueId -> [{slug,label,rules}] (0144 rules ride the resolve)
  for (const r of fl.data ?? []) {
    if (!flags.has(r.league_id)) flags.set(r.league_id, []);
    flags.get(r.league_id).push({ slug: r.slug, label: r.label, rules: r.rules ?? {} });
  }
  const lineups = new Map();   // `${leagueId}:${roster}` -> slugs[]
  // Starters only — same reasoning as lineupSlugs. The prefetch path and the
  // per-matchup path MUST agree; they are the same rule read two ways, and a
  // divergence would score a league differently depending on tick size.
  for (const r of lu.data ?? []) lineups.set(`${r.league_id}:${r.roster_id}`, starterSlugs(r.starters_json));
  // The raw squads too (0462): a DFS Bullseye squad's SLOT is the game, and
  // the slug list above drops it.
  const lineupRows = new Map();
  for (const r of lu.data ?? []) lineupRows.set(`${r.league_id}:${r.roster_id}`, r.starters_json);
  const applied = new Map();   // `${matchupId}:${appUser}` -> payload
  for (const r of ap.data ?? []) applied.set(`${r.matchup_id}:${r.app_user_id}`, r.payload_json ?? {});
  const allPicks = new Map();  // matchupId -> raw sealed rows, ALL authors (seat assignment happens per-resolve)
  for (const p of pk.data ?? []) {
    if (!allPicks.has(p.matchup_id)) allPicks.set(p.matchup_id, []);
    allPicks.get(p.matchup_id).push(p);
  }
  const agents = new Map();    // `${leagueId}:${roster}` -> agent uid (0180: unclaimed classic seats)
  for (const r of ag.data ?? []) agents.set(`${r.league_id}:${r.roster_id}`, r.agent_user_id);
  const adjust = new Map();    // leagueId -> [{week,slug,points}] (0355, this week only)
  for (const r of adj.data ?? []) {
    if (!adjust.has(r.league_id)) adjust.set(r.league_id, []);
    adjust.get(r.league_id).push({ week: r.week, slug: r.slug, points: r.points });
  }
  // 0360: which seats are illegal, asked only of the leagues it can change —
  // classic ones with a best-ball spot. Everyone else's lineup gate is the
  // table trigger's, and costs the tick nothing.
  const bbLeagues = [...mode].filter(([, gm]) => gm?.mode === 'classic' && leagueBestball(gm).length > 0).map(([id]) => id);
  const ill = bbLeagues.length ? await db().rpc('league_illegal_rosters', { p_league_ids: bbLeagues }) : { data: [] };
  const illegal = new Map();   // leagueId -> Set(roster) (0360: best ball stays off)
  for (const r of ill?.data ?? []) {
    if (!illegal.has(r.league_id)) illegal.set(r.league_id, new Set());
    illegal.get(r.league_id).add(r.roster_id);
  }
  // BULLSEYE (0446): the published cards for the leagues that play it, so the
  // install before each classic resolve is a lookup, not a read.
  const bullLeagues = [...mode].filter(([, gm]) => bullseyeCfgOf(gm)).map(([id]) => id);
  const cards = await bullseyeCardsFor(bullLeagues, week);
  return { members, policy, scoring, mode, flags, lineups, lineupRows, applied, allPicks, agents, adjust, illegal, cards };
}

/** Resolve one matchup → write matchup_state (per game_window) + finals when final.
 *  `override` (sim only): { home, away } pick arrays [{win,slot,slug,metric}] that
 *  bypass enrollment/sealed-pick gathering so both sides resolve with full metrics.
 *
 *  `opts.dryRun` (v0.472.0) RESOLVES AND WRITES NOTHING — no matchup_state, no
 *  finals, no coin — and hands back the per-slot detail as `slots`. It exists
 *  because the only way to compare the board's arithmetic with the server's is
 *  to see the server's, slot by slot, and the founder could not be asked to run
 *  a scorer that rewrites the season in order to look at it. The resolve above
 *  it is the SAME code down to the last install, because a read-only twin that
 *  scored differently would answer a question nobody asked. */
export async function resolveMatchup(matchup, playerIndex, override, opts = {}) {
  // Plays are global per week. The tick injects them once (injectWeekPlays) and
  // passes playsInjected, so we skip the whole-week re-fetch per matchup. Standalone
  // callers (sim / single-matchup CLI) omit it and self-fetch as before.
  if (!opts.playsInjected) injectWeek(matchup.week, rowsToPbp(await weekPlayRows(matchup.week)));
  // WHAT THE INDEX DOES NOT KNOW, THE SLUG STILL SAYS (v0.474.0).
  //
  // The player index is built from Sleeper's directory, so it holds real
  // people. K and D/ST ride synthetic TEAM-UNIT slugs instead — `bal-k`,
  // `car-dst` — and the index has never had an entry for one. `metaForSlug`
  // answered null, and `makePlayer` defaults a missing position to 'WR'. So
  // every kicker and every defense on a native roster was a WIDE RECEIVER to
  // this function.
  //
  // WHICH BROKE EXACTLY ONE THING, SILENTLY. A manual K or D/ST pick still
  // scored — it arrives as a sealed pick and classicPoints reads the slug —
  // so most leagues looked fine. But a BEST-BALL K spot accepts only K, and a
  // best-ball D/ST spot only DEF, and bestballFill judges eligibility by this
  // `pos`. With every candidate mislabelled WR, those two spots could never
  // find anybody: they stayed empty, scored 0, and did so in the stored final,
  // the weekly report, the standings and the playoff seeding. Founder, over a
  // board reading 123.00 against a report reading 101.00 — that gap was his
  // kicker and his defense, every week, all season. Every one of the eight
  // deltas was a whole number because K and DST points are whole numbers.
  //
  // Core's `slugMeta` has always derived team units from the suffix; the
  // server just never asked it. It is a pure lookup and already imported.
  // `opts.legacyTeamUnits` (v0.479.0, DIAGNOSTIC, dry runs only): resolve with
  // the PRE-v0.474.0 rule — index or nothing, so a team unit falls to
  // makePlayer's 'WR' — to ask whether a drip week's stored finals are exactly
  // what that rule produced. Never passed on a writing path.
  const meta = (slug) => playerIndex?.metaForSlug(slug) ?? (slug && !(opts.legacyTeamUnits && opts.dryRun) ? slugMeta(slug) : null);
  // THE LEAGUE'S POOL SAYS WHAT POSITION HE PLAYS HERE (v0.531.0). The boards
  // take a native league's positions from league_pool; this resolver took them
  // from the Sleeper index and the slug, and the two disagreed exactly where it
  // hurt — a head coach, a punter, a CB or a DE scored 0 in the stored final
  // while the board showed his points. Filled by the classic branch below
  // before any lineup is built; empty (no effect) for drip.
  const poolPos = new Map();
  const player = (slug) => { const m = meta(slug); return makePlayer(slug, poolPos.get(slug) ?? m?.pos, m?.team, m?.full); };

  const ctx = opts.ctx;
  let members;
  if (ctx) {
    const lm = ctx.members.get(matchup.league_id);
    members = [matchup.home_roster_id, matchup.away_roster_id].map((r) => lm?.get(r)).filter(Boolean);
  } else {
    ({ data: members } = await db().from('league_membership')
      .select('sleeper_roster_id,app_user_id,enrolled,controller').eq('league_id', matchup.league_id)
      .in('sleeper_roster_id', [matchup.home_roster_id, matchup.away_roster_id]));
  }
  const byRoster = new Map((members ?? []).map((m) => [m.sleeper_roster_id, m]));
  const policy = await lineupPolicy(matchup.league_id, ctx);
  // League scoring adjustments (0143): FETCHED here with the other awaits,
  // INSTALLED synchronously right before each resolve call below. The tick
  // resolves matchups 20-at-a-time under Promise.all, so an install separated
  // from its resolve by an await could be overwritten by a sibling matchup —
  // set-then-resolve in one synchronous run is what keeps leagues isolated.
  const scoringKnobs = parseScoring(await leagueScoringOf(matchup.league_id, ctx));
  const flagRows = await leagueFlagsOf(matchup.league_id, ctx);

  // A side's effective lineup AND its armed in-slot buffs. Power-ups (buffs +
  // metric unlocks) are PAID and live in applied_state, keyed by app_user — so any
  // side with an app_user (human OR an AI team flipped from a manager) resolves
  // with exactly what it bought; an app_user-less seat fields a plain lineup, no
  // power-ups. The AI's purchases are made by the lock-time budget pass (it spends
  // its own wallet, blind, on its own roster). Lineups: explicit AI / empty seat /
  // missed-pick (per policy) → auto-lineup using the unlocks the team owns; a
  // human's sealed picks if set. The auto-lineup is rebuilt with exactly the
  // owned unlocks + purchased extra slots in applied_state (written by the
  // lock-time budget pass), so it matches the materialized board picks.
  const outsForAi = await ruledOutSlugs();
  const aiSide = async (rosterId, mem) => {
    const load = mem?.app_user_id ? await loadout(matchup.id, mem.app_user_id, ctx) : {};
    const owned = new Set(Array.isArray(load.unlocks) ? load.unlocks : []);
    const extra = Number.isFinite(load.extra) ? load.extra : 0;
    return {
      // Permanent AI seats (pods, fake leagues) get the NUKER persona draw —
      // measured drama at zero balance cost (findings §21); human autofill and
      // empty seats stay vanilla, matching lock.js.
      // Ruled-out players never enter the computed lineup (v0.341.2) — the
      // same O/IR bar the classic resolve and the lock-time fill apply.
      picks: autoLineup((await lineupSlugs(matchup, rosterId, ctx)).filter((s) => !outsForAi.has(s)), matchup.week, owned, extra,
        mem?.controller === 'ai' ? `${matchup.league_id}:${rosterId}` : undefined),
      buffs: Array.isArray(load.buffs) ? load.buffs : [],
      // The AI's lock-time budget pass places targeted battle plays (rivalry /
      // ghost — findings §17) into the same targeted payload the human RPCs use.
      targeted: load.targeted,
    };
  };
  // Seat assignment (0199.2): every sealed row on the matchup, split between
  // the two seats by CURRENT occupant — with an orphaned lineup (author on
  // neither seat: a reassigned/vacated seat) adopted by the seat that plainly
  // owns it (single foreign author, exactly one seat without rows of its own).
  // The boards run the SAME rule inside getRevealedPicks, so what renders is
  // what scores. Ambiguous orphans are dropped on both sides of that contract.
  const homeMem = byRoster.get(matchup.home_roster_id);
  const awayMem = byRoster.get(matchup.away_roster_id);
  // SEAT AGENTS (0180): an unclaimed classic seat's rows are authored by its
  // agent, so the agent's uid IS the seat's identity here. Passing it
  // explicitly matters most when BOTH seats are agent-held — two foreign
  // authors would be ambiguous orphans otherwise, and both lineups would
  // silently field nothing.
  const agentUid = async (rosterId) => {
    if (ctx) return ctx.agents?.get(`${matchup.league_id}:${rosterId}`) ?? null;
    const { data } = await db().from('seat_agent').select('agent_user_id')
      .eq('league_id', matchup.league_id).eq('roster_id', rosterId).maybeSingle();
    return data?.agent_user_id ?? null;
  };
  const homeSeatUid = homeMem?.app_user_id ?? await agentUid(matchup.home_roster_id);
  const awaySeatUid = awayMem?.app_user_id ?? await agentUid(matchup.away_roster_id);
  const seatRows = (matchup.status !== 'scheduled' && !override)
    ? assignSealedRows(await matchupSealedRows(matchup, ctx), homeSeatUid, awaySeatUid)
    : { home: [], away: [] };
  const sideLineup = async (rosterId) => {
    const mem = byRoster.get(rosterId);
    const picks = seatPicks(rosterId === matchup.home_roster_id ? seatRows.home : seatRows.away);
    // SEALED-FIRST (the 8/15 ruling, completed): locked sealed rows are the
    // lineup for ANY seat that has them — AI/auto-pilot seats included, whose
    // rows were materialized at lock. The aiSide rebuild is for seats with NO
    // sealed rows; letting it override real rows is how an AI seat in a week
    // with no sleeper_lineup (preseason) scored 0 while the board showed its
    // picks. The AI's bought buffs still ride along via the loadout below.
    if (mem?.controller === 'ai' && !(picks && picks.length)) return aiSide(rosterId, mem);
    if (picks) {
      // Buffs + targeted power-ups (swaps / EMP / DoN / Bye Steal) come from the
      // same applied_state payload the arm/apply RPCs write. comboQty = combo
      // drip unlocks purchased (one combodrip slot per purchase; a legacy set
      // flag without a qty reads as 1).
      // mem can be absent when an orphaned lineup was adopted by a seat whose
      // membership row is gone — the picks score, with no purchased extras.
      const load = await loadout(matchup.id, mem?.app_user_id, ctx);
      const unlocks = Array.isArray(load.unlocks) ? load.unlocks : [];
      const comboQty = Number(load.unlockQty?.['unlock-combo-drip'] ?? (unlocks.includes('unlock-combo-drip') ? 1 : 0));
      // buffsAt (0259): per-buff arm stamps (epoch ms) — a mid-week arm only
      // counts windows kicking after it (liveResolve.buffsForWindow).
      return { picks, buffs: Array.isArray(load.buffs) ? load.buffs : [], buffsAt: load.buffsAt, targeted: load.targeted, comboQty };
    }
    if (!mem?.enrolled || !mem?.app_user_id) return aiSide(rosterId, mem);
    if (policy === 'empty') return { picks: null, buffs: [] };
    return aiSide(rosterId, mem);
  };
  const home = override ? { picks: override.home, buffs: [] } : await sideLineup(matchup.home_roster_id);
  const away = override ? { picks: override.away, buffs: [] } : await sideLineup(matchup.away_roster_id);
  let homePicks = home.picks, awayPicks = away.picks;
  let homeBuffs = home.buffs, awayBuffs = away.buffs;
  let homeTargeted = home.targeted, awayTargeted = away.targeted;
  // A DRY-RUN "WHAT IF" (v0.749.9, #1482): opts.targetedPatch = { side, key,
  // field, clock } re-times one live card for a preview — the freeze-delta
  // errand scores a matchup twice, as recorded and as it should have landed,
  // and the difference is that card's effect alone. Dry runs only.
  if (opts.dryRun && opts.targetedPatch) {
    const tp = opts.targetedPatch;
    // The side is whichever already holds the card: a re-time, never a new play.
    tp.side = homeTargeted?.[tp.field]?.[tp.key] != null ? 'home' : awayTargeted?.[tp.field]?.[tp.key] != null ? 'away' : null;
    if (!tp.side) throw new Error(`no ${tp.field} card at ${tp.key} on either side`);
    const cur = tp.side === 'home' ? homeTargeted : awayTargeted;
    const next = { ...(cur ?? {}), [tp.field]: { ...((cur ?? {})[tp.field] ?? {}), [tp.key]: Number(tp.clock) } };
    if (tp.side === 'home') homeTargeted = next; else awayTargeted = next;
  }

  // Premium enforcement (docs/premium-model.md): a NON-premium matchup can't field premium
  // positions (K/DST/IDP), premium-unlock metrics, or premium power-ups. Stripped here at the
  // authoritative resolve regardless of how the rows were written. The cheap pre-check skips
  // the matchup_premium() RPC unless a side actually holds premium content.
  // GATED OFF for the 2026 pilot (config.premiumEnforcement): the premium schema
  // isn't provisioned, so matchup_premium() fails closed and this block would
  // strip every K/DST pick from live scoring while the client shows them unlocked.
  if (config.premiumEnforcement) {
    const tier = await premiumTier();
    const posOf = (slug) => slugMeta(slug).pos;
    if (hasPremiumContent(homePicks, homeBuffs, tier, posOf) || hasPremiumContent(awayPicks, awayBuffs, tier, posOf)
      || hasPremiumTargeted(homeTargeted, tier) || hasPremiumTargeted(awayTargeted, tier)) {
      if (!(await matchupPremium(matchup.id))) {
        if (homePicks) { const g = gateSide(homePicks, homeBuffs, tier, posOf); homePicks = g.picks; homeBuffs = g.buffs; }
        if (awayPicks) { const g = gateSide(awayPicks, awayBuffs, tier, posOf); awayPicks = g.picks; awayBuffs = g.buffs; }
        homeTargeted = gateTargeted(homeTargeted, tier);
        awayTargeted = gateTargeted(awayTargeted, tier);
      }
    }
  }

  const states = []; // { game_window, home_score, away_score }
  let slotRows = []; // per-slot detail: { win, side, slot, slug, metric, score }
  let homeTotal = 0, awayTotal = 0;
  const gameMode = await leagueModeOf(matchup.league_id, ctx);
  let adjustRows = gameMode.mode === 'classic' ? await leagueAdjustmentsOf(matchup.league_id, matchup.week, ctx) : [];
  // HURT IN HIS GAME (v0.701.0): the worker's own waivers, from the injury report dated to his game, ride the same
  // rows as the commissioner's — the engine's dart reads one cache (hurtFor).
  if (gameMode.mode === 'classic' && (gameMode.bullseye || gameMode.dfs_bullseye || gameMode.contest === 'bullseye')) {
    const hurt = await hurtInGameSlugs(matchup.week);
    if (hurt.size) adjustRows = [...adjustRows, ...[...hurt].filter((slug) => !adjustRows.some((r) => r.slug === slug && r.hurt)).map((slug) => ({ week: matchup.week, slug, points: 0, hurt: true }))];
  }
  let coin = null; // weekly drip-coin per side (only the real-engine H2H path earns it)
  const toLive = (p) => ({ win: p.win, slot: p.slot, player: player(p.slug), metricId: p.metric || 'rush' });

  // Targeted payloads (validated + clamped by the apply RPCs, migration 0060)
  // → engine extras. Slugs become engine Players; numbers re-clamped defensively.
  const toExtras = (t) => {
    if (!t) return undefined;
    const ex = {};
    if (t.don?.win != null && t.don?.slot != null) ex.don = { win: String(t.don.win), slot: String(t.don.slot) };
    // Manual backup assignments (0137): "win#slot" → "win#slot", RPC-validated;
    // re-stringified defensively like everything else in this payload.
    if (t.backups && Object.keys(t.backups).length) {
      ex.backups = {};
      for (const [bk, tk] of Object.entries(t.backups)) ex.backups[String(bk)] = String(tk);
    }
    if (t.byeSteal?.slug) ex.byeSteal = {
      win: String(t.byeSteal.win), slot: String(t.byeSteal.slot),
      // Defensive re-clamp; the engine clamps again at BYE_STEAL_CAP (16, §19).
      player: player(t.byeSteal.slug), pts: Math.max(0, Math.min(16, Number(t.byeSteal.pts) || 0)),
    };
    if (t.emp && Object.keys(t.emp).length) {
      ex.emp = {};
      for (const [w, c] of Object.entries(t.emp)) ex.emp[w] = Math.max(0, Math.min(3900, Number(c) || 0));
    }
    if (t.swaps && Object.keys(t.swaps).length) {
      ex.swaps = {};
      for (const [k, s] of Object.entries(t.swaps)) ex.swaps[k] = {
        toMetricId: s.toMetric ?? undefined,
        toPlayer: s.toPlayer ? player(s.toPlayer) : undefined,
        atClock: Math.max(0, Math.min(3900, Number(s.atClock) || 0)),
        atRt: s.atRt != null ? Number(s.atRt) : undefined,
      };
    }
    // Battle plays (v0.124.0): rivalry = armed window ids; ghost / lead-change /
    // grudge / jinx / red-herring = 'win|slot' lists; the live tacticals map
    // 'win|slot' → fire game-clock (re-clamped). Written by the AI budget pass
    // (lock.js, findings §17) — and by the client apply RPCs once extended.
    for (const k of ['rivalry', 'ghost', 'leadChange', 'grudge', 'jinx', 'redHerring', 'underdog', 'clutchDon']) {
      if (Array.isArray(t[k]) && t[k].length) ex[k] = t[k].map(String);
    }
    for (const k of ['surge', 'coldSnap', 'napalm', 'bunker', 'clutchEncore', 'clutchCounter']) {
      if (t[k] && Object.keys(t[k]).length) {
        ex[k] = {};
        for (const [slot, c] of Object.entries(t[k])) ex[k][slot] = Math.max(0, Math.min(3900, Number(c) || 0));
      }
    }
    return Object.keys(ex).length ? ex : undefined;
  };

  // ── CONTEST LEAGUES (0466, docs/dfs-bullseye.md §13) ───────────────────────
  // A salary-cap league: each side's squad is its sleeper_lineup on the
  // league's own spots, each player priced by the league's catalog (its
  // per-position overrides, scoped bonuses and flags installed below), and
  // the week scored HIGH, GOLF or under the week's card. Ahead of classic —
  // these leagues are classic by game_mode so the commissioner's editors
  // apply, but their lineup is a squad, not a roster. A leaderboard row pairs
  // a seat with itself; both sides then score the same squad, and its board
  // reads `home`.
  const contestCfg = contestConfigOf({
    contest: gameMode.contest, contest_format: gameMode.contest_format, budget: gameMode.budget,
    roster_slots: gameMode.slots, dfs_bullseye: gameMode.dfs_bullseye, bullseye: gameMode.bullseye, bullseye_radius: gameMode.bullseye_radius,
    coin: gameMode.coin,
  });
  let dfsTb = null;   // { home, away } tie-break distances (v0.660.1)
  if (contestCfg) {
    const squadOf = async (rid) => {
      if (ctx?.lineupRows) return ctx.lineupRows.get(`${matchup.league_id}:${rid}`) ?? null;
      const { data } = await db().from('sleeper_lineup').select('starters_json')
        .eq('league_id', matchup.league_id).eq('week', matchup.week).eq('roster_id', rid).maybeSingle();
      return data?.starters_json ?? null;
    };
    const homeSquad = contestSquadOf(await squadOf(matchup.home_roster_id), contestCfg.slots);
    const awaySquad = matchup.away_roster_id === matchup.home_roster_id ? homeSquad : contestSquadOf(await squadOf(matchup.away_roster_id), contestCfg.slots);
    // The installs classicPoints reads, synchronously before the scoring and
    // unconditionally (module globals: no league inherits another's).
    setLeagueScoring(scoringKnobs, matchup.league_id);
    setLeagueFlags(matchup.league_id, flagRows);
    setLeagueAdjustments(matchup.league_id, adjustRows);
    setLeagueGolf(contestCfg.contest === 'golf', leagueGolfZeroPtsOf(gameMode));
    const catalog = leagueCatalogOf(gameMode);
    setLeagueProjScoring(catalog);
    const card = contestCfg.contest === 'bullseye' ? contestCard(matchup.league_id, matchup.week, contestCfg.slots, catalog) : null;
    // SEALED (v0.660.1): until a player's own game kicks off he is neither
    // written nor scored — an opponent reads matchup_state, and a zero there
    // would name him. The tick hands the week's kickoffs; a final has none
    // pending (and stampFinals passes none).
    const kicks = matchup.status === 'final' ? null : (opts.teamKicks ?? null);
    const nowMs = Date.now();
    const pending = (slug) => {
      if (!kicks) return false;
      const team = normTeam(meta(slug)?.team ?? '');
      const k = kicks[team] ?? kicks[String(meta(slug)?.team ?? '').toUpperCase()];
      return Number.isFinite(k) && k > nowMs;
    };
    // IN PLAY (v0.685.1): kicked off, not yet done — the tick hands the done
    // teams; a final week has none in play.
    const live = (slug) => {
      if (!kicks) return false;
      const team = normTeam(meta(slug)?.team ?? '');
      const k = kicks[team] ?? kicks[String(meta(slug)?.team ?? '').toUpperCase()];
      return Number.isFinite(k) && k <= nowMs && !(opts.doneTeams?.has(team));
    };
    // HIS GAME IS OVER (v0.699.1): Double or Nothing and Floor settle on the player's own final, not the matchup's
    const done = (slug) => !!opts.doneTeams?.size && opts.doneTeams.has(normTeam(meta(slug)?.team ?? ''));
    // THE PLAYS (0484): each side's armed plays, when the league's coin is on.
    let plays;
    if (contestCfg.coin) {
      const { data: pr } = await db().from('contest_play').select('roster_id, play_id, slot, proj')
        .eq('league_id', matchup.league_id).eq('week', matchup.week).in('roster_id', [matchup.home_roster_id, matchup.away_roster_id]);
      const of = (rid) => (pr ?? []).filter((x) => x.roster_id === rid).map((x) => ({ id: x.play_id, slot: x.slot, proj: x.proj == null ? null : Number(x.proj) }));
      plays = { home: of(matchup.home_roster_id), away: of(matchup.away_roster_id) };
    }
    // THE TIE-BREAKER (v0.660.1): each seat's own spot and number — re-dealt once if the seat paid for it (0485).
    const tiebreak = card ? {
      home: contestTiebreak(matchup.league_id, matchup.week, matchup.home_roster_id, card, contestCfg.slots, contestRedeal(plays?.home)),
      away: contestTiebreak(matchup.league_id, matchup.week, matchup.away_roster_id, card, contestCfg.slots, contestRedeal(plays?.away)),
    } : undefined;
    // JINX (0485): a touchdown's worth under this league's catalog
    const tdValue = { pass: Number(catalog?.passTd ?? 4), rush: Number(catalog?.rushTd ?? 6), rec: Number(catalog?.recTd ?? 6) };
    const r = scoreContest({ home: homeSquad, away: awaySquad }, contestCfg,
      (slug, slot, def) => classicPoints(player(slug), matchup.week, catalog, contestScoreAs(def), slot),
      { pending, live, card, tiebreak, plays, playsOf: (slug) => playEventsFor(matchup.week, slug), settled: matchup.status === 'final', tdValue,
        posOf: (slug) => player(slug).pos, lateOf: (slug) => latePointsFor(player(slug), matchup.week, catalog, undefined, null), done,
        hurt: (slug) => hurtFor(slug, matchup.week) });
    for (const st of r.states) states.push({ game_window: st.window, home_score: st.home, away_score: st.away });
    slotRows = r.slots;
    homeTotal = r.home; awayTotal = r.away;
    dfsTb = r.tiebreak;
  } else if (gameMode.mode === 'classic') {
    // ── CLASSIC league (0157): standard fantasy, one weekly lineup, no buffs,
    //    no bonuses, no coin. Only 'wk' picks count — a drip-shaped auto-lineup
    //    from the fallback paths must not leak into a classic score. A side that
    //    STORED a lineup gets exactly what it stored, empty spots included. A
    //    side with NO 'wk' rows at all is an unmanaged seat (v0.248.0) and the
    //    engine fields its best projected lineup from the roster. ──
    const classify = (picks) => (picks ?? [])
      .filter((p) => p.win === CLASSIC_WIN && p.slug)
      .map((p) => ({ slot: p.slot, player: player(p.slug) }));
    // "Did this side store anything?" — and it has to be asked of the DATABASE,
    // not of `picks`. Every path that reaches here has already dropped rows with
    // a null player_slug (matchupSealedRows filters them, and so does the ctx
    // prefetch), so a manager who deliberately emptied every spot arrives
    // looking exactly like a seat that never had a lineup. Lifting that filter
    // would be the tidier fix and is not safe: the same rows feed the DRIP
    // paths, where "no rows" means AI-rebuild and "rows, none locked" means
    // field nothing — flipping a drip seat between those is not this change's
    // business. So classic asks its own question, and only when a side looks
    // unmanaged, which is at most one extra read per classic matchup.
    const storedBy = new Set();
    let ruledOut;
    let riskOf;
    // A SIDE WITH NO 'wk' ROWS (v0.707.1). Founder, on his test league's week 5: "Test Wedding is calculating my
    // score as 0" — 0.0 against 89.4, every card 0.0. The league drafted fifteen minutes AFTER the week's lock,
    // so the lock-time fill found no roster; the CPU seats were filled on the agent path right after the draft,
    // the human seat was left with no rows at all. That seat then reached here through the drip fallback
    // (aiSide: a drip-shaped auto-lineup), which is non-null, so `picks != null` counted as "stored a lineup"
    // and the classic side scored its stored nothing. Only 'wk' rows are a classic lineup; ask about those.
    const wkRows = (picks) => (picks ?? []).some((p) => p.win === CLASSIC_WIN);
    if (!wkRows(homePicks) || !wkRows(awayPicks)) {
      const uids = [homeMem?.app_user_id, awayMem?.app_user_id].filter(Boolean);
      if (uids.length) {
        const { data: anyRows } = await db().from('sealed_pick')
          .select('app_user_id')
          .eq('matchup_id', matchup.id).eq('game_window', CLASSIC_WIN).in('app_user_id', uids);
        for (const r of anyRows ?? []) storedBy.add(r.app_user_id);
      }
      // An unmanaged seat's computed lineup should bench a player ruled OUT —
      // the one correction no manager exists to make (v0.252.0). injury_status
      // is the worker's own ESPN poll; O/IR only, same bar as the auto-slot.
      ruledOut = await ruledOutSlugs();
      // …and a Q or D is a PLAY RISK (v0.429.1), priced by a golf league's
      // fill and ignored by everyone else — the same answer the lock-time
      // fill gives, so the lineup this seat is given at resolve is the one
      // it would have been given at lock.
      const statuses = await injuryStatusMap();
      riskOf = (slug) => playRisk(statuses.get(slug));
    }
    const hasRows = (picks, rosterId) => wkRows(picks)
      || storedBy.has(byRoster.get(rosterId)?.app_user_id);
    // The roster feeds BOTH auto-fills — best ball's (0159) and the unmanaged
    // seat's — so it is loaded for every classic matchup now, not just
    // best-ball ones. Two extra rows per matchup against seven-eighths of the
    // founder's seats fielding nothing.
    const rosters = new Map();
    const bestball = leagueBestball(gameMode);
    const slotDefs = leagueSlotDefs(gameMode);
    // BULLSEYE (0446): the week's card, read here (an await region) so the
    // install below stays synchronous. The tick prefetches it; a lone
    // resolve reads it; a league with the setting off reads nothing.
    const bullCards = !bullseyeCfgOf(gameMode) ? null
      : (ctx?.cards ?? await bullseyeCardsFor([matchup.league_id], matchup.week));
    {
      const { data: ros } = await db().from('native_roster').select('roster_id,slug,added_at')
        .eq('league_id', matchup.league_id).eq('spot', 'active') // taxi/IR stashes never fill (0164)
        .in('roster_id', [matchup.home_roster_id, matchup.away_roster_id]);
      // The pool row rides along: years_exp for the per-slot tenure filters
      // (0172) and, since v0.432.4, the Sleeper id the projection bake answers
      // by when the pool's slug and the bake's spelling differ — the unmanaged
      // seat's computed lineup must price a player the same way the fill does.
      const poolBySlug = new Map();
      {
        const { data: lp } = await db().from('league_pool').select('slug,pos,exp,sleeper_id')
          .eq('league_id', matchup.league_id).range(0, 1999);
        for (const r of lp ?? []) { poolBySlug.set(r.slug, r); if (r.pos) poolPos.set(r.slug, r.pos); }
      }
      // 0383: a conference / class spot rule needs the college facts, only
      // when this matchup's rosters hold college players at all. v0.580.0: so
      // does a 🎓 school-scoped scoring rule ("G5 ×0.8").
      if ((ros ?? []).some((r) => /^c-\d+$/.test(r.slug))
        && (slotDefs.some((d) => d.flt?.confs?.length || d.flt?.classes?.length) || scoringKnobs.scoped.some((r) => r.conf?.length))) {
        await installCollegeMetaFor((ros ?? []).map((r) => r.slug));
      }
      // A PICKUP COUNTS FROM THE GAME HE WAS OWNED FOR (v0.434.4). A player
      // added after his team's kickoff this week does not enter the fills:
      // with free agency open, an add after the box score is in would let a
      // best-ball spot bank points nobody owned when they were scored. The
      // tick hands the week's kickoffs (opts.teamKicks, team → ms); a player
      // added before his kickoff — Sunday's 2pm waiver win for a 4:05 game —
      // is on the roster like anyone drafted. Without kickoffs (the sim, a
      // week with no slate) nothing is excluded.
      const kicks = opts.teamKicks ?? null;
      for (const row of ros ?? []) {
        if (!rosters.has(row.roster_id)) rosters.set(row.roster_id, []);
        const lp = poolBySlug.get(row.slug);
        const p = { ...player(row.slug), exp: lp?.exp ?? null, sleeperId: lp?.sleeper_id ?? null };
        if (kicks && row.added_at) {
          const kick = kicks[normTeam(p.team ?? '')] ?? kicks[String(p.team ?? '').toUpperCase()];
          const added = Date.parse(row.added_at);
          if (Number.isFinite(kick) && Number.isFinite(added) && added > kick) continue;
        }
        rosters.get(row.roster_id).push(p);
      }
    }
    // AN ILLEGAL ROSTER'S BEST BALL STAYS EMPTY (0360). Judged while the week
    // is being scored — every live tick and the first stamp, when home_final
    // is still null — against the roster as it stands, the same roster the
    // fill reads. A re-stamp or re-score of a week already stamped does not ask:
    // today's roster says nothing about whether a team was legal back then.
    const illegal = matchup.home_final == null && bestball.length ? await illegalRostersOf(matchup.league_id, ctx) : new Set();
    const sideOf = (picks, rosterId) => ({
      rosterId,   // BULLSEYE per-team deal (v0.645.0): which card this side aims at
      picks: classify(picks),
      hasLineup: hasRows(picks, rosterId),
      roster: rosters.get(rosterId) ?? [],
      bestball,
      ruledOut,
      playRisk: riskOf,
      bestballOff: illegal.has(rosterId),
    });
    // Flags (0144) bite classic scoring too (bonus_mult / bonus_pts /
    // no_start-in-best-ball) — install synchronously right before the resolve,
    // the same isolation rule the drip branches follow.
    //
    // The SCOPED rules ride along as of v0.277.0: classicPoints reads
    // scopedAdjustFor now, so this install is no longer optional — without it
    // the module-global would still hold the PREVIOUS matchup's league and
    // this one would be scored under someone else's bonuses.
    setLeagueScoring(scoringKnobs, matchup.league_id);
    setLeagueFlags(matchup.league_id, flagRows);
    // THE COMMISSIONER'S ADJUSTMENTS (0355) — classicPoints adds them, so they
    // are a module global like the flags and installed the same way: every
    // classic matchup, empty included, or one league's correction would score
    // the next league's player.
    setLeagueAdjustments(matchup.league_id, adjustRows);
    // GOLF (v0.303.1) rides the same synchronous install, and is set
    // UNCONDITIONALLY: it is a module global, so skipping the false case would
    // leave the previous matchup's golf league in force over this one.
    setLeagueGolf(gameMode.golf === true, leagueGolfZeroPtsOf(gameMode));
    // BULLSEYE (v0.643.0) rides the same install on the same terms: the
    // league's card (published, else dealt from the seed — the same numbers)
    // and its setting, set unconditionally so no league inherits another's.
    installBullseye(matchup.league_id, matchup.week, gameMode, bullCards, [matchup.home_roster_id, matchup.away_roster_id]);
    // AND THE PROJECTION CATALOG (v0.310.0). An UNMANAGED seat has no stored
    // lineup, so `classicLineup` computes one through `slateAwareProj` — which
    // now ranks by the league's own scoring. Installed with exactly the catalog
    // handed to the resolve below, so the lineup this seat is given and the
    // points it is then scored on come from one rulebook.
    // ONE RULE FOR WHICH `ppr` WINS (v0.473.0). `ppr` has two homes —
    // settings_json.ppr (surfaced as gameMode.ppr) and the scoring catalog,
    // where 0209 gave it a box — and `leagueCatalogOf` is the function that
    // decides between them: the catalog copy exists only if a commissioner set
    // it deliberately, so it goes last and wins. The clients have always asked
    // it. This spread put `ppr` last instead, so the SERVER preferred
    // settings_json and the board preferred the catalog, and any league whose
    // two copies disagree was scored one way and displayed another.
    //
    // Both sides ask the same function now. Where the two copies agree — every
    // league saved since 0209, because both writers write both — nothing moves.
    const catalog = leagueCatalogOf(gameMode);
    setLeagueProjScoring(catalog);
    const r = resolveClassicMatchup(
      sideOf(homePicks, matchup.home_roster_id), sideOf(awayPicks, matchup.away_roster_id),
      matchup.week, catalog, slotDefs);
    for (const s of r.states) states.push({ game_window: s.window, home_score: s.home, away_score: s.away });
    slotRows = r.slots;
    homeTotal = r.home; awayTotal = r.away;
  } else if (homePicks && awayPicks) {
    // ── Both sides have a lineup (human, AI, or auto-backup): real H2H engine ──
    setLeagueScoring(scoringKnobs, matchup.league_id); // sync install — no await between here and the resolve
    setLeagueFlags(matchup.league_id, flagRows); // flags ride the same isolation rule
    const r = resolveLiveMatchup(homePicks.map(toLive), awayPicks.map(toLive), matchup.week,
      { homeBuffs: new Set(homeBuffs), awayBuffs: new Set(awayBuffs),
        homeBuffsAt: home.buffsAt, awayBuffsAt: away.buffsAt,
        homeComboQty: home.comboQty, awayComboQty: away.comboQty },
      { home: toExtras(homeTargeted), away: toExtras(awayTargeted) });
    for (const s of r.states) states.push({ game_window: s.window, home_score: s.home, away_score: s.away });
    slotRows = r.slots ?? [];
    homeTotal = r.home; awayTotal = r.away; coin = r.coin;
  } else {
    // ── 'empty' policy: a missed side scores 0; the other scores its lineup solo
    //    (each slot vs an empty opponent) so the present side isn't corrupted. ──
    const solo = (picks, side) => {
      const byWin = {}; let total = 0;
      for (const p of picks ?? []) {
        const r = resolveWindow({ player: player(p.slug), metricId: p.metric || 'rush' }, { player: EMPTY, metricId: 'none' }, matchup.week, '', {});
        byWin[p.win] = round((byWin[p.win] ?? 0) + r.youFinal); total += r.youFinal;
        slotRows.push({ win: p.win, side, slot: p.slot, slug: p.slug, metric: p.metric || null, score: round(r.youFinal) });
      }
      return { byWin, total: round(total) };
    };
    setLeagueScoring(scoringKnobs, matchup.league_id); // sync install — solo() resolves synchronously below
    setLeagueFlags(matchup.league_id, flagRows);
    const h = solo(homePicks, 'home'), a = solo(awayPicks, 'away');
    const wins = new Set([...Object.keys(h.byWin), ...Object.keys(a.byWin)]);
    for (const w of wins) states.push({ game_window: w, home_score: h.byWin[w] ?? 0, away_score: a.byWin[w] ?? 0 });
    if (!states.length) states.push({ game_window: 'ALL', home_score: 0, away_score: 0 });
    homeTotal = h.total; awayTotal = a.total;
  }

  // Zero-window probe (0199.3, widened same-day): a STARTED window scoring 0–0
  // while it has fielded picks is the failure signature — whether the cause is
  // a clobbered play store (the first 8/15 find) or something pick-shaped. Log
  // each side's first pick for the window with its metric and how many plays
  // the engine's store held at compute time — visible in the deploy tail.
  if (opts.startedWins?.size) {
    for (const s of states) {
      if (s.home_score || s.away_score || !opts.startedWins.has(s.game_window)) continue;
      const wp = (side, picks) => {
        const p = (picks ?? []).find((x) => x.win === s.game_window);
        return p ? `${side}=${p.slug}/${p.metric ?? 'null'}/${playsFor(matchup.week, p.slug)}p` : `${side}=—`;
      };
      const line = `${wp('H', homePicks)} ${wp('A', awayPicks)}`;
      if (!line.includes('/')) continue; // no picks in this window at all — quiet
      console.log(new Date().toISOString(), 'zero-window', matchup.id.slice(0, 8),
        'wk', matchup.week, s.game_window, line);
    }
  }

  // Per-slot detail → matchup_state.slot_scores (the card-table board's banks).
  // LEAK GUARD: enrolled sides only ever resolve with locked (revealed) picks, but
  // the AI / Sleeper-lineup fallback covers the whole week — so keep slot rows to
  // windows that have kicked off (opts.startedWins, from the tick's slate). A null
  // set means the slate has no kickoffs; then everything seals at lock_at anyway
  // (lock.js falls back the same way) and all rows are safe to write.
  // Classic 'wk' rows have no single window: they reveal once ANY window has
  // kicked off — the same moment lock.js seals them (dueWindows adds 'wk').
  const started = (win) => !opts.startedWins
    || (win === CLASSIC_WIN || win === 'ALL' ? opts.startedWins.size > 0 : opts.startedWins.has(win));
  const visSlots = slotRows.filter((s) => started(s.win));
  // NOTHING SCORES BEFORE KICKOFF — the window TOTAL included (v0.388.8).
  // The slot rows above have hidden until kickoff since 0199; the window's
  // home/away totals never did. The engine credits a Ghost (14 flat) and a
  // Bye Steal (a flat projection) the moment they are applied, and it scores
  // a slot's player wherever he is filed — so a window that had not kicked
  // could publish a total with no slot behind it. Founder, Sunday morning of
  // week 1, the SUN 1PM battle bar reading THEY LEAD 25.2–0.0 an hour before
  // kickoff: the opponent's sealed plays, leaked as a number. A window that
  // hasn't started reads 0–0 like the slots it has none of; the finals and
  // coin below are untouched (every window has kicked by the time they write).
  for (const s of states) if (!started(s.game_window)) { s.home_score = 0; s.away_score = 0; }
  // A FINISHED GAME IS NOT HOT (v0.388.13). `hot` is the engine's last-tick
  // streak state, and a final game leaves no later tick to cool it — the app's
  // card wore 🔥 all Monday. The tick passes the teams whose game ESPN marks
  // completed (opts.doneTeams, normalised); their players publish hot:false.
  const gameOver = (slug) => !!opts.doneTeams?.size && opts.doneTeams.has(normTeam(meta(slug)?.team ?? ''));
  const slotsFor = (win) => visSlots
    .filter((s) => s.win === win)
    .sort((x, y) => String(x.slot).localeCompare(String(y.slot)))
    .map(({ side, slot, slug, metric, score, hot, nuked, aim, play, raw }) => ({
      side, slot, slug, metric: metric ?? null, score: round(Number(score) || 0),
      ...(hot && !gameOver(slug) ? { hot: true } : {}), ...(nuked ? { nuked: true } : {}),
      // THE PLAY AND THE RAW SCORE (v0.699.1): the row says which play touched it and what the spot scored before
      // it, so the table can strike the raw score under the powered one. (Written since v0.685.0 by the scorer,
      // dropped here until now — the PLAY bonus rows' icons fell back to ⚡ for the same reason.)
      ...(play ? { play } : {}), ...(raw != null && Number.isFinite(Number(raw)) ? { raw: round(Number(raw)) } : {}),
      // BULLSEYE (v0.643.0): the spot's dart rides beside its real points.
      ...(aim ? { aim } : {}),
    }));

  // THE READ-ONLY EXIT (v0.472.0). Everything above is computation; everything
  // below writes. One return between them, so "dry run" cannot mean "wrote
  // slightly less" — there is no path from here to a write.
  if (opts.dryRun) {
    return {
      home: round(homeTotal), away: round(awayTotal), coin, dry: true,
      states: states.map((s) => ({ ...s })),
      slots: slotRows.map(({ side, slot, slug, metric, score, win, aim }) => ({
        side, slot, slug, metric: metric ?? null, score: round(Number(score) || 0), win, ...(aim ? { aim } : {}),
      })),
    };
  }
  const now = new Date().toISOString();
  await db().from('matchup_state').upsert(
    states.map((s) => ({ matchup_id: matchup.id, ...s, slot_scores: slotsFor(s.game_window), events_json: [], updated_at: now })),
    { onConflict: 'matchup_id,game_window' },
  );
  const patch = {};
  if (coin) { patch.home_coin = coin.home; patch.away_coin = coin.away; }
  if (matchup.status === 'final') { patch.home_final = round(homeTotal); patch.away_final = round(awayTotal); }
  // DFS BULLSEYE'S TIE-BREAKER (v0.660.1). Stored beside the finals; and when
  // two different teams' ring totals tie, the team whose tie-break spot landed
  // closer is put 0.01 ahead — so every standings, playoff and report reader,
  // which all compare finals, settles the tie the same way without learning a
  // new rule. A tie on the tie-break too stays a tie.
  if (dfsTb && matchup.status === 'final') {
    patch.home_tb = dfsTb.home; patch.away_tb = dfsTb.away;
    if (matchup.home_roster_id !== matchup.away_roster_id && patch.home_final === patch.away_final
        && dfsTb.home != null && dfsTb.away != null && dfsTb.home !== dfsTb.away) {
      if (dfsTb.home < dfsTb.away) patch.home_final = Math.round((patch.home_final + 0.01) * 100) / 100;
      else patch.away_final = Math.round((patch.away_final + 0.01) * 100) / 100;
    }
  }
  if (Object.keys(patch).length) await db().from('matchup').update(patch).eq('id', matchup.id);

  // Bank each side's weekly drip-coin into its persistent wallet, once, when the
  // week settles. Idempotent (credit_wallet guards on an idem_key), so the repeated
  // resolves of a final matchup don't double-credit. Roster-keyed → AI teams bank too.
  //
  // PRACTICE weeks bank nothing: the preseason board weeks (101-103) are
  // throwaway, so three weeks of rehearsal can't fund real Week-1 power-ups. The
  // coin the engine computed is still written to the matchup row above — it's the
  // "what you'd have earned" readout — it just never reaches a wallet. Migration
  // 0110 enforces the same rule inside credit_wallet; skipping the call here
  // keeps the tick from making a round trip per side that can only no-op.
  if (matchup.status === 'final' && coin && !override && !isPracticeWeek(matchup.week)) {
    await creditWallet(matchup, matchup.home_roster_id, coin.home);
    await creditWallet(matchup, matchup.away_roster_id, coin.away);
  }
  return { home: round(homeTotal), away: round(awayTotal), coin };
}

/** Stamp the finals on a week's just-finalized matchups — the second half of
 *  closing a week.
 *
 *  THE BUG THIS EXISTS TO CLOSE: finalizeMatchups only flips status live→final;
 *  home_final/away_final and the weekly coin are written by resolveMatchup, and
 *  only when it sees status==='final' (see the two guards above). The tick's
 *  completed-week path returns right after finalizing, before its live resolve
 *  loop, and every later tick returns there too — so without this call a
 *  completed week's finals stay NULL forever, and standings, playoffs, the
 *  guillotine and coin never move. Nothing in the tick invoked the scorer on a
 *  final matchup; that seam had no test, which is how it hid.
 *
 *  Targets every final matchup that still lacks a score (status==='final' AND
 *  home_final IS NULL), NOT just the ids the caller finalized this tick — so a
 *  matchup that erred on its transition tick is retried on the next one instead
 *  of staying NULL forever, and once every final carries its score the query
 *  returns nothing and the pass goes quiet. NO startedWins: the week is over,
 *  so every window publishes and the totals are complete. Idempotent within a
 *  tick — the matchup_state upsert and credit_wallet's idem key make a re-run
 *  rewrite the same values. `opts.playsInjected` lets a caller that already
 *  injected the week's plays (a test, mainly) skip the live_play refetch.
 *
 *  AND AFTER THE RELEASE, NOTHING — which is the point of a final, and also
 *  the failure v0.457.0 left standing. The week-2 stamp that went out
 *  mid-Monday-night was frozen light and can never un-freeze itself; the
 *  guards added there stop it HAPPENING again and repair nothing that already
 *  happened. `opts.restamp` with `opts.leagueId` is the repair — an errand
 *  somebody runs on purpose, with the before/after in front of them
 *  (`opts.report`), because rewriting a stored result is not a thing to do
 *  quietly on a timer.
 *
 *  ONE CAVEAT THE OPERATOR OWNS: a seat that stored NO lineup is fielded by
 *  `classicLineup` off its roster AS IT STANDS NOW, not as it stood that
 *  Sunday. A managed seat's sealed rows are the week's own and nothing moves;
 *  an abandoned seat re-stamped months later can be fielded by a player it did
 *  not own at kickoff. Re-stamp the week that is wrong, and do it soon.
 *
 *  A SECOND CAVEAT OF THE SAME KIND (v0.476.0): `ruledOutSlugs` reads
 *  injury_status AS IT STANDS NOW — the table has no history. A re-stamp
 *  values a player who is OUT or IR today at zero in every AUTO-FILL (the
 *  unmanaged seat's computed lineup, a best-ball spot's ranking), whatever he
 *  did in the week being re-stamped. A manual sealed pick still scores what
 *  he scored. Both caveats say the same thing: the further from the week, the
 *  less the world the resolver sees is the world the week was played in. */
export async function stampFinals(week, playerIndex, opts = {}) {
  // `opts.restamp` re-resolves finals that are ALREADY stamped (v0.457.0).
  // Without it this selects `home_final is null` and so stamps a matchup
  // exactly once, from whatever plays existed at that instant — a number the
  // standings, the report and the seeding then read forever. The tick asks
  // for a re-stamp only between the last whistle and the week's 4 AM release,
  // which bounds the work to a few passes and puts the correction where it
  // belongs: before the league is told.
  let q = db().from('matchup').select('*').eq('week', week).eq('status', 'final');
  if (!opts.restamp) q = q.is('home_final', null);
  // SCOPED TO ONE LEAGUE, when a caller asks (v0.470.0). The tick never does —
  // it closes a week for everybody at once — but the repair errand does: a
  // week frozen early is a fact about one league's stored columns, and
  // rewriting eight other leagues' results to fix it is not a smaller blast
  // radius than the bug.
  if (opts.leagueId) q = q.eq('league_id', opts.leagueId);
  const { data } = await q;
  let rows = data ?? [];
  // `opts.skipLeagues` (v0.475.0): leagues whose weeks must not be re-resolved
  // because a re-resolve would not reproduce them — drip, where the week was
  // scored live against power-ups, armed buffs and window state that no later
  // pass can rebuild. The caller decides which; this just honours it, BEFORE
  // any resolve runs rather than by discarding results afterwards.
  if (opts.skipLeagues?.size) rows = rows.filter((m) => !opts.skipLeagues.has(m.league_id));
  if (!rows.length) return 0;
  if (!opts.playsInjected) await injectWeekPlays(week);
  const ctx = await prefetchTick(rows, week);
  let done = 0; const errs = [];
  // BEFORE AND AFTER, for a caller that has to show its work (v0.470.0).
  // resolveMatchup returns the totals it wrote; paired with what the row
  // carried on the way in, that is the whole audit trail a re-stamp owes
  // anybody whose loss it is about to turn into a win.
  const moved = [];
  for (let i = 0; i < rows.length; i += 20) {
    await Promise.all(rows.slice(i, i + 20).map((m) =>
      resolveMatchup(m, playerIndex, undefined, { playsInjected: true, ctx, ...(opts.dryRun ? { dryRun: true } : {}) })
        .then((r) => {
          done++;
          moved.push({ id: m.id, league_id: m.league_id, week: m.week,
            home_roster_id: m.home_roster_id, away_roster_id: m.away_roster_id,
            was: { home: m.home_final, away: m.away_final },
            now: { home: r?.home ?? null, away: r?.away ?? null } });
        })
        .catch((e) => errs.push(`${m.id}: ${e.message}`))));
  }
  if (opts.report) opts.report(moved);
  // A failure leaves home_final NULL, so the next tick retries it — but surface
  // it loudly rather than letting a week quietly never close.
  if (errs.length) throw new Error(`stampFinals: ${errs.length}/${rows.length} failed — ${errs[0]}`);
  return done;
}

/** Idempotently bank a side's weekly coin into its team wallet (service role). */
async function creditWallet(matchup, rosterId, delta) {
  if (delta == null) return;
  await db().rpc('credit_wallet', {
    p_league_id: matchup.league_id, p_roster_id: rosterId,
    p_matchup_id: matchup.id, p_week: matchup.week, p_delta: delta, p_reason: 'earn',
  });
}

const round = (n) => Math.round(n * 10) / 10;
