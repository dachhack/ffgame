// WHERE STATHEAD'S PUBLISHED FILES LIVE (v0.742.0).
//
// The NFL boards (weekly projections, ADP, KTC + rescale, the player crosswalk,
// the devy board) were read from raw.githubusercontent.com and GitHub Pages
// until GitHub disabled the stathead repository (Dec 2026). stathead.app,
// on Cloudflare, publishes the same files at /data/<name>, so that is the
// default now and nothing here depends on GitHub.
//
//   STATHEAD_DATA  the folder that holds the files (default https://stathead.app/data)
//   STATHEAD_RAW   legacy: a git-raw host; the file is then read at
//                  <STATHEAD_RAW>/<STATHEAD_REF>/public/data/<name>, as before
const DEFAULT_DATA = 'https://stathead.app/data';
const LEGACY_REF = 'claude/nfl-fantasy-workbench-6D1yd';

/** The URL of one published Stathead data file. */
export function statheadDataUrl(name, env = process.env) {
  if (env.STATHEAD_RAW) {
    return `${env.STATHEAD_RAW.replace(/\/$/, '')}/${env.STATHEAD_REF || LEGACY_REF}/public/data/${name}`;
  }
  return `${(env.STATHEAD_DATA || DEFAULT_DATA).replace(/\/$/, '')}/${name}`;
}

/** PURE: is a file built at `fileStamp` older than what Drip already holds
 *  (`heldStamp`)? Unknown stamps on either side never block a write. */
export function isOlder(fileStamp, heldStamp) {
  const f = Date.parse(fileStamp ?? ''), h = Date.parse(heldStamp ?? '');
  return Number.isFinite(f) && Number.isFinite(h) && f < h;
}

/** NEVER BACKWARDS (v0.742.0). stathead.app's copies were last built Nov 19
 *  while Drip held ADP from Nov 23 and projections from Nov 25 (the last the
 *  GitHub branch served). A reader asks this before writing and skips a file
 *  older than the newest row it holds, so a stale host can pause the boards
 *  but never roll them back. `col` is the table's stamp column. */
export async function olderThanHeld(table, fileStamp, col = 'fetched_at') {
  if (!Number.isFinite(Date.parse(fileStamp ?? ''))) return null;
  const { db } = await import('./supabase.js');
  const { data, error } = await db().from(table).select(col).order(col, { ascending: false, nullsFirst: false }).limit(1);
  if (error || !data?.length) return null;
  const held = data[0][col];
  return isOlder(fileStamp, held) ? held : null;
}
