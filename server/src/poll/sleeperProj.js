// SLEEPER'S PROJECTIONS, WHILE STATHEAD IS DARK (v0.748.0).
//
// stathead.app stopped rebuilding its NFL files on Nov 19 (statheadData.js),
// so from Nov 25 every week's number and the season board sat frozen: three
// weeks of injuries, depth changes and games the projections never saw. ESPN,
// the old fallback, refuses the worker outright since Dec 1. Founder: "With
// stathead down, looks like the projections are off."
//
// Sleeper publishes its weekly projections (Rotowire's) with no key, keyed by
// the sleeper id the StatHead rows already use — so no name matching, the
// same join. One file per week; this reads the current week and every week
// left in the regular season.
//
//   • THE WEEK ROW, source 'sleeper': `pts` is Sleeper's PPR total; `mult` is
//     that week over his rest-of-season average — the same "this week against
//     his own rate" StatHead's multiplier is, so a league's own season number
//     × mult is that league's week (weekProj.ts), under any scoring.
//   • THE SEASON BOARD, written only when StatHead's feed cannot be used: the
//     rest-of-season average over the weeks he is projected to play.
//
// league_week_projections (0544) prefers a StatHead row only while it is
// fresh (under a day old), then Sleeper's, then ESPN's — so the day StatHead
// publishes again it takes over with no change here.
const HOST = 'https://api.sleeper.app';
const POS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];
const LAST_REGULAR_WEEK = 18;
const TTL_MS = Number(process.env.SLEEPER_PROJ_TTL_MS || 1800000);
const cache = new Map();   // `${season}:${week}` → { at, rows }

const weekUrl = (season, week) =>
  `${HOST}/projections/nfl/${season}/${week}?season_type=regular&${POS.map((p) => `position[]=${p}`).join('&')}`;

/** One week of Sleeper's projections, cached for the sweep. */
export async function sleeperWeek(season, week, fetchImpl = fetch) {
  const k = `${season}:${week}`;
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rows;
  const res = await fetchImpl(weekUrl(season, week), { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`sleeper projections week ${week}: ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error(`sleeper projections week ${week}: not a list`);
  cache.set(k, { at: Date.now(), rows });
  return rows;
}

const ppr = (r) => {
  const v = Number(r?.stats?.pts_ppr);
  return Number.isFinite(v) ? v : null;
};
const r2 = (v) => Math.round(v * 100) / 100;

/** PURE. Rest-of-season per player out of { week: rows }: the average over
 *  the weeks he carries a projection (a bye carries none). Players projected
 *  at nothing are left out, so the board falls back to its own rate. */
export function rosRates(byWeek) {
  const acc = new Map();
  for (const rows of Object.values(byWeek)) {
    for (const r of rows ?? []) {
      const pts = ppr(r);
      if (!r?.player_id || pts == null) continue;
      const a = acc.get(String(r.player_id)) ?? { sum: 0, n: 0 };
      a.sum += pts; a.n += 1;
      acc.set(String(r.player_id), a);
    }
  }
  const out = new Map();
  for (const [sid, a] of acc) if (a.n && a.sum > 0) out.set(sid, { ppg: a.sum / a.n, games: a.n });
  return out;
}

/** PURE. One week's rows in upsert_week_projections' shape. */
export function sleeperWeekRows(rows, rates) {
  const out = [];
  for (const r of rows ?? []) {
    const pts = ppr(r);
    if (!r?.player_id || pts == null) continue;
    const rate = rates.get(String(r.player_id))?.ppg;
    out.push({
      key: String(r.player_id), source: 'sleeper',
      pts: r2(pts),
      mult: rate > 0 ? Math.round((pts / rate) * 10000) / 10000 : null,
      opp: r.opponent ?? null,
      home: null,          // Sleeper's row does not say; the screen prints "PHI"
      status: null,        // injuries come from our own table (0333)
    });
  }
  return out;
}

/** PURE. The season board's rows (upsert_proj_board's shape). */
export function sleeperSeasonRows(rates, playerIndex = null) {
  const rows = [];
  for (const [sid, { ppg, games }] of rates) {
    rows.push({
      sleeper_id: sid,
      slug: playerIndex?.sleeper?.(sid)?.slug ?? null,
      ppg: r2(ppg), gp: null, per_week: Math.round(ppg * 1000) / 1000,
      ros_ppg: r2(ppg), games_left: games, source: 'sleeper',
    });
  }
  return rows;
}

/** The weeks from `fromWeek` to the end of the regular season, read. A week
 *  that fails is skipped (and logged); with none at all this returns null. */
export async function sleeperBoard(season, fromWeek, log = () => {}, fetchImpl = fetch) {
  const from = Math.max(1, Math.min(LAST_REGULAR_WEEK, Number(fromWeek) || 1));
  const byWeek = {};
  for (let w = from; w <= LAST_REGULAR_WEEK; w++) {
    try { byWeek[w] = await sleeperWeek(season, w, fetchImpl); }
    catch (e) { log('projections sleeper', e.message); }
  }
  if (!Object.keys(byWeek).length) return null;
  return { byWeek, rates: rosRates(byWeek) };
}
