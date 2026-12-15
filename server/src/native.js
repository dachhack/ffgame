// Native-league sweep (migration 0064): the worker-side safety net.
//
// Native leagues are self-driving from the client — the draft room's poll calls
// draft_tick and the team screen calls process_waivers — but both stall if no
// manager has the app open. This sweep keeps them moving:
//   • draft_tick     — autopicks every live draft whose seat is overdue, vacant,
//                      or AI-controlled (the RPC is idempotent + advisory-locked,
//                      so racing a browser's own tick is harmless).
//   • process_waivers — resolves pending claims whose 24h waiver window closed.
//   • award_sweep    — 0325: hands out the weekly awards for any league-week
//                      that has gone final and has none yet.
//   • trade_sweep    — 0321: closes offers whose clock ran out, and settles a
//                      league vote whose window closed (executing it, or
//                      vetoing it where the bar was reached). Both are rule
//                      decisions with nobody in the room.
//   • auto_weekly_budget — credits each active week's coin allowance to every
//                      league that set one (0132). Same ledger idem_key as the
//                      commissioner's manual GRANT, so however many ticks — or
//                      button presses — hit a week, it pays exactly once.
// Lineup materialization needs no sweep: every roster-mutating RPC rewrites the
// still-scheduled weeks' sleeper_lineup itself.
import { db } from './supabase.js';

// The season's endgame — build round 1 when the regular season closes, advance
// a finished round, and drop a guillotine week — used to move ONLY when a
// member opened the right screen (the client's generate/advance/tick pokes). So
// a league whose managers were away between rounds simply stalled, and a bracket
// advanced late landed its next round on a lock_at the tick had already passed.
// The worker drives all three now, hourly: rounds are weekly, and the round's
// own SCORING is stamped every tick by the resolver, so nothing here is
// latency-sensitive. Everything below is idempotent and self-guarding
// server-side (0249 lets the service role in; the auto/guillotine/advance
// guards are unchanged), so a quiet sweep is cheap and a redundant one is a
// no-op.
const PROGRESSION_MS = Number(process.env.PROGRESSION_MS || 3600000); // 1h
let lastProgression = 0;

async function sweepProgression(log) {
  if (Date.now() - lastProgression < PROGRESSION_MS) return { generated: 0, advanced: 0, eliminated: 0 };
  lastProgression = Date.now();   // before the awaits: a slow sweep must not queue a second
  let generated = 0, advanced = 0, eliminated = 0;
  // Full leagues only — pods and weekly showdowns (kind <> 'league') play no
  // bracket, and mocks are practice rooms.
  const { data: leagues, error } = await db()
    .from('league').select('id, settings_json, sport')
    // 0540: Sleeper leagues play the app's bracket too (Sleeper is rosters only).
    .in('provider', ['native', 'sleeper']).eq('kind', 'league').eq('is_mock', false);
  if (error) { log('progression sweep', error.message); return { generated, advanced, eliminated }; }
  for (const lg of leagues ?? []) {
    // A SPORT LEAGUE (0426) plays periods from week 301; the bracket rules
    // read NFL weeks and would book playoffs over a season that has not
    // begun. Period-aware playoffs are not built — skip, as 0429's SQL guard does.
    if (lg.sport && lg.sport !== 'nfl') continue;
    const format = lg.settings_json?.format;
    try {
      if (format === 'guillotine') {
        // Idempotent catch-up loop; eliminates at most one seat per completed
        // week, and a guillotine league books no bracket (0246).
        const { data } = await db().rpc('guillotine_tick', { p_league_id: lg.id });
        eliminated += Number(data?.eliminated ?? 0);
      } else {
        // Round 1, once the regular season is final. Auto = seedless, and the
        // RPC refuses before the season ends, never builds over an existing
        // bracket, and quiet-no-ops when playoffs are off — so "regular season
        // not finished" is the ordinary mid-season answer, not an error.
        const { data: g } = await db().rpc('generate_playoffs', { p_league_id: lg.id, p_seeds: null, p_auto: true });
        if (g?.bracket) generated += 1;
        // Advance a finished round; no-op without a bracket or a completed round.
        const { data: a } = await db().rpc('advance_playoffs', { p_league_id: lg.id });
        if (a?.advanced) advanced += 1;
      }
    } catch (e) { log('progression', lg.id, e.message); }
  }
  return { generated, advanced, eliminated };
}

export async function sweepNative(log = () => {}, weeks = []) {
  let drafts = 0, won = 0, lost = 0, allowance = 0, started = 0;

  // Scheduled starts (0177) run FIRST, so a draft whose time arrived this
  // minute is live before the tick below looks for overdue seats — otherwise
  // its first pick would wait a whole sweep for its clock to be noticed.
  // One statement for every league; the RPC is the only thing that decides
  // whether a start is due, so there's no clock arithmetic out here.
  try {
    const { data, error } = await db().rpc('draft_autostart_sweep');
    if (error) throw new Error(error.message);   // see draft_tick: {data,error}, not a throw
    started = Number(data?.started ?? 0);
    // A scheduled start that CAN'T run (unseeded pool, a seat short) retries on
    // later sweeps — logged every time, because a league sitting armed and
    // failing is exactly the thing nobody notices until draft night.
    for (const e of data?.errors ?? []) log('draft autostart blocked:', e.league_id, e.error);
  } catch (e) { log('draft_autostart_sweep', e.message); }

  const { data: live, error: de } = await db()
    .from('draft').select('league_id').eq('status', 'live');
  if (de) { log('native draft sweep', de.message); }
  for (const d of live ?? []) {
    try {
      // supabase-js does NOT throw on a failed RPC — it returns {data, error}.
      // Destructuring `data` alone (as this did) meant a draft_tick that failed
      // server-side added zero autopicks, logged NOTHING, and never reached the
      // catch: a frozen draft and a quiet draft produced identical logs. On
      // draft night that is the one thing the log has to be able to tell you.
      const { data, error } = await db().rpc('draft_tick', { p_league_id: d.league_id });
      if (error) { log('draft_tick', d.league_id, error.message); continue; }
      // snake autopicks + auction lot awards/auto-nominations, one counter
      drafts += Number(data?.autopicks ?? 0) + Number(data?.lots_awarded ?? 0);
    } catch (e) { log('draft_tick', d.league_id, e.message); }
  }

  const { data: pending, error: we } = await db()
    .from('waiver_claim').select('league_id').eq('status', 'pending');
  if (we) { log('native waiver sweep', we.message); }
  for (const leagueId of new Set((pending ?? []).map((c) => c.league_id))) {
    try {
      // Same silent-failure shape as draft_tick above: check `error`.
      const { data, error } = await db().rpc('process_waivers', { p_league_id: leagueId });
      if (error) { log('process_waivers', leagueId, error.message); continue; }
      won += Number(data?.won ?? 0); lost += Number(data?.lost ?? 0);
    } catch (e) { log('process_waivers', leagueId, e.message); }
  }

  // THE TRADE FLOOR (0321). One statement for every league: the RPC decides
  // what is due, so there is no clock arithmetic out here, and a sweep with
  // nothing due settles nothing. Same {data, error} shape as the calls above —
  // a trade stuck mid-settle is exactly the thing nobody notices, so it is
  // logged rather than swallowed.
  let tradesExpired = 0, tradesExecuted = 0, tradesVetoed = 0;
  try {
    const { data, error } = await db().rpc('trade_sweep');
    if (error) throw new Error(error.message);
    tradesExpired = Number(data?.expired ?? 0);
    tradesExecuted = Number(data?.executed ?? 0);
    tradesVetoed = Number(data?.vetoed ?? 0);
    if (Number(data?.stuck ?? 0) > 0) log('trade_sweep', `${data.stuck} trade(s) could not settle`);
  } catch (e) { log('trade_sweep', e.message); }

  // THE WEEK'S AWARDS (0325). One statement for every league: the RPC decides
  // which league-weeks have gone final and hands out only what is missing, so
  // a sweep with nothing due hands out nothing and a league that added an
  // award in week 9 gets it filled in for the weeks behind it.
  let awardWeeks = 0, awardsGiven = 0;
  try {
    const { data, error } = await db().rpc('award_sweep');
    if (error) throw new Error(error.message);
    awardWeeks = Number(data?.weeks ?? 0);
    awardsGiven = Number(data?.awards ?? 0);
  } catch (e) { log('award_sweep', e.message); }

  // The weekly allowance, one call per active board week (regular + preseason
  // contexts both pass theirs). Scope and idempotency live server-side.
  for (const w of new Set(weeks.filter((w) => Number.isInteger(w) && w > 0))) {
    try {
      const { data } = await db().rpc('auto_weekly_budget', { p_week: w });
      allowance += Number(data?.credited ?? 0);
    } catch (e) { log('auto_weekly_budget', w, e.message); }
  }

  // The endgame — hourly-gated internally, so calling it every sweep is cheap.
  const prog = await sweepProgression(log);

  return { autopicks: drafts, claimsWon: won, claimsLost: lost, allowance, drafted: started,
           tradesExpired, tradesExecuted, tradesVetoed, awardWeeks, awardsGiven, ...prog };
}
