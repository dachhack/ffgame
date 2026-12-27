// THE ADP BOARD, REFRESHED BY THE WORKER (0334).
//
// Founder, reading the first rebake since August: "these look like post week
// one ADPs?" — then: "automate the weekly ADP refresh in the worker." This is
// that, and the honest scope of it.
//
// WHAT THIS IS NOT. It does not rebake `adp2026.ts`. The consensus blend that
// file holds (FantasyPros + Sleeper + FFC, freshness-weighted) is computed
// inside StatHead's MCP tool and published nowhere, so no worker can fetch it;
// pretending otherwise would mean re-implementing somebody else's model and
// quietly disagreeing with it. The bake stays the fallback and stays a
// deliberate, reviewed act.
//
// WHAT IT IS. One of that blend's inputs IS published, daily, keyed by sleeper
// id: `sleeper-adp-<season>.json` — Sleeper's own draft rooms. It is a real
// market, it is the market closest to this app's own pool, and it carries a
// separate number for each FORMAT: ppr, half, standard, 2QB and dynasty.
//
// The format is the part worth having. Until now a superflex league read a
// 1QB ADP off the bake, because a bake has one column; `_league_adp_format`
// now hands each league the market it actually plays.
//
// ID-FIRST, like everything else here: rows carry `sleeper_id` and the slug is
// resolved through the worker's player index. A row we cannot place is written
// with a null slug rather than guessed at by name — the board is keyed by the
// source's id, so the next index refresh can still claim it.
import { db } from '../supabase.js';
import { statheadDataUrl, olderThanHeld } from '../statheadData.js';

const adpUrl = (season) => statheadDataUrl(`sleeper-adp-${season}.json`);

/** The feed's rows in the shape upsert_adp_board wants. A player with no
 *  redraft price at all is skipped — the dynasty-only rows are 2,000 of the
 *  2,877 and none of them is a draft board. */
export function adpRows(feed, playerIndex) {
  const rows = [];
  for (const p of feed?.players ?? []) {
    const sid = p?.sleeper_id;
    if (!sid) continue;
    const ppr = Number(p.adp_ppr);
    const half = Number(p.adp_half_ppr);
    const std = Number(p.adp_std);
    const sf = Number(p.adp_2qb);
    const dyn = Number(p.adp_dynasty_ppr);
    // 999 is Sleeper's "not priced" (its projections feed, v0.749.8).
    const ok = (v) => Number.isFinite(v) && v > 0 && v < 999;
    const num = (v) => (ok(v) ? Math.round(v * 10) / 10 : null);
    if (![ppr, half, std, sf].some(ok)) continue;
    rows.push({
      sleeper_id: String(sid),
      slug: playerIndex?.sleeper(String(sid))?.slug ?? null,
      adp_ppr: num(ppr), adp_half: num(half), adp_std: num(std),
      adp_2qb: num(sf), adp_dyn: num(dyn),
      source: feed?.source ?? 'sleeper',
    });
  }
  return rows;
}

// DAILY, not weekly. The ask was "the weekly refresh" — the thing a person was
// doing by hand — and the source rebuilds daily, so polling weekly would ship
// a number staler than the one available. One 320KB fetch a day is cheaper
// than remembering.
const EVERY_MS = Number(process.env.ADP_POLL_MS || 86400000);

// ── SLEEPER DIRECT, WHILE STATHEAD PUBLISHES NO ADP FILE (v0.749.8) ──────
// `sleeper-adp-<season>.json` is gone from stathead.app (404 since late
// November), so the board froze. Sleeper's own season projections carry the
// same draft-room numbers under the same names (adp_ppr, adp_half_ppr,
// adp_std, adp_2qb, adp_dynasty_ppr; 999 = not priced), keyed by sleeper id.
// Used only when the StatHead file can't be fetched. When StatHead publishes
// its own ADP board, read it ahead of both.
const SLEEPER_ADP_URL = (season) => `https://api.sleeper.app/projections/nfl/${season}?season_type=regular${['QB', 'RB', 'WR', 'TE', 'K', 'DEF'].map((p) => `&position[]=${p}`).join('')}`;
/** PURE. Sleeper's season projection rows → the feed shape adpRows reads. */
export function sleeperAdpFeed(list, fetchedAt = new Date().toISOString()) {
  return {
    fetchedAt, source: 'sleeper', direct: true,
    players: (Array.isArray(list) ? list : []).map((r) => ({ sleeper_id: r?.player_id, ...(r?.stats ?? {}) })),
  };
}
async function sleeperFeed(season) {
  const res = await fetch(SLEEPER_ADP_URL(season), { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`sleeper projections ${res.status}`);
  return sleeperAdpFeed(await res.json());
}
const CHUNK = 900;
let last = 0;

export async function sweepAdp(season, playerIndex, log = () => {}) {
  if (Date.now() - last < EVERY_MS) return { rows: 0 };
  last = Date.now();
  let feed;
  try {
    const res = await fetch(adpUrl(season), { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`adp board ${res.status}`);
    feed = await res.json();
  } catch (e) {
    try {
      feed = await sleeperFeed(season);
      log(`adp: StatHead file unavailable (${e.message}) — reading Sleeper's own ADP`);
    } catch (e2) { log('adp', e.message, '·', e2.message); return { rows: 0, error: `${e.message}; ${e2.message}` }; }
  }

  // never backwards (v0.742.0) — StatHead's file only; Sleeper's read is stamped now.
  const held = feed.direct ? null : await olderThanHeld('adp_board', feed?.fetchedAt);
  if (held) return { rows: 0, skipped: `board ${feed.fetchedAt} is older than the one held (${held})` };
  const rows = adpRows(feed, playerIndex);
  if (!rows.length) return { rows: 0, skipped: 'nothing priced' };
  let wrote = 0;
  for (let i = 0; i < rows.length; i += CHUNK) {
    const { data, error } = await db().rpc('upsert_adp_board', {
      p_rows: rows.slice(i, i + CHUNK),
      p_fetched_at: feed.fetchedAt ?? null,
      // Prune on the LAST chunk only — see the migration: pruning earlier
      // would delete the players the next chunk is about to write.
      p_prune: i + CHUNK >= rows.length,
    });
    if (error) { log('adp upsert', error.message); return { rows: wrote, error: error.message }; }
    wrote += Number(data?.rows ?? 0);
  }
  const placed = rows.filter((r) => r.slug).length;
  return { rows: wrote, priced: rows.length, placed, fetchedAt: feed.fetchedAt ?? null, source: feed.source ?? 'sleeper' };
}
