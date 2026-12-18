// Sleeper's projections while StatHead is frozen (v0.748.0). Run from server/:
// `npx tsx test/sleeper-proj.mjs`.
import assert from 'node:assert/strict';
import { rosRates, sleeperWeekRows, sleeperSeasonRows, sleeperBoard } from '../src/poll/sleeperProj.js';

const row = (id, pts, opp = 'PHI') => ({ player_id: id, opponent: opp, stats: pts == null ? {} : { pts_ppr: pts } });
const byWeek = {
  15: [row('9488', 24), row('LAR', 8, 'SEA'), row('7', 0), row('8', null)],
  16: [row('9488', 16, 'DAL'), row('7', 0)],          // LAR on bye
  17: [row('9488', 20, 'NYG'), row('LAR', 6, 'SF')],
};
const rates = rosRates(byWeek);
assert.deepEqual(rates.get('9488'), { ppg: 20, games: 3 });
assert.deepEqual(rates.get('LAR'), { ppg: 7, games: 2 });   // the bye is not a zero
assert.equal(rates.has('7'), false);                          // projected at nothing: left out
assert.equal(rates.has('8'), false);                          // no number: left out

const wk = sleeperWeekRows(byWeek[15], rates);
assert.deepEqual(wk.find((r) => r.key === '9488'), { key: '9488', source: 'sleeper', pts: 24, mult: 1.2, opp: 'PHI', home: null, status: null });
assert.equal(wk.find((r) => r.key === '7').mult, null);       // no rate to scale: points only
assert.equal(wk.some((r) => r.key === '8'), false);
console.log('sleeper week rows: ok');

const idx = { sleeper: (sid) => (sid === '9488' ? { slug: 'jaxon-smith-njigba' } : null) };
const season = sleeperSeasonRows(rates, idx);
assert.deepEqual(season.find((r) => r.sleeper_id === '9488'),
  { sleeper_id: '9488', slug: 'jaxon-smith-njigba', ppg: 20, gp: null, per_week: 20, ros_ppg: 20, games_left: 3, source: 'sleeper' });
console.log('sleeper season rows: ok');

// A week that fails is skipped; the rest still make the board.
const fake = async (url) => {
  const w = Number(url.match(/nfl\/2099\/(\d+)\?/)[1]);
  if (w === 17) return { ok: false, status: 500 };
  return { ok: true, json: async () => [row('9488', w)] };
};
const logs = [];
const b = await sleeperBoard('2099', 16, (...a) => logs.push(a.join(' ')), fake);
assert.deepEqual(Object.keys(b.byWeek).map(Number), [16, 18]);
assert.equal(b.rates.get('9488').ppg, 17);
assert.ok(logs.some((l) => l.includes('week 17')));
console.log('sleeper board: ok');
