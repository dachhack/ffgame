// Manual ops for the pilot. Run from server/:
//   node src/cli.js sync <leagueId>            import league + memberships/enrollment
//   node src/cli.js sync-week <leagueId> <wk>  mirror a week's schedule + lineups
//   node src/cli.js poll-once                  one scoreboard+plays pass (current week)
//   node src/cli.js inj-once                   one injury poll
//   node src/cli.js sport-poll <sport> [YYYY-MM-DD] [--force] [--replay=2025] [--provider=stathead|public]  one day's games + box scores → sport_game/game_stat_line
//   node src/cli.js sport-shadow <sport> <YYYY-MM-DD> [--max=20]  both feeds for one day, compared in the log; writes nothing
//   node src/cli.js sport-market <nhl|mlb|nba|wnba> [season]  ADP + the season calendar → sport_player.adp / sport_calendar
//   node src/cli.js sport-dir <sport> [season]   sweep the sport's directory → sport_player (ranked)
//   node src/cli.js sport-leagues <sport> [YYYY-MM-DD]  one lock + resolve pass over the sport's leagues
//   node src/cli.js simulate <lg> <wk> [..]    replay baked plays through the live feed
//   node src/cli.js simulate --dry [--week=1]  feed round-trip check, no DB
//   node src/cli.js simulate --check [lg]      read-only DB connectivity probe
//   node src/cli.js simulate --reset <lg> <wk> revert a sim'd week (scheduled, cleared)
//   node src/cli.js leagues                    list leagues (id + sleeper id) + matchup weeks
//   node src/cli.js seed-preseason-pool [lg] [wk=101]  deep slate-team pick pool for a preseason week
//   node src/cli.js restamp <wk> [season] [--league=<uuid>]  ⚠ re-resolve a CLOSED week's stored finals
//   node src/cli.js college-sweep [season]      the college sweep now (rosters, stats, KTC, devy prices)
//   node src/cli.js diff-week <wk> [season] [--league=<uuid>] [--seat=<n>]  read-only per-slot scoring
import { config } from './config.js';
import { importLeague, syncWeek, syncAllLeagues, cloneWeek, seedPreseasonPool } from './sync.js';
import { buildPlayerIndex } from './playerIndex.js';
import { pollInjuries } from './poll/injuries.js';
import { pollSportDay, easternDate } from './poll/sportGames.js';
import { syncSportDirectory } from './poll/sportDirectory.js';
import { lockStartedGames, resolveSportLeagues } from './sportLeague.js';
import { currentSeason } from '../../packages/core/src/sports/league.ts';
import { gamesToPoll, espnCurrentWeek, getGames } from './poll/scoreboard.js';
import { REGULAR_SEASON as REGULAR_SEASON_TYPE } from './seasonType.js';
import { pollGame } from './poll/plays.js';
import { getState } from './sleeper.js';
import { simulate } from './simulate.js';
import { seedTestUsers } from './seedTestUsers.js';
import { setRuntimeSlate } from '../../packages/core/src/data/nflSlate.ts';

/** THE WEEK'S SLATE, FROM THE DATABASE (v0.476.0) — what the tick installs
 *  from ESPN before it stamps anything, and what the CLI never installed.
 *
 *  Without a runtime slate every window lookup — windowForTeam, windowKickoffMs,
 *  windowsForWeek — answers from the BAKED 2025 SCHEDULE. Classic never asks
 *  (one weekly lineup, no windows), which is why its re-stamps came out exactly
 *  right. Drip asks for every pick: which window a player's game is in, when
 *  that window locks, whether a buff armed in time, whether a slot is
 *  unopposed. A 2026 week resolved against 2025's windows is a different week,
 *  and that is the shape of the week-1 drip drop — not a scoring bug, a
 *  calendar from the wrong year.
 *
 *  Reads nfl_slate for the season-week and hands setRuntimeSlate the same
 *  shape closeWeek does. Returns the game count so the caller can say what it
 *  installed, and ZERO — loudly — when there is nothing to install. */
async function installWeekSlate(week, season) {
  const { db } = await import('./supabase.js');
  const { data } = await db().from('nfl_slate').select('home,away,win,kickoff')
    .eq('season', String(season)).eq('week', week);
  const games = (data ?? []).map((g) => ({
    away: g.away, home: g.home, aScore: 0, hScore: 0, win: g.win,
    kickoff: g.kickoff ? Date.parse(g.kickoff) : undefined,
  }));
  setRuntimeSlate(week, games);
  return games.length;
}

const [cmd, ...args] = process.argv.slice(2);

async function main() {
  // v0.634.0: a sport served by Stathead needs its adapter module loaded.
  { const { loadAdapters } = await import('./sports/index.js'); await loadAdapters(); }
  switch (cmd) {
    case 'sync': {
      const ids = args.length ? args : config.leagueIds;
      for (const id of ids) {
        const r = await importLeague(id);
        console.log('imported', id, r);
        console.log(`  ➜ invite code: ${r.inviteCode}  (share with the league — players redeem it to enroll)`);
      }
      break;
    }
    case 'sync-week': {
      const [leagueId, week] = args;
      const idx = await buildPlayerIndex();
      console.log('synced week', week, await syncWeek(leagueId, Number(week), config.season, idx));
      break;
    }
    case 'sync-week-all': {
      // Mirror a week's schedule + lineups for EVERY configured league (PILOT_LEAGUE_IDS),
      // or an explicit list after the week. Throttled to stay under Sleeper's rate limit.
      //   node src/cli.js sync-week-all <wk> [leagueId ...]
      const week = Number(args[0] || (await getState()).week);
      const ids = args.slice(1).length ? args.slice(1) : config.leagueIds;
      if (!ids.length) { console.error('no leagues — set PILOT_LEAGUE_IDS or pass ids'); break; }
      const idx = await buildPlayerIndex();
      const r = await syncAllLeagues(week, config.season, idx, ids);
      console.log(`sync-week-all: week ${week} — ${r.ok}/${r.total} leagues synced`);
      break;
    }
    case 'inj-once': {
      const idx = await buildPlayerIndex();
      console.log('injuries', await pollInjuries(idx));
      break;
    }
    case 'sport-dir': {
      const [sport, season] = args;
      if (!sport) throw new Error('usage: sport-dir <nhl|mlb|nba|wnba> [season]');
      console.log(await syncSportDirectory(sport, season || currentSeason(sport)));
      break;
    }
    case 'sport-leagues': {
      const [sport, dateArg] = args;
      if (!sport) throw new Error('usage: sport-leagues <sport> [YYYY-MM-DD]');
      const date = dateArg || easternDate();
      const c = await pollSportDay(sport, date);
      const locked = await lockStartedGames(sport, c.rows);
      console.log({ polled: c.games, locked, ...(await resolveSportLeagues(sport)) });
      break;
    }
    case 'sport-market': {
      // v0.627.0: ADP (FantasyPros) + the season calendar (ESPN) for one sport.
      const [sport, season] = args.filter((a) => !a.startsWith('--'));
      if (!sport) throw new Error('usage: sport-market <nhl|mlb|nba|wnba> [season]');
      const { sweepSportMarket } = await import('./poll/sportMarket.js');
      console.log(JSON.stringify(await sweepSportMarket(sport, season || currentSeason(sport)), null, 1));
      break;
    }
    case 'sport-pool-keys': {
      // THE SHADOW-READ WEEK (v0.633.0). Stathead: "we need … the pool key
      // lists per sport so we can confirm every pool player resolves in the
      // crosswalk." Every key in every daily-sport league's pool, per sport,
      // as JSON — to stdout, or one file per sport under --out=<dir>. With
      // STATHEAD_TOKEN set, --check reads the crosswalk and reports the keys
      // that resolve and the ones that do not.
      const only = args.find((a) => !a.startsWith('--')) || null;
      const outDir = args.find((a) => a.startsWith('--out='))?.slice('--out='.length) || null;
      const check = args.includes('--check');
      const { allRows } = await import('./supabase.js');
      const { db } = await import('./supabase.js');
      const { data: leagues, error } = await db().from('league').select('id, name, sport, season').neq('sport', 'nfl').eq('provider', 'native');
      if (error) throw new Error(error.message);
      const sports = [...new Set((leagues ?? []).map((l) => l.sport))].filter((s) => !only || s === only).sort();
      const out = [];
      for (const sport of sports) {
        const ids = (leagues ?? []).filter((l) => l.sport === sport).map((l) => l.id);
        const keys = new Set();
        for (const id of ids) {
          const rows = await allRows((from, to) => db().from('league_pool').select('slug').eq('league_id', id).order('slug').range(from, to));
          for (const r of rows) if (r.slug.startsWith(`${sport}-`)) keys.add(r.slug);
        }
        const entry = { sport, leagues: ids.length, keys: [...keys].sort(), as_of: new Date().toISOString() };
        if (check) {
          const { statheadCrosswalk, crosswalkCoverage } = await import('./stathead.js');
          const xw = await statheadCrosswalk(sport);
          const cov = crosswalkCoverage(sport, entry.keys, xw.rows ?? xw);
          entry.crosswalk = { found: cov.found.length, missing: cov.missing, as_of: xw.as_of ?? null };
        }
        out.push(entry);
        if (outDir) {
          const { writeFileSync, mkdirSync } = await import('node:fs');
          mkdirSync(outDir, { recursive: true });
          writeFileSync(`${outDir}/pool-keys-${sport}.json`, JSON.stringify(entry, null, 1));
        }
      }
      if (outDir) console.log(out.map((e) => `${e.sport}: ${e.keys.length} keys across ${e.leagues} league${e.leagues === 1 ? '' : 's'}${e.crosswalk ? ` · crosswalk ${e.crosswalk.found}/${e.keys.length}` : ''} → ${outDir}/pool-keys-${e.sport}.json`).join('\n'));
      else console.log(JSON.stringify(out, null, 1));
      break;
    }
    case 'sport-shadow': {
      // v0.634.0: one day, both feeds, compared. `sport-shadow nhl 2026-09-29`.
      const [sport, date] = args.filter((a) => !a.startsWith('--'));
      if (!sport || !date) throw new Error('usage: sport-shadow <sport> <YYYY-MM-DD>');
      const { shadowDay } = await import('./poll/sportShadow.js');
      await shadowDay(sport, date, { maxGames: Number(args.find((a) => a.startsWith('--max='))?.slice(6) || 20) });
      break;
    }
    case 'stathead-report': {
      // v0.633.1: the boot report, on demand.
      const { statheadBootReport } = await import('./stathead.js');
      await statheadBootReport({ sports: args.filter((a) => !a.startsWith('--')).length ? args.filter((a) => !a.startsWith('--')) : null });
      break;
    }
    case 'stathead-probe': {
      // v0.633.0: is the token good, and what does the feed hold? /v1/meta,
      // then one slate and one box score for a sport and a date if given.
      const { statheadMeta, statheadGames, statheadLines, statheadConfigured } = await import('./stathead.js');
      if (!statheadConfigured()) throw new Error('set STATHEAD_URL (optional) and STATHEAD_TOKEN');
      const meta = await statheadMeta();
      console.log(JSON.stringify(meta, null, 1).slice(0, 4000));
      const [sport, date] = args.filter((a) => !a.startsWith('--'));
      if (sport && date) {
        const g = await statheadGames(sport, { date });
        const rows = g.rows ?? g;
        console.log(`${sport} ${date}: ${rows.length} games, as_of ${g.as_of ?? '?'}`);
        for (const x of rows.slice(0, 20)) console.log(`  ${x.game_id} ${x.away}@${x.home} ${x.status} ${x.start_utc ?? ''} ${x.away_score ?? ''}-${x.home_score ?? ''}`);
        if (rows[0]) {
          const l = await statheadLines(sport, rows[0].game_id);
          console.log(`lines for ${rows[0].game_id}: ${(l.rows ?? []).length} players, stored ${l.stored}, revised_at ${l.revised_at ?? '—'}; first: ${JSON.stringify((l.rows ?? [])[0] ?? null).slice(0, 300)}`);
        }
      }
      break;
    }
    case 'sport-poll': {
      const [sport, dateArg] = args.filter((a) => !a.startsWith('--'));
      if (!sport) throw new Error('usage: sport-poll <sport> [YYYY-MM-DD] [--force] [--provider=stathead|public]');
      const date = dateArg || easternDate();
      // --provider= (v0.634.0): this run's feed for the sport, over SPORT_PROVIDER.
      const prov = args.find((a) => a.startsWith('--provider='))?.slice('--provider='.length);
      if (prov) config.sportProvider[sport] = prov;
      // --replay=<season> (v0.626.0): read a past season's day as a replay
      // league would at this real moment — every game of that day is final,
      // so this backfills a replay league's days already behind it.
      const rp = args.find((a) => a.startsWith('--replay='))?.slice('--replay='.length);
      console.log(await pollSportDay(sport, date, { force: args.includes('--force'), replay: rp ? { season: rp, nowMs: Date.now() } : null }));
      break;
    }
    case 'poll-once': {
      const idx = await buildPlayerIndex();
      const s = await getState();
      let espnWeek = Number(s.week) || 1;
      // Preseason (weekOffset set): Sleeper's week is 0 all August — use ESPN's
      // current preseason week, like the worker's tick does.
      if (config.weekOffset) espnWeek = (await espnCurrentWeek(config.season, config.seasonType)) ?? espnWeek;
      // ESPN is queried at the real week; DB writes land at the offset BOARD week
      // (101-103 in preseason), matching the worker — writing at the raw week
      // would drop preseason plays onto the loaded regular-season week.
      const week = espnWeek + config.weekOffset;
      const ids = await gamesToPoll(config.season, espnWeek, config.seasonType);
      let wrote = 0;
      for (const id of ids) wrote += await pollGame(id, week, idx);
      console.log('polled', ids.length, 'games,', wrote, 'rows at board week', week);
      break;
    }
    case 'repoll-week': {
      // ⟳ RE-INGEST A WEEK'S PLAYS (v0.533.0). The poller only reaches games
      // while their week is live, so a feed-parser fix (or an NFL stat
      // correction) never touched a week already played. This re-polls every
      // game of the week — completed or not — through the SAME pollGame the
      // worker runs, which reconciles (adds what is new, removes what the
      // parser no longer emits). Scores are NOT rewritten here: re-stamp the
      // week afterwards if its finals should move.
      //   node src/cli.js repoll-week <week> [season]
      const week = Number(args[0]);
      if (!Number.isFinite(week) || week < 1) { console.error('usage: repoll-week <week> [season]'); process.exitCode = 1; break; }
      const season = args[1] ? Number(args[1]) : config.season;
      const idx = await buildPlayerIndex();
      const games = await getGames(season, week, REGULAR_SEASON_TYPE);
      let wrote = 0, failed = 0;
      for (const g of games) {
        try { wrote += await pollGame(g.eventId, week, idx); }
        catch (e) { failed++; console.error('poll', g.eventId, e.message); }
      }
      console.log(`repolled week ${week} (${season}): ${games.length} games, ${wrote} rows, ${failed} failed`);
      if (failed) process.exitCode = 1;
      break;
    }
    case 'trueup-week': {
      // ✓ A WEEK'S OFFENSE AGAINST THE BOOKS (v0.740.0): every pass, rush and
      // catch the live feed holds, checked against nflverse's play-by-play
      // and corrected in place — the worker's 6-hourly pass, for one week,
      // now, with each change listed. `--dry` lists and writes nothing.
      // Scores are NOT rewritten here: re-stamp the week if its finals
      // should move.
      //   node src/cli.js trueup-week <week> [season] [--dry]
      const week = Number(args[0]);
      if (!Number.isFinite(week) || week < 1) { console.error('usage: trueup-week <week> [season] [--dry]'); process.exitCode = 1; break; }
      const season = args[1] && !args[1].startsWith('--') ? Number(args[1]) : Number(config.season);
      const { trueupOffenseWeek } = await import('./poll/trueup.js');
      const idx = await buildPlayerIndex();
      const dry = args.includes('--dry');
      const r = await trueupOffenseWeek(season, week, idx, { dry });
      console.log(`true-up week ${week} (${season})${dry ? ' — DRY, nothing written' : ''}: ${r.games} games, ${r.inserted} written, ${r.updated} corrected, ${r.removed} removed, ${r.unresolved} unresolved`);
      break;
    }
    case 'leagues': {
      // Read-only: list leagues (internal id + sleeper id) with a per-week matchup
      // status summary — so you can pick a (league-id, week) to simulate/rehearse.
      const { db } = await import('./supabase.js');
      const [{ data: leagues }, { data: ms }] = await Promise.all([
        db().from('league').select('id,name,sleeper_league_id,season'),
        db().from('matchup').select('league_id,week,status'),
      ]);
      const wk = new Map(); // leagueId -> Map(week -> {status: count})
      for (const m of ms ?? []) {
        if (!wk.has(m.league_id)) wk.set(m.league_id, new Map());
        const wm = wk.get(m.league_id);
        if (!wm.has(m.week)) wm.set(m.week, {});
        const c = wm.get(m.week); c[m.status] = (c[m.status] ?? 0) + 1;
      }
      if (!leagues?.length) { console.log('no leagues — import one first (cli sync <sleeperLeagueId>)'); break; }
      for (const l of leagues.sort((a, b) => (a.name > b.name ? 1 : -1))) {
        console.log(`\n${l.id}  ${l.name}  (sleeper ${l.sleeper_league_id} · ${l.season})`);
        const wm = wk.get(l.id);
        if (!wm?.size) { console.log('    (no matchups)'); continue; }
        for (const week of [...wm.keys()].sort((a, b) => a - b)) {
          const c = wm.get(week);
          console.log(`    week ${week}: ${Object.entries(c).map(([s, n]) => `${n} ${s}`).join(', ')}`);
        }
      }
      console.log('\nrehearse:  npx tsx src/cli.js simulate <league-id> <week> --speed=1200 --tick=1500 --jitter=10 --corrections=20');
      break;
    }
    case 'simulate': {
      await simulate(args);
      break;
    }
    case 'clone-week': {
      // Schedule a league's matchups + lineups at another week (e.g. a real
      // preseason week the worker will poll). Idempotent.
      //   node src/cli.js clone-week <sleeperLeagueId> <fromWeek> <toWeek>
      const [leagueId, fromW, toW] = args;
      if (!leagueId || !fromW || !toW) { console.error('usage: clone-week <sleeperLeagueId> <fromWeek> <toWeek>'); break; }
      const r = await cloneWeek(leagueId, Number(fromW), Number(toW));
      console.log(`clone-week: ${leagueId} wk${fromW} → wk${toW} — ${r.matchups} matchups, ${r.lineups} lineups`);
      break;
    }
    case 'seed-preseason-pool': {
      // Replace every seat's lineup at a preseason board week with the DEEP
      // slate-team pool: every active skill player on the week's teams (depth-
      // chart ordered) + team K/DST. Preseason is played by the 3rd/4th string,
      // so the Week-1 clones would field starters who sit — this makes the
      // backups pickable. Run AFTER the 🏈 preseason toggle. Idempotent.
      // With no league id, targets the one league whose 🏈 preseason toggle is on.
      //   node src/cli.js seed-preseason-pool [sleeperLeagueId] [boardWeek=101]
      const [leagueId, wk] = args;
      const r = await seedPreseasonPool(leagueId || null, Number(wk || 101));
      console.log('seed-preseason-pool:', JSON.stringify(r, null, 1));
      break;
    }
    case 'pods': {
      const { buildPlayerIndex } = await import('./playerIndex.js');
      const { ensurePods } = await import('./pods.js');
      const idx = await buildPlayerIndex();
      const week = Number(args[0]);
      const season = args[1] ?? config.season;
      console.log(JSON.stringify(await ensurePods(week, season, idx)));
      break;
    }
    case 'audit': {
      // THE WEEKLY MATCHUP AUDIT (0302, v0.430.0): who actually played the
      // week — per league and seat, slots a person set vs the computer vs an
      // AI seat, empties, OUT/bye starters, and whose moves the transactions
      // were. Same RPC the admin console's SYSTEM panel calls; printed as text.
      //   node src/cli.js audit [week] [season] [--json]
      const { db } = await import('./supabase.js');
      const { auditText } = await import('../../packages/core/src/data/weekAudit.ts');
      const pos = args.filter((a) => !a.startsWith('--'));
      const { data, error } = await db().rpc('admin_week_audit', {
        p_week: pos[0] ? Number(pos[0]) : null, p_season: pos[1] ?? config.season, p_from: null, p_to: null,
      });
      if (error) throw new Error(error.message);
      console.log(args.includes('--json') ? JSON.stringify(data, null, 1) : auditText(data));
      break;
    }
    case 'restamp': {
      // ⚠ RE-STAMP A CLOSED WEEK'S FINALS (v0.470.0).
      //   node src/cli.js restamp <week> [season] [--league=<uuid>] [--no-report]
      //
      // Founder, over the week-2 report, the league page and the live board:
      // "A lot of discrepancy across the weekly report and the matchup results
      // and summary views." All three disagreements are ONE number. The report
      // and the standings read matchup.home_final/away_final; the board reads
      // the live engine. v0.457.0 found those columns frozen mid-Monday-night
      // and fixed the freeze going forward — it did not thaw the week that was
      // already frozen, and a stamped final can never revisit itself.
      //
      // This is the thaw: re-resolve the week against the plays that exist NOW
      // and write what comes out. It prints every matchup it moved, before and
      // after, because it is rewriting results people have already read — and
      // then rebuilds each affected league's weekly report from the corrected
      // finals and replaces the chat line, since a right scoreboard under a
      // wrong write-up is still a league arguing about the score.
      const { stampFinals } = await import('./resolve.js');
      const { buildLeagueReport, postReport } = await import('./report.js');
      const { db } = await import('./supabase.js');
      const week = Number(args.find((a) => !a.startsWith('--')));
      if (!Number.isFinite(week)) { console.error('usage: restamp <week> [season] [--league=<uuid>] [--no-report]'); break; }
      const season = args.filter((a) => !a.startsWith('--'))[1] ?? config.season;
      let leagueId = (args.find((a) => a.startsWith('--league=')) ?? '').slice(9) || null;
      // THE PREFIX THE LOGS PRINT (v0.707.1): the query errands show a league as its first eight characters
      // (no ids in a public log), and that is what a follow-up errand has to name. One match, or nothing.
      if (leagueId && leagueId.length < 36) {
        const { data: lgs } = await db().from('league').select('id').eq('season', season);
        const hits = (lgs ?? []).filter((l) => String(l.id).startsWith(leagueId));
        if (hits.length !== 1) { console.error(`restamp: --league=${leagueId} matches ${hits.length} leagues of ${season}; refusing`); break; }
        leagueId = hits[0].id;
      }
      // ── CLASSIC ONLY, UNLESS SOMEBODY INSISTS (v0.475.0) ──────────────────
      // A DRIP week is not reproducible after the fact. It was resolved live
      // against power-ups that were bought and spent at the time, buffs armed
      // in-slot, per-window state and premium gating — none of which survives
      // in a form a later re-resolve can rebuild. So re-running one does not
      // recompute the week; it invents a different one. The week-1 run of
      // 2026-09-22 proved it on live data: two drip leagues moved by -69.1 and
      // +105.4 points on a fix that had nothing to do with them.
      //
      // Classic weeks ARE reproducible — sealed picks, a play store and a
      // scoring catalog — which is the entire reason the errand exists. So the
      // errand does classic, and says plainly what it skipped.
      const { db: dbOf } = await import('./supabase.js');
      const skip = new Set();
      // --contest-only (v0.701.2, founder: "Let's rescore all weekly comp leagues"): the weekly contest leagues
      // alone (high, golf, bullseye) — a classic league's week is left as it stands.
      const contestOnly = args.includes('--contest-only');
      if (!args.includes('--include-drip') || contestOnly) {
        const { data: lgs } = await dbOf().from('league').select('id, settings_json');
        for (const l of lgs ?? []) {
          const s = l.settings_json ?? {};
          if (!args.includes('--include-drip') && (s.game_mode ?? 'drip') !== 'classic') skip.add(l.id);
          if (contestOnly && !['high', 'golf', 'bullseye'].includes(s.contest)) skip.add(l.id);
        }
      }
      const slateN = await installWeekSlate(week, season);
      console.log(slateN
        ? `restamp: week ${week} slate installed — ${slateN} games (windows resolve against ${season}, not the baked 2025 schedule)`
        : `restamp: ⚠ NO nfl_slate rows for week ${week} (${season}) — windows would resolve against the baked 2025 schedule; refusing`);
      if (!slateN) break;
      const idx = await buildPlayerIndex();
      let moved = [];
      // --dry (v0.740.3): re-resolve and LIST what would move, write nothing — the look before a
      // re-stamp that follows a feed correction, when results people have read are about to change.
      const dryRun = args.includes('--dry');
      const n = await stampFinals(week, idx, { restamp: true, leagueId, skipLeagues: skip, report: (m) => { moved = m; }, ...(dryRun ? { dryRun: true } : {}) });
      // Seats, not team names: this runs in a PUBLIC workflow log.
      const shift = (a, b) => (a == null || b == null ? '  (was unstamped)' : `  ${(b - a) >= 0 ? '+' : ''}${(b - a).toFixed(2)}`);
      console.log(`restamp: week ${week} (${season})${leagueId ? ` · league ${leagueId.slice(0, 8)}` : ' · every league'} — re-resolved ${n} matchup(s)`);
      if (skip.size) console.log(contestOnly
        ? `restamp: contest leagues only — skipped ${skip.size} other league(s)`
        : `restamp: skipped ${skip.size} non-classic league(s) — a drip week cannot be re-resolved faithfully (--include-drip to override)`);
      let changed = 0, flips = 0;
      const side = (h, a) => (h == null || a == null ? null : Math.abs(h - a) < 0.005 ? 'tie' : h > a ? 'home' : 'away');
      for (const m of moved.sort((x, y) => String(x.league_id).localeCompare(String(y.league_id)) || x.home_roster_id - y.home_roster_id)) {
        const same = m.was.home != null && m.was.away != null
          && Math.abs(m.was.home - m.now.home) < 0.005 && Math.abs(m.was.away - m.now.away) < 0.005;
        if (same) continue;
        changed++;
        const flip = side(m.was.home, m.was.away) != null && side(m.was.home, m.was.away) !== side(m.now.home, m.now.away);
        if (flip) flips++;
        console.log(`  ${m.league_id.slice(0, 8)} wk${m.week} seat ${m.home_roster_id} vs seat ${m.away_roster_id}${flip ? '   ◀ THE HIGHER SCORE CHANGES SIDES' : ''}`);
        console.log(`      home ${String(m.was.home ?? '—').padStart(7)} → ${String(m.now.home).padStart(7)}${shift(m.was.home, m.now.home)}`);
        console.log(`      away ${String(m.was.away ?? '—').padStart(7)} → ${String(m.now.away).padStart(7)}${shift(m.was.away, m.now.away)}`);
      }
      console.log(`restamp${dryRun ? ' (DRY — nothing written)' : ''}: ${changed} matchup(s) ${dryRun ? 'would move' : 'moved'}, ${n - changed} unchanged, ${flips} where the higher score changes sides`);
      if (dryRun) break;
      if (args.includes('--no-report')) { console.log('restamp: reports left alone (--no-report)'); break; }
      // Only leagues whose numbers actually MOVED get their write-up replaced:
      // deleting and re-posting an identical report would ping a league's chat
      // to tell it nothing.
      const lids = [...new Set(moved.filter((m) => !(m.was.home != null && m.was.away != null
        && Math.abs(m.was.home - m.now.home) < 0.005 && Math.abs(m.was.away - m.now.away) < 0.005))
        .map((m) => m.league_id))];
      if (!lids.length) { console.log('restamp: nothing moved — no report to rebuild'); break; }
      for (const lid of lids) {
        try {
          const [{ data: ls }, { data: rows }] = await Promise.all([
            db().from('league').select('id, name, season, settings_json').eq('id', lid),
            db().from('matchup').select('id, league_id, week, home_roster_id, away_roster_id, home_final, away_final, status')
              .eq('league_id', lid).eq('week', week),
          ]);
          if (!ls?.[0] || !rows?.length) { console.log(`  ${lid.slice(0, 8)}: no league/matchups — skipped`); continue; }
          const report = await buildLeagueReport(ls[0], week, rows);
          await postReport(ls[0], week, report, { force: true });
          console.log(`  ${lid.slice(0, 8)}: report rebuilt — ${report.headline}`);
        } catch (e) { console.log(`  ${lid.slice(0, 8)}: report FAILED — ${e.message}`); }
      }
      break;
    }
    case 'diff-week': {
      // 🔎 WHERE THE BOARD AND THE SERVER DISAGREE (v0.472.0). READ-ONLY.
      //   node src/cli.js diff-week <week> [season] [--league=<uuid>] [--seat=<n>]
      //
      // Founder, over the week-2 report and the live board: the two do not
      // agree, and the re-stamp proved the stored finals are exactly what the
      // resolver produces — which settles that the server agrees with ITSELF
      // and settles nothing about which of the two is right about the
      // football. Re-running a scorer reproduces its own bugs faithfully.
      //
      // So this prints the server's answer the way the board prints its own:
      // one line per starter, the slot it filled, and what the engine paid it.
      // Hold it beside the phone and the disagreement stops being a mystery —
      // either a player is missing from one side, or one of them is worth a
      // different number, and both are things you can see rather than argue
      // about.
      //
      // IT WRITES NOTHING (resolveMatchup's dryRun returns before every write),
      // so it is safe on live data mid-season, which is the only time anybody
      // wants it.
      const { resolveMatchup, injectWeekPlays, prefetchTick } = await import('./resolve.js');
      const { db } = await import('./supabase.js');
      const pos = args.filter((a) => !a.startsWith('--'));
      const week = Number(pos[0]);
      if (!Number.isFinite(week)) { console.error('usage: diff-week <week> [season] [--league=<uuid>] [--seat=<n>] [--legacy-teamunits] [--flips]'); break; }
      const season = pos[1] ?? config.season;
      const leagueId = (args.find((a) => a.startsWith('--league=')) ?? '').slice(9) || null;
      const seat = Number((args.find((a) => a.startsWith('--seat=')) ?? '').slice(7)) || null;
      // --legacy-teamunits: score K/DST (and any slug the index does not know)
      // the way the server did BEFORE v0.474.0 — as a WR. Diagnostic only: it
      // asks "is this stored final exactly what the old rule produced?"
      const legacyTeamUnits = args.includes('--legacy-teamunits');
      if (legacyTeamUnits) console.log('diff-week: LEGACY TEAM-UNIT RULE — K/DST resolve as WR, the pre-v0.474.0 behaviour');
      let q = db().from('matchup').select('*').eq('week', week);
      if (leagueId) q = q.eq('league_id', leagueId);
      const { data: all } = await q;
      let rows = all ?? [];
      // A season filter needs the league, since `matchup` carries no season.
      const { data: lgs } = await db().from('league').select('id, season')
        .in('id', [...new Set(rows.map((m) => m.league_id))]);
      const seasonOf = new Map((lgs ?? []).map((l) => [l.id, String(l.season)]));
      rows = rows.filter((m) => seasonOf.get(m.league_id) === String(season));
      if (seat) rows = rows.filter((m) => m.home_roster_id === seat || m.away_roster_id === seat);
      if (!rows.length) { console.log(`diff-week: no matchups at week ${week} (${season})${leagueId ? ' in that league' : ''}${seat ? ` for seat ${seat}` : ''}`); break; }
      const slateN = await installWeekSlate(week, season);
      console.log(slateN
        ? `diff-week: week ${week} slate installed — ${slateN} games`
        : `diff-week: ⚠ NO nfl_slate rows for week ${week} (${season}) — window lookups fall back to the baked 2025 schedule, so a DRIP diff below is not meaningful`);
      // Which leagues are drip, so the slot-sum line can say what a gap IS
      // rather than flag it. Every league in `rows` is read once.
      const { data: modes } = await db().from('league').select('id, settings_json')
        .in('id', [...new Set(rows.map((m) => m.league_id))]);
      const isDrip = new Map((modes ?? []).map((l) => [l.id, (l.settings_json?.game_mode ?? 'drip') !== 'classic']));
      const idx = await buildPlayerIndex();
      await injectWeekPlays(week);
      const ctx = await prefetchTick(rows, week);
      console.log(`diff-week: week ${week} (${season}) — ${rows.length} matchup(s), READ-ONLY\n`);
      // --flips (v0.481.0): WHICH DRIP RESULTS WOULD CHANGE HANDS if the
      // K/DST correction were applied. Founder: "list which matchups would
      // flip". Each drip matchup resolves twice, dry — once under the old
      // WR rule the week was actually scored with, once under the fixed one —
      // and the correction is the DIFFERENCE, laid on top of the stored final:
      //   corrected = stored + (fixed − old)
      // Not the fixed re-resolve itself: a side with no sealed rows is fielded
      // from its roster as it stands NOW, so its re-resolve is a different
      // team from the one that played (Gridiron 9v10). Where old == stored the
      // two agree to the point and the line says `exact`; where they do not,
      // the delta is still the K/DST effect but measured on today's auto-fill,
      // and the line says `estimate`. Classic is skipped: its weeks were
      // re-stamped with the fix already.
      if (args.includes('--flips')) {
        const f2 = (n) => Number(n).toFixed(2);
        const who = (h, a) => (Math.abs(h - a) < 0.005 ? 'tie' : h > a ? 'home' : 'away');
        let n = 0, flips = 0, moved = 0;
        for (const m of rows.sort((a, b) => String(a.league_id).localeCompare(String(b.league_id)) || a.home_roster_id - b.home_roster_id)) {
          if (!isDrip.get(m.league_id)) continue;
          const tag = `${m.league_id.slice(0, 8)} wk${m.week} ${m.home_roster_id}v${m.away_roster_id}`;
          if (m.status === 'scheduled' || m.home_final == null || m.away_final == null) {
            console.log(`${tag}  not final — skipped (status ${m.status}, finals ${m.home_final == null ? 'unset' : m.home_final}–${m.away_final == null ? 'unset' : m.away_final})`);
            continue;
          }
          // A 0–0 final is a week the league did not play (Kickoff, drafted
          // after week 1) — there is no score for a correction to adjust.
          if (Number(m.home_final) === 0 && Number(m.away_final) === 0) { console.log(`${tag}  0–0, not played — skipped`); continue; }
          let old, fixed;
          try {
            old = await resolveMatchup(m, idx, undefined, { playsInjected: true, ctx, dryRun: true, legacyTeamUnits: true });
            fixed = await resolveMatchup(m, idx, undefined, { playsInjected: true, ctx, dryRun: true });
          } catch (e) { console.log(`${tag}  FAILED — ${e.message}`); continue; }
          n++;
          const sh = Number(m.home_final), sa = Number(m.away_final);
          const exact = Math.abs(old.home - sh) < 0.15 && Math.abs(old.away - sa) < 0.15;
          const ch = Math.round((sh + fixed.home - old.home) * 100) / 100;
          const ca = Math.round((sa + fixed.away - old.away) * 100) / 100;
          const was = who(sh, sa), now = who(ch, ca);
          const changed = Math.abs(ch - sh) > 0.005 || Math.abs(ca - sa) > 0.005;
          if (changed) moved++;
          if (was !== now) flips++;
          console.log(`${tag}  stored ${f2(sh)}–${f2(sa)} (${was})  →  corrected ${f2(ch)}–${f2(ca)} (${now})`
            + `  ${exact ? 'exact' : 'estimate'}`
            + (was !== now ? '   ⇄ FLIPS' : changed ? '' : '   (no change)'));
        }
        console.log(`\ndiff-week --flips: ${n} drip matchup(s) at week ${week} — ${moved} would move, ${flips} would change winner. Nothing was written.`);
        break;
      }
      for (const m of rows.sort((a, b) => String(a.league_id).localeCompare(String(b.league_id)) || a.home_roster_id - b.home_roster_id)) {
        // A SCHEDULED matchup has no sealed rows to score (resolve.js gathers
        // them only once the status has moved on), so a re-resolve falls to
        // the auto-lineup and prints a number that means nothing. Say so
        // instead of printing it — the week-2 run did, and it was read as a
        // finding.
        if (m.status === 'scheduled') {
          console.log(`── ${m.league_id.slice(0, 8)} · week ${m.week} · seat ${m.home_roster_id} vs seat ${m.away_roster_id} (scheduled) — not played yet, nothing to compare\n`);
          continue;
        }
        let r;
        try { r = await resolveMatchup(m, idx, undefined, { playsInjected: true, ctx, dryRun: true, legacyTeamUnits }); }
        catch (e) { console.log(`  ${m.league_id.slice(0, 8)} seat ${m.home_roster_id} vs ${m.away_roster_id}: FAILED — ${e.message}\n`); continue; }
        // Seats and player slugs only — this runs in a PUBLIC workflow log, so
        // no team names and nothing that identifies an account.
        const f = (n) => (n == null ? '   —  ' : Number(n).toFixed(2).padStart(7));
        console.log(`── ${m.league_id.slice(0, 8)} · week ${m.week} · seat ${m.home_roster_id} vs seat ${m.away_roster_id} (${m.status})`);
        // WHERE A MISSING SLOT WENT (v0.480.0). Every sealed row on the
        // matchup, by author: how many, how many locked, how many with no
        // player, and whether the author is one of the two seats at all. Set
        // beside the slot rows below it splits "the pick is gone from the
        // database" from "the pick is there and the resolve dropped it" — two
        // different bugs with the same symptom. Authors are 6-char hashes:
        // this prints in a PUBLIC log.
        {
          const { createHash } = await import('node:crypto');
          const h = (u) => (u ? createHash('sha256').update(String(u)).digest('hex').slice(0, 6) : '——————');
          const [{ data: sp }, { data: mem }, { data: ap }] = await Promise.all([
            db().from('sealed_pick').select('app_user_id, locked, player_slug').eq('matchup_id', m.id),
            db().from('league_membership').select('sleeper_roster_id, app_user_id').eq('league_id', m.league_id)
              .in('sleeper_roster_id', [m.home_roster_id, m.away_roster_id]),
            db().from('applied_state').select('app_user_id, payload_json').eq('matchup_id', m.id),
          ]);
          const seatOf = new Map((mem ?? []).map((x) => [x.app_user_id, x.sleeper_roster_id === m.home_roster_id ? 'home' : 'away']));
          const by = new Map();
          for (const r of sp ?? []) {
            const k = r.app_user_id ?? null;
            const c = by.get(k) ?? { n: 0, locked: 0, noSlug: 0 };
            c.n++; if (r.locked) c.locked++; if (!r.player_slug) c.noSlug++;
            by.set(k, c);
          }
          const parts = [...by].map(([u, c]) => `${seatOf.get(u) ?? 'ORPHAN'} ${h(u)}: ${c.n} rows, ${c.locked} locked${c.noSlug ? `, ${c.noSlug} no-player` : ''}`);
          console.log(`   sealed   ${parts.length ? parts.join(' · ') : 'NO ROWS'}`);
          // What the side had armed — keys and counts only, never values.
          const lo = (ap ?? []).map((r) => {
            const pl = r.payload_json ?? {};
            const bits = [];
            if (Array.isArray(pl.buffs) && pl.buffs.length) bits.push(`${pl.buffs.length} buff(s)`);
            if (pl.targeted && typeof pl.targeted === 'object') {
              const ks = Object.keys(pl.targeted).filter((k) => pl.targeted[k] != null && (typeof pl.targeted[k] !== 'object' || Object.keys(pl.targeted[k]).length));
              if (ks.length) bits.push(`targeted: ${ks.join(',')}`);
            }
            if (Array.isArray(pl.unlocks) && pl.unlocks.length) bits.push(`${pl.unlocks.length} unlock(s)`);
            return `${seatOf.get(r.app_user_id) ?? 'ORPHAN'} ${h(r.app_user_id)}: ${bits.join(' · ') || 'nothing armed'}`;
          });
          if (lo.length) console.log(`   loadout  ${lo.join('  |  ')}`);
        }
        console.log(`   stored final   home ${f(m.home_final)}   away ${f(m.away_final)}`);
        console.log(`   resolves to    home ${f(r.home)}   away ${f(r.away)}`
          + (Math.abs((m.home_final ?? r.home) - r.home) > 0.005 || Math.abs((m.away_final ?? r.away) - r.away) > 0.005 ? '   ⚠ DIFFERS' : ''));
        for (const side of ['home', 'away']) {
          const mine = (r.slots ?? []).filter((x) => x.side === side)
            .sort((a, b) => String(a.slot).localeCompare(String(b.slot)));
          const sum = mine.reduce((n, x) => n + (Number(x.score) || 0), 0);
          console.log(`   ${side.toUpperCase()} — ${mine.length} slot(s), summing ${sum.toFixed(2)}`);
          for (const x of mine) {
            console.log(`      ${String(x.slot).padEnd(8)} ${String(x.slug ?? '—').padEnd(26)}`
              + `${x.metric ? String(x.metric).padEnd(8) : '        '}${f(x.score)}`);
          }
          // THE LINE THAT ANSWERS THE QUESTION. A side whose slots do not add
          // up to its own total is being paid for something that is not a
          // slot, and that gap is the whole investigation.
          const total = side === 'home' ? r.home : r.away;
          const gap = Math.round((total - sum) * 100) / 100;
          if (Math.abs(gap) > 0.005) {
            // In DRIP a side's total is its slots PLUS a flat bonus per contested
            // window it won (liveResolve's battleVerdict, WINDOW_WIN_BONUS = 5),
            // baked into the window state and never into a slot row. A gap that
            // is a whole multiple of 5 is that, and is the design working. Any
            // other gap — or any gap at all in classic — is still worth a ⚠.
            const bonusish = isDrip.get(m.league_id) && gap > 0 && Math.abs(gap / 5 - Math.round(gap / 5)) < 1e-9;
            console.log(bonusish
              ? `      + ${gap.toFixed(2)} window-battle bonus (${Math.round(gap / 5)} contested window${Math.round(gap / 5) === 1 ? '' : 's'} won) — slots ${sum.toFixed(2)}, side ${total.toFixed(2)}`
              : `      ⚠ slots sum ${sum.toFixed(2)} but the side totals ${total.toFixed(2)}`);
          }
        }
        console.log('');
      }
      console.log('diff-week: nothing was written.');
      break;
    }
    case 'restore-week': {
      // ↩ PUT BACK WHAT A RE-STAMP SHOULD NOT HAVE TOUCHED (v0.475.0). Writes
      // stored finals from a recorded file — it does not resolve anything.
      //   node src/cli.js restore-week <file.json> [--dry]
      //
      // The week-1 run of 2026-09-22 re-stamped two DRIP leagues along with
      // the classic ones it was aimed at, and a drip week does not re-resolve
      // faithfully: it was scored live against power-ups, armed buffs, window
      // state and premium gating that no later pass can rebuild. Those leagues
      // moved by -69.1 and +105.4 points on a fix that had nothing to do with
      // them.
      //
      // The numbers survived because the re-stamp prints before AND after for
      // every matchup it moves. That audit trail is what makes this possible,
      // and is the argument for printing it even when nobody is reading.
      //
      // Matchups are addressed by (league, week, home seat, away seat) rather
      // than by id, so the file is readable and checkable by a person — and a
      // row that does not match exactly one matchup is REFUSED rather than
      // guessed at.
      const { readFileSync } = await import('node:fs');
      const { db } = await import('./supabase.js');
      const file = args.find((a) => !a.startsWith('--'));
      if (!file) { console.error('usage: restore-week <file.json> [--dry]'); break; }
      const dry = args.includes('--dry');
      const doc = JSON.parse(readFileSync(file, 'utf8'));
      const week = Number(doc.week);
      console.log(`restore-week: ${file} — week ${week} (${doc.season ?? '?'})${dry ? '  [DRY RUN, writes nothing]' : ''}`);
      if (doc.note) console.log(`  note: ${doc.note}\n`);
      let done = 0, refused = 0;
      for (const lg of doc.leagues ?? []) {
        // The file carries an id PREFIX, not a full uuid: it is meant to be
        // read by a person, and the prefix is what the audit log printed.
        const { data: cand } = await db().from('league').select('id, name');
        const hit = (cand ?? []).filter((l) => l.id.startsWith(lg.league_id_prefix));
        if (hit.length !== 1) {
          console.log(`  ${lg.league_id_prefix} (${lg.name ?? '?'}): ${hit.length} leagues match that prefix — REFUSED`);
          refused += (lg.matchups ?? []).length; continue;
        }
        const lid = hit[0].id;
        const refusedAtStart = refused;
        console.log(`  ${lg.league_id_prefix} · ${lg.matchups.length} matchup(s)`);
        // `clear_report` (v0.476.0): a week put back to 0-0 because it was
        // never played has no business keeping the write-up a mistaken
        // re-stamp posted for it. Removes the stored report and its chat line
        // for THIS league-week only, before the finals are written, so a
        // failure here leaves the numbers untouched rather than half-done.
        if (lg.clear_report === true && !dry) {
          const { error: e1 } = await db().from('league_message').delete()
            .eq('league_id', lid).eq('kind', 'report').eq('report_week', week);
          const { error: e2 } = await db().from('league_report').delete()
            .eq('league_id', lid).eq('week', week);
          if (e1 || e2) { console.log(`      clear_report FAILED — ${(e1 ?? e2).message}; league skipped`); refused += lg.matchups.length; continue; }
          console.log(`      week ${week} report and chat line removed`);
        } else if (lg.clear_report === true) {
          console.log(`      would remove the week ${week} report and chat line`);
        }
        for (const m of lg.matchups ?? []) {
          const { data: rows } = await db().from('matchup')
            .select('id, home_final, away_final')
            .eq('league_id', lid).eq('week', week)
            .eq('home_roster_id', m.home_roster_id).eq('away_roster_id', m.away_roster_id);
          if ((rows ?? []).length !== 1) {
            console.log(`      seat ${m.home_roster_id} vs ${m.away_roster_id}: ${(rows ?? []).length} matches — REFUSED`);
            refused++; continue;
          }
          const cur = rows[0];
          const f = (n) => (n == null ? '   —  ' : Number(n).toFixed(2).padStart(7));
          console.log(`      seat ${m.home_roster_id} vs ${m.away_roster_id}   home ${f(cur.home_final)} → ${f(m.home)}   away ${f(cur.away_final)} → ${f(m.away)}`);
          if (dry) { done++; continue; }
          const { error } = await db().from('matchup')
            .update({ home_final: m.home, away_final: m.away }).eq('id', cur.id);
          if (error) { console.log(`        FAILED — ${error.message}`); refused++; continue; }
          // `reset_state` (v0.478.0): replace the matchup's per-window rows
          // with ONE totals-only row. For when the breakdown behind a final
          // was overwritten by a pass that should not have run and the real
          // one survives nowhere: the totals are known, the breakdown is not,
          // and a record that says only what is known beats one that sums to
          // a different number. 'ALL' is the resolver's own no-windows
          // sentinel, so every reader already understands the shape.
          if (lg.reset_state === true) {
            const { error: dErr } = await db().from('matchup_state').delete().eq('matchup_id', cur.id);
            const { error: iErr } = dErr ? { error: dErr } : await db().from('matchup_state').insert({
              matchup_id: cur.id, game_window: 'ALL', home_score: m.home, away_score: m.away,
              slot_scores: [], events_json: [], updated_at: new Date().toISOString(),
            });
            if (iErr) { console.log(`        final written, but state reset FAILED — ${iErr.message}`); refused++; continue; }
            console.log('        window rows replaced with one totals-only row');
          }
          done++;
        }
        // `rebuild_report` (v0.478.0): rebuild and force-post this league-week's
        // report from the finals as they now stand — what ↻ REPOST does, run
        // after the numbers are right rather than before. Skipped when any row
        // for the league was refused: a report over half-restored numbers is
        // the thing this errand exists to undo.
        if (lg.rebuild_report === true && !dry && refused > refusedAtStart) {
          console.log(`      report NOT rebuilt — ${refused - refusedAtStart} row(s) in this league were refused`);
        } else if (lg.rebuild_report === true && !dry) {
          const { buildLeagueReport, postReport } = await import('./report.js');
          const [{ data: ls }, { data: rows }] = await Promise.all([
            db().from('league').select('id, name, season, settings_json').eq('id', lid),
            db().from('matchup').select('id, league_id, week, home_roster_id, away_roster_id, home_final, away_final, status')
              .eq('league_id', lid).eq('week', week),
          ]);
          try {
            const report = await buildLeagueReport(ls[0], week, rows);
            await postReport(ls[0], week, report, { force: true });
            console.log(`      report rebuilt — ${report.headline}${report.mvp ? '' : ' (no MVP: no slot breakdown)'}`);
          } catch (e) { console.log(`      report rebuild FAILED — ${e.message}`); refused++; }
        } else if (lg.rebuild_report === true) {
          console.log(`      would rebuild and repost the week ${week} report`);
        }
      }
      console.log(`\nrestore-week: ${done} matchup(s) ${dry ? 'would be restored' : 'restored'}, ${refused} refused.`);
      // Only the leagues this run did NOT rebuild or clear still carry a stale
      // report; the reminder used to print after every restore, including the
      // ones that had just rebuilt every report it named.
      const stale = (doc.leagues ?? []).filter((l) => l.rebuild_report !== true && l.clear_report !== true);
      if (!dry && done && stale.length) {
        console.log(`restore-week: ${stale.map((l) => l.name ?? l.league_id_prefix).join(', ')} — the weekly report still holds the old numbers;`);
        console.log('              rebuild it from the commissioner console (WEEKLY REPORT → ↻ REPOST).');
      }
      break;
    }
    case 'ops-run': {
      // ▶ RUN ONE COMMITTED REQUEST (v0.477.0) — the ops-run workflow's entry.
      //   node src/cli.js ops-run <ops/run/NNN-name.json>
      //
      // Translates a request file into EXACTLY the argv the Re-stamp form
      // produces, and runs it as a child of the same CLI — so a request cannot
      // reach a code path the form cannot, and the form's gates hold: restamp
      // still wants its RESTAMP, drip still wants include_drip. A non-zero exit
      // from the child fails this one, which stops the workflow's loop.
      const { readFileSync } = await import('node:fs');
      const { spawnSync } = await import('node:child_process');
      const file = args[0];
      if (!file) { console.error('usage: ops-run <request.json>'); process.exitCode = 1; break; }
      const req = JSON.parse(readFileSync(file, 'utf8'));
      const argv = [];
      const need = (k) => { if (req[k] == null || req[k] === '') throw new Error(`${req.mode} needs "${k}"`); return String(req[k]); };
      if (req.mode === 'diff') {
        argv.push('diff-week', need('week'));
        if (req.season) argv.push(String(req.season));
        if (req.league) argv.push(`--league=${req.league}`);
        if (req.seat) argv.push(`--seat=${req.seat}`);
        if (req.legacy_teamunits === true) argv.push('--legacy-teamunits');
        if (req.flips === true) argv.push('--flips');
      } else if (req.mode === 'restamp') {
        if (req.dry !== true && req.confirm !== 'RESTAMP') throw new Error('restamp needs "confirm": "RESTAMP" — this rewrites stored results');
        argv.push('restamp', need('week'));
        if (req.dry === true) argv.push('--dry');
        if (req.season) argv.push(String(req.season));
        if (req.league) argv.push(`--league=${req.league}`);
        if (req.report === false) argv.push('--no-report');
        if (req.include_drip === true) argv.push('--include-drip');
        if (req.contest_only === true) argv.push('--contest-only');
      } else if (req.mode === 'restore') {
        // Paths in a request are repo-relative, like everywhere else in the
        // repo; the CLI runs from server/, so they are resolved one level up.
        argv.push('restore-week', `../${need('file')}`);
      } else if (req.mode === 'trueup') {
        // v0.740.0: one week's passes, rushes and catches against nflverse's
        // play-by-play, corrected in place. `"dry": true` lists and writes nothing.
        argv.push('trueup-week', need('week'));
        if (req.season) argv.push(String(req.season));
        if (req.dry === true) argv.push('--dry');
      } else if (req.mode === 'repoll') {
        argv.push('repoll-week', need('week'));
        if (req.season) argv.push(String(req.season));
      } else if (req.mode === 'refinalize') {
        argv.push('refinalize-week', need('week'));
        if (req.season) argv.push(String(req.season));
        if (req.league) argv.push(`--league=${req.league}`);
        if (req.dry === true) argv.push('--dry');
      } else if (req.mode === 'freeze-delta') {
        argv.push('freeze-delta', need('matchup'), need('week'), `--key=${need('key')}`, `--clock=${need('clock')}`);
        if (req.field) argv.push(`--field=${req.field}`);
      } else if (req.mode === 'college-sweep') {
        // v0.570.1: the worker's college sweep, now — rosters, stats, KTC's
        // devy board and the devy market prices. Writes only what the
        // scheduled sweep writes.
        argv.push('college-sweep');
        if (req.season) argv.push(String(req.season));
      } else if (req.mode === 'seal-audit') {
        // v0.600.0: read-only — classic picks sealed before their own kickoff.
        argv.push('seal-audit', need('week'));
        if (req.season) argv.push(String(req.season));
        if (req.league) argv.push(`--league=${req.league}`);
      } else if (req.mode === 'set-lineup') {
        // v0.666.2: one lineup change for a seat, as the app would make it. `confirm: "SET"` — this writes a member's lineup.
        if (req.confirm !== 'SET') throw new Error('set-lineup needs "confirm": "SET" — this writes a member\'s lineup');
        argv.push('set-lineup', `--league=${need('league')}`, `--team=${need('team')}`, `--add=${need('add')}`, `--out=${need('out')}`);
        if (req.week != null) argv.push(`--week=${req.week}`);
        if (req.dry) argv.push('--dry');
      } else if (req.mode === 'set-window-pick') {
        // v0.742.1: one Drip-window pick for a seat, after its window locked, at the founder's word. `confirm: "SET"`.
        if (req.confirm !== 'SET') throw new Error('set-window-pick needs "confirm": "SET" — this writes a member\'s locked pick');
        argv.push('set-window-pick', `--league=${need('league')}`, `--seat=${need('seat')}`, `--week=${need('week')}`, `--window=${need('window')}`,
          `--slot=${need('slot')}`, `--out=${need('out')}`, `--add=${need('add')}`, `--metric=${need('metric')}`);
      } else if (req.mode === 'salary-audit') {
        // v0.666.0: read-only — is the week's board priced right.
        argv.push('salary-audit', need('week'));
        if (req.season) argv.push(String(req.season));
      } else if (req.mode === 'seat-wire') {
        // v0.665.1: one seat works the wire now — the hourly sweep for one league/seat.
        // v0.727.0: no league → the WHOLE hourly sweep, once, with its log.
        argv.push('seat-wire', need('week'));
        if (req.league) argv.push(`--league=${req.league}`);
        if (req.seat != null) argv.push(`--seat=${req.seat}`);
        if (req.season) argv.push(String(req.season));
      } else if (req.mode === 'shotgun-preview') {
        // v0.654.0: read-only — the 2-for-2 the CPU would hand each matchup.
        argv.push('shotgun-preview', need('league'));
        if (req.week != null) argv.push(String(req.week));
      } else if (req.mode === 'offboard-sweep') {
        // v0.612.0: one pass of the daily offboarding sweep; `dry` reports only.
        argv.push('offboard-sweep');
        if (req.dry) argv.push('--dry');
      } else if (req.mode === 'computer-recard') {
        // v0.599.0: rewrite a posted close line as the closed-issue card.
        // v0.730.23: a DM ask too, and an open issue's shipped fix as an "update" card.
        argv.push('computer-recard', need('issue'));
      } else if (req.mode === 'computer-context') {
        // v0.595.0: post the chat before an already-filed @computer ask on its issue.
        argv.push('computer-context', need('issue'));
      } else if (req.mode === 'declared-sweep') {
        // v0.581.0: one pass of the NFL draft prospect pool (0409).
        argv.push('declared-sweep');
        if (req.year) argv.push(String(req.year));
      } else if (req.mode === 'college-availability') {
        // v0.615.0: one read of the conference availability reports; `dry` plans only.
        argv.push('college-avail');
        if (req.dry) argv.push('--dry');
      } else if (req.mode === 'wire-audit') {
        // v0.688.1: read-only — a league's wire settings and one player's hold,
        // claims and chat trail, printed and posted onto the ask's issue.
        argv.push('wire-audit', `--league=${need('league')}`, `--player=${need('player')}`);
        if (req.issue) argv.push(`--issue=${req.issue}`);
        if (req.days) argv.push(`--days=${req.days}`);
      } else if (req.mode === 'report') {
        // v0.701.3: rebuild one league week's report and chat line
        argv.push('report-week', need('week'), `--league=${need('league')}`);
      } else if (req.mode === 'college-report') {
        // v0.550.1: read-only — plays stored for rostered college players.
        argv.push('college-report', Array.isArray(req.weeks) ? req.weeks.join(',') : need('weeks'));
        if (req.league) argv.push(`--league=${req.league}`);
      } else {
        throw new Error(`unknown mode ${JSON.stringify(req.mode)} — diff | restamp | report | restore | refinalize | repoll | college-report | college-availability | college-sweep | declared-sweep | computer-context | computer-recard  | seal-audit | freeze-delta | shotgun-preview | seat-wire | salary-audit | set-lineup | offboard-sweep | wire-audit`);
      }
      console.log(`ops-run: ${argv.join(' ')}`);
      const r = spawnSync(process.execPath, [...process.execArgv, process.argv[1], ...argv], { stdio: 'inherit' });
      if (r.status !== 0) { console.error(`ops-run: ${argv[0]} exited ${r.status}`); process.exitCode = r.status || 1; }
      break;
    }
    case 'refinalize-week': {
      // ↩ PUT A PLAYED WEEK BACK TO FINAL (v0.483.0).
      //   node src/cli.js refinalize-week <week> [season] [--league=<uuid>] [--dry]
      //
      // Until v0.483.0 the Sleeper sync re-mirrored the week just played with
      // `status: 'scheduled'` for as long as Sleeper's state week still named
      // it, so a finished week's matchups could be left 'scheduled' with their
      // finals stamped — and everything that reads `status = 'final'`
      // (standings, report, record book, commish desk) dropped the week.
      //
      // This flips exactly those rows back and nothing else: status
      // 'scheduled', BOTH finals stamped, lock_at already past. A matchup that
      // is genuinely still to be played has no finals — every path that
      // re-opens one (admin reset, the simulator) clears them — so the three
      // conditions together cannot catch a real upcoming game. It resolves
      // nothing and writes no score: the finals stay exactly as stamped.
      const { db } = await import('./supabase.js');
      const pos = args.filter((a) => !a.startsWith('--'));
      const week = Number(pos[0]);
      if (!Number.isFinite(week)) { console.error('usage: refinalize-week <week> [season] [--league=<uuid>] [--dry]'); process.exitCode = 1; break; }
      const season = pos[1] ?? config.season;
      const leagueId = (args.find((a) => a.startsWith('--league=')) ?? '').slice(9) || null;
      const dry = args.includes('--dry');
      const nowIso = new Date().toISOString();
      let q = db().from('matchup').select('id, league_id, week, home_roster_id, away_roster_id, status, home_final, away_final, lock_at')
        .eq('week', week).eq('status', 'scheduled')
        .not('home_final', 'is', null).not('away_final', 'is', null)
        .not('lock_at', 'is', null).lte('lock_at', nowIso);
      if (leagueId) q = q.eq('league_id', leagueId);
      const { data: cand, error } = await q;
      if (error) { console.error(`refinalize-week: ${error.message}`); process.exitCode = 1; break; }
      const { data: lgs } = await db().from('league').select('id, season')
        .in('id', [...new Set((cand ?? []).map((m) => m.league_id))]);
      const seasonOf = new Map((lgs ?? []).map((l) => [l.id, String(l.season)]));
      const rows = (cand ?? []).filter((m) => seasonOf.get(m.league_id) === String(season))
        .sort((a, b) => String(a.league_id).localeCompare(String(b.league_id)) || a.home_roster_id - b.home_roster_id);
      console.log(`refinalize-week: week ${week} (${season}) — ${rows.length} played matchup(s) left 'scheduled'${dry ? ', DRY RUN' : ''}`);
      let n = 0;
      for (const m of rows) {
        console.log(`  ${m.league_id.slice(0, 8)} seat ${m.home_roster_id} vs ${m.away_roster_id}   ${Number(m.home_final).toFixed(2)}–${Number(m.away_final).toFixed(2)}   scheduled → final`);
        if (dry) continue;
        // Re-checked in the write itself, so a row that moved since the read
        // (a lock tick, a sync) is left to whoever moved it.
        const { data: up, error: e2 } = await db().from('matchup').update({ status: 'final' })
          .eq('id', m.id).eq('status', 'scheduled').not('home_final', 'is', null).select('id');
        if (e2) { console.error(`    FAILED — ${e2.message}`); process.exitCode = 1; continue; }
        if (up?.length) n++; else console.log('    skipped — it moved since the read');
      }
      console.log(`refinalize-week: ${dry ? 'nothing written' : `${n} matchup(s) set final`}. Scores untouched.`);
      break;
    }
    case 'freeze-delta': {
      // ▶ ONE LIVE CARD, RE-TIMED — PREVIEW (v0.749.9, #1482).
      //   node src/cli.js freeze-delta <matchup-id-prefix> <week> --key=<win|slot> --clock=<s> [--field=coldSnap]
      // A drip week can't be re-resolved after the fact without inventing a
      // different one (see restamp). But the SAME engine, run twice NOW — once
      // with the card as recorded, once re-timed — isolates that card's
      // effect: the difference between the two runs. Writes nothing.
      const { resolveMatchup, injectWeekPlays, prefetchTick } = await import('./resolve.js');
      const { db } = await import('./supabase.js');
      const [prefix, wk] = args.filter((a) => !a.startsWith('--'));
      const opt = (n) => (args.find((a) => a.startsWith(`--${n}=`)) ?? '').slice(n.length + 3) || null;
      const week = Number(wk); const key = opt('key'); const clock = Number(opt('clock')); const field = opt('field') ?? 'coldSnap';
      if (!prefix || !Number.isFinite(week) || !key || !Number.isFinite(clock)) { console.error('usage: freeze-delta <matchup-prefix> <week> --key=<win|slot> --clock=<s> [--field=coldSnap]'); process.exitCode = 1; break; }
      const { data: ms } = await db().from('matchup').select('*').eq('week', week);
      const hits = (ms ?? []).filter((m) => String(m.id).startsWith(prefix));
      if (hits.length !== 1) { console.error(`freeze-delta: ${prefix} matches ${hits.length} week-${week} matchups; refusing`); process.exitCode = 1; break; }
      const m = hits[0];
      // THE SAME SETUP AS diff-week (v0.749.10): v0.749.9 skipped the week's
      // real slate, so windows fell back to the baked 2025 schedule and both
      // runs scored a different week (72.30–146.10 against a stored
      // 51.90–106.70 that diff-week reproduces exactly).
      const { data: lg } = await db().from('league').select('season').eq('id', m.league_id).maybeSingle();
      const slateN = await installWeekSlate(week, String(lg?.season ?? config.season));
      if (!slateN) { console.error(`freeze-delta: no nfl_slate rows for week ${week}; a drip re-run would not be meaningful`); process.exitCode = 1; break; }
      const idx = await buildPlayerIndex();
      await injectWeekPlays(week);
      const ctx = await prefetchTick([m], week);
      const asIs = await resolveMatchup(m, idx, undefined, { dryRun: true, playsInjected: true, ctx });
      const tp = { field, key, clock };
      const fixed = await resolveMatchup(m, idx, undefined, { dryRun: true, playsInjected: true, ctx, targetedPatch: tp });
      const same = Math.abs(asIs.home - Number(m.home_final)) < 0.05 && Math.abs(asIs.away - Number(m.away_final)) < 0.05;
      if (!same) console.log('  ⚠ the as-is run does not reproduce the stored final; treat the correction below with care');
      const f2 = (x) => Number(x ?? 0).toFixed(2);
      console.log(`freeze-delta: matchup ${prefix} · week ${week} · seats ${m.home_roster_id} v ${m.away_roster_id} · status ${m.status}${m.is_playoff ? ` · PLAYOFF ${m.playoff_label ?? ''}` : ''}`);
      console.log(`  card: ${field} at ${key}, fired by the ${tp.side} side, re-timed to ${clock}s`);
      console.log(`  stored final:          ${f2(m.home_final)} – ${f2(m.away_final)}`);
      console.log(`  re-resolved, as is:    ${f2(asIs.home)} – ${f2(asIs.away)}`);
      console.log(`  re-resolved, re-timed: ${f2(fixed.home)} – ${f2(fixed.away)}`);
      const dh = Math.round((fixed.home - asIs.home) * 100) / 100; const da = Math.round((fixed.away - asIs.away) * 100) / 100;
      console.log(`  the card's correction: home ${dh >= 0 ? '+' : ''}${dh} · away ${da >= 0 ? '+' : ''}${da}`);
      const nh = Number(m.home_final ?? 0) + dh; const na = Number(m.away_final ?? 0) + da;
      console.log(`  stored final + correction: ${f2(nh)} – ${f2(na)} · winner ${Math.sign(nh - na) === Math.sign(Number(m.home_final) - Number(m.away_final)) ? 'unchanged' : 'CHANGES'}`);
      for (const side of ['home', 'away']) {
        const a = asIs.slots.filter((x) => x.side === side && `${x.win}|${x.slot}` === key);
        const b = fixed.slots.filter((x) => x.side === side && `${x.win}|${x.slot}` === key);
        if (a.length) console.log(`  ${side} spot ${key}: ${a.map((x) => `${x.slug} ${f2(x.score)}`).join(', ')} → ${b.map((x) => f2(x.score)).join(', ')}`);
      }
      console.log('freeze-delta: nothing written.');
      break;
    }
    case 'college-sweep': {
      // ▶ THE COLLEGE SWEEP, ON DEMAND (v0.570.1).
      //   node src/cli.js college-sweep [season]
      //   Exactly what the worker runs weekly: every FBS roster, last and this
      //   season's stats, StatHead's devy board, then refresh_college_prices.
      const { runCollegeSweep } = await import('./poll/college.js');
      const { loadStatheadDevy } = await import('./poll/statheadDevy.js');
      const season = args[0] ?? config.season;
      const r = await runCollegeSweep(season, (...a) => console.log(...a), undefined, undefined, loadStatheadDevy);
      console.log(`college-sweep ${season}: ${r.rows} players from ${r.schools} schools, ${r.stats ?? 0} stat lines`
        + (r.failed ? `, ${r.failed} rosters failed (no retirement)` : `, ${r.retired} retired`) + (r.error ? ` — ${r.error}` : ''));
      if (r.error) process.exitCode = 1;
      break;
    }
    case 'shotgun-preview': {
      // 💍 READ-ONLY (v0.654.0): what Shotgun Wedding would file for a league.
      //   node src/cli.js shotgun-preview <league-uuid> [week]
      const { shotgunPreview } = await import('./shotgun.js');
      console.log(await shotgunPreview(args[0], args[1] ?? null));
      break;
    }
    case 'set-lineup': {
      // ▶ ONE LINEUP CHANGE FOR A SEAT (v0.666.2, refs #1204). Founder: "Keep
      //   farmer Casey's line up as he intended it to be." Puts `add` in for
      //   `out` on a classic seat's weekly lineup through the same rows the
      //   app writes (sealed_pick, game_window wk), under the same rules: the
      //   spot must take him, neither player's game may have locked. When the
      //   spot `out` holds can't take `add` (an RB for a WR), `add` goes to a
      //   spot that can and that spot's occupant moves to the vacated one —
      //   the FLEX swap the app would have made.
      //   node src/cli.js set-lineup --league=<uuid> --team=<name> --add=<slug|name> --out=<slug|name> [--week=<n>] [--dry]
      const { db } = await import('./supabase.js');
      const { modeOfSettings } = await import('./resolve.js');
      const { leagueSlotDefs, slotAllows } = await import('../../packages/core/src/engine/classic.ts');
      const { normName } = await import('../../packages/core/src/data/players.ts');
      const opt = (k) => (args.find((a) => a.startsWith(`--${k}=`)) ?? '').slice(k.length + 3) || null;
      const league = opt('league'), teamQ = opt('team'), addQ = opt('add'), outQ = opt('out'), dry = args.includes('--dry');
      if (!league || !teamQ || !addQ || !outQ) { console.error('usage: set-lineup --league=<uuid> --team=<name> --add=<slug|name> --out=<slug|name> [--week=<n>] [--dry]'); process.exitCode = 1; break; }
      const { data: lg } = await db().from('league').select('id,name,season,settings_json').eq('id', league).maybeSingle();
      if (!lg) throw new Error('no such league');
      const mode = modeOfSettings(lg.settings_json);
      if (mode?.mode !== 'classic') throw new Error('set-lineup is for a classic league');
      const slots = leagueSlotDefs(mode);
      const { data: mems } = await db().from('league_membership').select('sleeper_roster_id,team_name,app_user_id').eq('league_id', league);
      const seat = (mems ?? []).find((m) => normName(m.team_name ?? '') === normName(teamQ)) ?? (mems ?? []).find((m) => normName(m.team_name ?? '').includes(normName(teamQ)));
      if (!seat) throw new Error(`no seat named like "${teamQ}" — seats: ${(mems ?? []).map((m) => m.team_name).join(' | ')}`);
      if (!seat.app_user_id) throw new Error(`seat "${seat.team_name}" has no account to write picks as`);
      const week = Number(opt('week')) || (await (async () => {
        const { data: ms } = await db().from('matchup').select('week,status').eq('league_id', league).neq('status', 'final').order('week').limit(1);
        return ms?.[0]?.week ?? null;
      })());
      if (!week) throw new Error('no open week');
      const { data: m } = await db().from('matchup').select('id,week,status,home_roster_id,away_roster_id').eq('league_id', league).eq('week', week)
        .or(`home_roster_id.eq.${seat.sleeper_roster_id},away_roster_id.eq.${seat.sleeper_roster_id}`).maybeSingle();
      if (!m) throw new Error(`seat ${seat.sleeper_roster_id} has no week ${week} matchup`);
      if (m.status === 'final') throw new Error('that week is final');
      const { data: pool } = await db().from('league_pool').select('slug,full_name,pos,team,exp').eq('league_id', league).range(0, 2999);
      const find = (q) => (pool ?? []).find((p) => p.slug === q) ?? (pool ?? []).find((p) => normName(p.full_name) === normName(q));
      const add = find(addQ), out = find(outQ);
      if (!add) throw new Error(`"${addQ}" is not in this league's pool`);
      if (!out) throw new Error(`"${outQ}" is not in this league's pool`);
      const { data: picks } = await db().from('sealed_pick').select('id,roster_slot,player_slug,locked').eq('matchup_id', m.id).eq('app_user_id', seat.app_user_id).eq('game_window', 'wk');
      const lineup = Object.fromEntries((picks ?? []).map((r) => [r.roster_slot, r.player_slug]));
      const lockedSlots = new Set((picks ?? []).filter((r) => r.locked).map((r) => r.roster_slot));
      const outSlot = Object.entries(lineup).find(([, v]) => v === out.slug)?.[0] ?? null;
      if (!outSlot) throw new Error(`${out.full_name} is not in the week ${week} lineup (${JSON.stringify(lineup)})`);
      if (Object.values(lineup).includes(add.slug)) throw new Error(`${add.full_name} is already in the lineup`);
      // Locks: the per-player rule the app and the worker both keep.
      const { data: games } = await db().from('nfl_slate').select('home,away,kickoff').eq('season', lg.season).eq('week', week);
      const kick = (team) => { const g = (games ?? []).find((x) => [x.home, x.away].includes(team)); return g?.kickoff ? Date.parse(g.kickoff) - config.lockLeadMs : null; };
      const locked = (p, slot) => lockedSlots.has(slot) || (kick(p.team) != null && kick(p.team) <= Date.now());
      if (locked(out, outSlot)) throw new Error(`${out.full_name}'s game has locked — he can't be moved`);
      if (kick(add.team) != null && kick(add.team) <= Date.now()) throw new Error(`${add.full_name}'s game has locked — he can't be added`);
      const allows = (slot, p) => { const d = slots.find((x) => x.slot === slot); return !!d && slotAllows(d, { id: p.slug, pos: p.pos, team: p.team, exp: p.exp ?? null }); };
      const writes = [];
      if (allows(outSlot, add)) {
        writes.push({ roster_slot: outSlot, player_slug: add.slug });
      } else {
        // The FLEX swap: a spot that takes `add` whose occupant can stand where `out` stood (or is empty).
        let done = false;
        for (const d of slots) {
          if (d.slot === outSlot || lockedSlots.has(d.slot) || !allows(d.slot, add)) continue;
          const occ = lineup[d.slot] ? find(lineup[d.slot]) : null;
          if (occ && (locked(occ, d.slot) || !allows(outSlot, occ))) continue;
          writes.push({ roster_slot: d.slot, player_slug: add.slug }, { roster_slot: outSlot, player_slug: occ ? occ.slug : null });
          done = true; break;
        }
        if (!done) throw new Error(`no spot can take ${add.full_name} (${add.pos}) with ${out.full_name} out — nothing written`);
      }
      const words = writes.map((w) => `${w.roster_slot} ← ${w.player_slug ? find(w.player_slug)?.full_name ?? w.player_slug : '(empty)'}`).join(', ');
      console.log(`set-lineup: ${lg.name} · ${seat.team_name} (seat ${seat.sleeper_roster_id}) · week ${week}: ${words}${dry ? ' [dry]' : ''}`);
      if (dry) break;
      const payload = writes.map((w) => ({ matchup_id: m.id, app_user_id: seat.app_user_id, game_window: 'wk', roster_slot: w.roster_slot, player_slug: w.player_slug, metric_id: null }));
      const { error } = await db().from('sealed_pick').upsert(payload, { onConflict: 'matchup_id,app_user_id,game_window,roster_slot' });
      if (error) throw new Error(error.message);
      console.log('set-lineup: written');
      break;
    }
    case 'set-window-pick': {
      // ▶ ONE DRIP-WINDOW PICK, AFTER ITS LOCK (v0.742.1). Founder, week 14,
      //   minutes after the early window sealed: "Can you just make the manual
      //   changes and set the metric to rush yards." Replaces `out` with `add`
      //   in one seat's (window, slot) row and sets its metric. The row keeps
      //   locked/revealed_at as they are. It refuses unless the row holds `out`
      //   now, and unless `add` is in no other row of that seat's week.
      //   node src/cli.js set-window-pick --league=<uuid> --seat=<n> --week=<n> --window=<w> --slot=<s> --out=<slug> --add=<slug> --metric=<id>
      const { db } = await import('./supabase.js');
      const opt = (k) => (args.find((a) => a.startsWith(`--${k}=`)) ?? '').slice(k.length + 3) || null;
      const [league, seatN, weekN, win, slot, out, add, metric] = ['league', 'seat', 'week', 'window', 'slot', 'out', 'add', 'metric'].map(opt);
      if (!league || !seatN || !weekN || !win || slot == null || !out || !add || !metric) throw new Error('set-window-pick: every flag is required');
      const { data: mem } = await db().from('league_membership').select('app_user_id').eq('league_id', league).eq('sleeper_roster_id', Number(seatN)).maybeSingle();
      if (!mem?.app_user_id) throw new Error(`seat ${seatN} has no account`);
      const { data: m } = await db().from('matchup').select('id,status').eq('league_id', league).eq('week', Number(weekN))
        .or(`home_roster_id.eq.${seatN},away_roster_id.eq.${seatN}`).maybeSingle();
      if (!m) throw new Error(`seat ${seatN} has no week ${weekN} matchup`);
      if (m.status === 'final') throw new Error('that week is final');
      const { data: rows } = await db().from('sealed_pick').select('id,game_window,roster_slot,player_slug,metric_id,locked')
        .eq('matchup_id', m.id).eq('app_user_id', mem.app_user_id);
      const row = (rows ?? []).find((r) => r.game_window === win && String(r.roster_slot) === String(slot));
      if (!row) throw new Error(`no ${win}/${slot} pick for seat ${seatN}`);
      if (row.player_slug !== out) throw new Error(`${win}/${slot} holds ${row.player_slug}, not ${out} — nothing written`);
      if ((rows ?? []).some((r) => r.player_slug === add)) throw new Error(`${add} is already in seat ${seatN}'s week — nothing written`);
      console.log(`set-window-pick: week ${weekN} seat ${seatN} ${win}/${slot}: ${out} (${row.metric_id}) → ${add} (${metric}), locked=${row.locked}`);
      const { error } = await db().from('sealed_pick').update({ player_slug: add, metric_id: metric, updated_at: new Date().toISOString() }).eq('id', row.id);
      if (error) throw new Error(error.message);
      console.log('set-window-pick: written');
      break;
    }
    case 'salary-audit': {
      // ▶ IS THE BOARD PRICED RIGHT? (v0.666.0) — read-only. Per position:
      //   bodies, replacement level, the price range and $ per point over
      //   replacement; the all-studs nine against the budget; how far the
      //   live projection has moved from the priced one; and, once the week
      //   is final, realized points per $1k by position from the contest
      //   leagues' stamped slot scores. Run it Tuesday on the new board and
      //   again after the finals.
      //   node src/cli.js salary-audit <week> [season]
      const { db } = await import('./supabase.js');
      const { replacementLevels, studsCost, SALARY_BUDGET, DEFAULT_LINEUP } = await import('../../packages/core/src/engine/salaryPricing.ts');
      const week = Number(args[0]);
      const season = args[1] ?? config.season;
      const { data: rows } = await db().from('pod_salary').select('slug, name, pos, team, salary, proj, priced_proj').eq('season', season).eq('week', week).range(0, 4999);
      const board = rows ?? [];
      if (!board.length) { console.log(`salary-audit: no board for ${season} week ${week}`); break; }
      const repl = replacementLevels(board.map((r) => ({ slug: r.slug, pos: r.pos, proj: Number(r.priced_proj ?? r.proj) })));
      const fmt = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
      console.log(`SALARY BOARD ${season} week ${week} — ${board.length} rows`);
      const byPos = new Map();
      for (const r of board) { if (!byPos.has(r.pos)) byPos.set(r.pos, []); byPos.get(r.pos).push(r); }
      for (const [pos, list] of [...byPos].sort()) {
        const sal = list.map((r) => r.salary).sort((a, b) => a - b);
        const rp = repl.get(pos) ?? 0;
        const over = list.filter((r) => Number(r.priced_proj ?? r.proj) > rp);
        const perPt = over.length ? over.reduce((s, r) => s + (r.salary - 3000) / (Number(r.priced_proj ?? r.proj) - rp), 0) / over.length : 0;
        console.log(`  ${pos.padEnd(3)} ${String(list.length).padStart(3)} bodies · replacement ${rp.toFixed(1)} · ${fmt(sal[0])}–${fmt(sal[sal.length - 1])} (median ${fmt(sal[Math.floor(sal.length / 2)])}) · ${perPt ? fmt(perPt) : '—'}/pt over replacement`);
      }
      const studs = studsCost(board.map((r) => ({ row: { slug: r.slug, pos: r.pos, proj: Number(r.priced_proj ?? r.proj) }, salary: r.salary })), DEFAULT_LINEUP);
      console.log(`  all-studs nine: ${fmt(studs)} = ${Math.round((studs / SALARY_BUDGET) * 100)}% of ${fmt(SALARY_BUDGET)} (target just over 100%)`);
      const moved = board.filter((r) => r.priced_proj != null && Math.abs(Number(r.proj) - Number(r.priced_proj)) >= 0.5)
        .sort((a, b) => Math.abs(Number(b.proj) - Number(b.priced_proj)) - Math.abs(Number(a.proj) - Number(a.priced_proj)));
      console.log(`  projection moved since priced (≥0.5): ${moved.length}`);
      for (const r of moved.slice(0, 12)) console.log(`    ${r.name} ${r.pos} ${r.team}: priced ${Number(r.priced_proj).toFixed(1)} → now ${Number(r.proj).toFixed(1)} at ${fmt(r.salary)}`);
      // Realized, from the contest leagues' final matchups.
      const { data: lgs } = await db().from('league').select('id').in('kind', ['dfs', 'bullseye']).eq('season', season);
      const ids = (lgs ?? []).map((l) => l.id);
      if (ids.length) {
        const { data: ms } = await db().from('matchup').select('id').in('league_id', ids).eq('week', week).eq('status', 'final');
        const mids = (ms ?? []).map((m) => m.id);
        const { data: sts } = mids.length ? await db().from('matchup_state').select('slot_scores').in('matchup_id', mids).eq('game_window', 'wk') : { data: [] };
        const bySlug = new Map(board.map((r) => [r.slug, r]));
        const acc = new Map();
        const seen = new Set();
        for (const st of sts ?? []) for (const sc of st.slot_scores ?? []) {
          const r = sc?.slug ? bySlug.get(sc.slug) : null;
          if (!r || seen.has(sc.slug)) continue;
          seen.add(sc.slug);
          if (!acc.has(r.pos)) acc.set(r.pos, { n: 0, pts: 0, sal: 0, xy: 0, x: 0, y: 0, x2: 0, y2: 0 });
          const a = acc.get(r.pos); const x = r.salary / 1000, y = Number(sc.score) || 0;
          a.n++; a.pts += y; a.sal += r.salary; a.xy += x * y; a.x += x; a.y += y; a.x2 += x * x; a.y2 += y * y;
        }
        if (acc.size) {
          console.log('  realized (players started in contest leagues, week final):');
          for (const [pos, a] of [...acc].sort()) {
            const corr = a.n > 2 ? (a.n * a.xy - a.x * a.y) / Math.sqrt(Math.max(1e-9, (a.n * a.x2 - a.x * a.x) * (a.n * a.y2 - a.y * a.y))) : NaN;
            console.log(`    ${pos.padEnd(3)} ${String(a.n).padStart(3)} started · ${(a.pts / Math.max(1, a.sal / 1000)).toFixed(2)} pts per $1k · salary↔points r=${Number.isFinite(corr) ? corr.toFixed(2) : '—'}`);
          }
        } else console.log('  realized: no final contest matchups this week yet');
      }
      break;
    }
    case 'seat-wire': {
      // ▶ ONE SEAT WORKS THE WIRE, NOW (v0.665.1). Founder: "have team 2 put
      //   in waivers for tonight to run tomorrow." The hourly sweep, for one
      //   league (and one seat), planning the given week:
      //   node src/cli.js seat-wire <week> [--league=<uuid> [--seat=<n>]] [season]  (no league: the whole sweep)
      //   The slate is the week's stored one (nfl_slate), so byes and kickoffs
      //   read as the worker reads them. Writes only what the sweep writes.
      const { sweepSeatWire } = await import('./seatWire.js');
      const { db } = await import('./supabase.js');
      const league = (args.find((a) => a.startsWith('--league=')) ?? '').slice(9) || null;
      const seatArg = (args.find((a) => a.startsWith('--seat=')) ?? '').slice(7);
      const pos = args.filter((a) => !a.startsWith('--'));
      const week = Number(pos[0]);
      const season = pos[1] ?? config.season;
      // v0.727.0: --league is optional — without it this is the whole hourly
      // sweep, every league, run once with its log in front of you.
      if (!Number.isFinite(week)) { console.error('usage: seat-wire <week> [--league=<uuid> [--seat=<n>]] [season]'); process.exitCode = 1; break; }
      const { data: rows } = await db().from('nfl_slate').select('home,away,win,kickoff').eq('season', season).eq('week', week);
      const slate = (rows ?? []).map((g) => ({ home: g.home, away: g.away, win: g.win, kickoff: g.kickoff }));
      const n = await sweepSeatWire(week, slate, (...a) => console.log(...a), league ? { leagueId: league, rosterId: seatArg ? Number(seatArg) : null } : null);
      console.log(`seat-wire: week ${week}, league ${league ?? 'ALL'}, seat ${league ? seatArg || '*' : '*'} — ${n} transaction(s)`);
      break;
    }
    case 'wire-audit': {
      // ▶ THE WIRE, AUDITED (v0.688.1) — read-only. One league's waiver
      //   settings as stored, what the wire SQL answers now, and one player's
      //   hold, claims and chat trail; printed, and posted onto an issue:
      //   node src/cli.js wire-audit --league=<uuid> --player=<slug|name> [--issue=<n>] [--days=21]
      const { wireAudit } = await import('./wireAudit.js');
      const opt = (k) => (args.find((a) => a.startsWith(`--${k}=`)) ?? '').slice(k.length + 3) || null;
      const league = opt('league'); const player = opt('player'); const issue = Number(opt('issue')) || null;
      if (!league || !player) { console.error('usage: wire-audit --league=<uuid> --player=<slug|name> [--issue=<n>] [--days=21]'); process.exitCode = 1; break; }
      const { report } = await wireAudit({ league, player, days: Number(opt('days')) || 21 });
      console.log(report);
      if (issue) {
        // Says @computer so the fix relay never takes it for the fix note.
        const { comment } = await import('./computer.js');
        try { console.log(`wire-audit: comment ${await comment(issue, `Wire audit for this @computer ask (ops wire-audit)\n\n${report}`)} on #${issue}`); }
        catch (e) { console.error(`wire-audit: could not comment on #${issue} — ${e.message} (the report is above)`); }
      }
      break;
    }
    case 'seal-audit': {
      const { sealAudit } = await import('./sealAudit.js');
      const league = (args.find((a) => a.startsWith('--league=')) ?? '').slice(9) || null;
      const pos = args.filter((a) => !a.startsWith('--'));
      console.log(await sealAudit(Number(pos[0]), pos[1] ?? config.season, league));
      break;
    }
    case 'computer-recard': {
      const { recard } = await import('./computer.js');
      for (const n of String(args[0] ?? '').split(',').map(Number).filter(Boolean)) {
        console.log(await recard(n).catch((e) => ({ issue: n, error: e.message })));
      }
      break;
    }
    case 'computer-context': {
      const { postContext } = await import('./computer.js');
      for (const n of String(args[0] ?? '').split(',').map(Number).filter(Boolean)) {
        console.log(await postContext(n).catch((e) => ({ issue: n, error: e.message })));
      }
      break;
    }
    case 'declared-sweep': {
      // ▶ THE NFL DRAFT PROSPECT POOL, ON DEMAND (v0.581.0, 0409).
      //   node src/cli.js declared-sweep [year]
      //   One pass of what the worker does daily Jan 10 – May 15: list the
      //   year's draft athletes and record each new one's college ESPN id.
      const { runDeclared } = await import('./poll/declared.js');
      const year = Number(args[0] ?? new Date().getUTCFullYear());
      const r = await runDeclared(year, (...a) => console.log(...a));
      console.log(`declared-sweep ${year}: ${r.added} new of ${r.listed} listed` + (r.error ? ` — ${r.error}` : ''));
      if (r.error) process.exitCode = 1;
      break;
    }
    case 'report-week': {
      // ↻ REBUILD ONE LEAGUE WEEK'S REPORT (v0.701.3): the stored payload and
      // the chat line, replaced. For a report whose words were wrong when it
      // was built (the dart's "led the week" before lower-wins).
      //   node src/cli.js report-week <week> --league=<uuid or its first characters>
      const { buildLeagueReport, postReport } = await import('./report.js');
      const { db } = await import('./supabase.js');
      const week = Number(args.filter((a) => !a.startsWith('--'))[0]);
      const key = (args.find((a) => a.startsWith('--league=')) ?? '').slice(9);
      if (!Number.isFinite(week) || !key) { console.error('usage: report-week <week> --league=<uuid or prefix>'); break; }
      const { data: lgs } = await db().from('league').select('id, name, season, kind, settings_json');
      const hit = (lgs ?? []).filter((l) => String(l.id).startsWith(key));
      if (hit.length !== 1) { console.log(`report-week: ${hit.length} league(s) match ${JSON.stringify(key)} — name one`); process.exitCode = 1; break; }
      const lg = hit[0];
      const { data: rows } = await db().from('matchup').select('id, league_id, week, home_roster_id, away_roster_id, home_final, away_final, status')
        .eq('league_id', lg.id).eq('week', week);
      if (!rows?.length) { console.log(`report-week: ${lg.id.slice(0, 8)} has no week ${week}`); process.exitCode = 1; break; }
      const report = await buildLeagueReport(lg, week, rows);
      await postReport(lg, week, report, { force: true });
      console.log(`report-week: ${lg.id.slice(0, 8)} wk${week} rebuilt — ${report.headline}`);
      break;
    }
    case 'college-report': {
      // ▶ WHAT THE WORKER STORED FOR COLLEGE PLAYERS (v0.550.1), read-only.
      //   node src/cli.js college-report <weeks, e.g. 205,4> [--league=<uuid>]
      //   Every league with a college player rostered, unless --league names one.
      const { collegeReport } = await import('./collegeReport.js');
      const weeks = String(args[0] ?? '').split(',').map(Number).filter(Number.isFinite).filter(Boolean);
      const league = args.find((a) => a.startsWith('--league='))?.slice(9);
      await collegeReport({ weeks, leagues: league ? [league] : null });
      break;
    }
    case 'college-avail': {
      // ▶ THE CONFERENCE AVAILABILITY REPORTS, NOW (v0.615.0).
      //   node src/cli.js college-avail [--dry]
      //   Reads the SEC / Big Ten / ACC / Big 12 reports, prints every
      //   designation it would write (and the rostered players among them)
      //   and every row it could not match. --dry touches nothing.
      const { pollCollegeAvailability } = await import('./poll/collegeAvailability.js');
      const { db } = await import('./supabase.js');
      const r = await pollCollegeAvailability({ dryRun: args.includes('--dry'), log: (...a) => console.log(...a) });
      const { upserts, unmatched, ...summary } = r;
      console.log(JSON.stringify(summary, null, 2));
      const { data: rostered } = await db().from('native_roster').select('slug, league_id').like('slug', 'c-%').limit(5000);
      const inLeague = new Set((rostered ?? []).map((x) => x.slug));
      const ids = upserts.map((u) => u.player_slug.slice(2));
      const names = new Map();
      for (let i = 0; i < ids.length; i += 500) {
        const { data } = await db().from('college_player').select('espn_id, full_name, pos, school_abbr').in('espn_id', ids.slice(i, i + 500));
        for (const x of data ?? []) names.set(`c-${x.espn_id}`, `${x.full_name} (${x.pos}, ${x.school_abbr})`);
      }
      console.log(`\n${upserts.length} designation(s):`);
      for (const u of upserts) console.log(`  ${inLeague.has(u.player_slug) ? '★' : ' '} ${u.status.padEnd(2)} ${u.player_slug.padEnd(11)} ${(names.get(u.player_slug) ?? '?').padEnd(36)} ${u.comment}`);
      console.log(`\n★ = rostered in a league. ${unmatched.length} unmatched row(s):`);
      for (const u of unmatched) console.log(`  ${u.why.padEnd(6)} ${u.conf} ${u.team} — ${u.pos} #${u.jersey} ${u.name} (${u.raw})`);
      break;
    }
    case 'offboard-sweep': {
      // ▶ THE OFFBOARDING SWEEP, ON DEMAND (v0.612.0, 0422).
      //   node src/cli.js offboard-sweep [--dry] [--days=60] [--grace=14]
      //   --dry prints who would be told and who would be removed, touching
      //   nothing. Without mail credentials the live run tells and removes
      //   nobody either (see src/offboard.js). A dry run prints emails — run
      //   it where the log is private.
      const { sweepOffboard } = await import('./offboard.js');
      const num = (k, d) => { const a = args.find((x) => x.startsWith(`--${k}=`)); return a ? Number(a.slice(k.length + 3)) : d; };
      const r = await sweepOffboard({ dryRun: args.includes('--dry'), inactiveDays: num('days', undefined), graceDays: num('grace', undefined), log: (...a) => console.log(...a) });
      console.log(JSON.stringify(r, null, 2));
      if (r.errors.length) process.exitCode = 1;
      break;
    }
    case 'seed-test-users': {
      const rows = await seedTestUsers(args[0], args[1]);
      console.log(`seeded ${rows.length} test users (log in with these on the live site):`);
      for (const r of rows) console.log(`  ${r.email}  /  ${r.password}   → roster ${r.roster} (${r.name})${r.commish ? '  [COMMISSIONER]' : ''}`);
      break;
    }
    default:
      console.log('commands: leagues | sync <leagueId> | sync-week <leagueId> <wk> | poll-once | inj-once | simulate <lg> <wk> [--dry] | pods <wk> [season] | audit [wk] [season] [--json] | restamp <wk> [season] [--league=<uuid>] | diff-week <wk> [season] [--league=<uuid>] [--seat=<n>] | restore-week <file.json> [--dry]');
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
