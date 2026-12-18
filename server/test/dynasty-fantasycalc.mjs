// FantasyCalc's board while StatHead is dark (v0.749.0). Run from server/:
// `npx tsx test/dynasty-fantasycalc.mjs`.
import assert from 'node:assert/strict';
import { fcPickLabels, fcRows, statheadBoardStale } from '../src/poll/dynasty.js';

assert.deepEqual(fcPickLabels('2027 1st (Early)'), ['2027 Early 1st']);
assert.deepEqual(fcPickLabels('2027 3rd (Mid)'), ['2027 Mid 3rd']);
assert.deepEqual(fcPickLabels('2028 1st'), ['2028 Early 1st', '2028 Mid 1st', '2028 Late 1st']);   // untiered year: every tier
assert.deepEqual(fcPickLabels('2027 1st', new Set(['2027 1st'])), []);                              // the year comes tiered too
assert.deepEqual(fcPickLabels('Jahmyr Gibbs'), []);
console.log('fantasycalc pick labels: ok');

const one = [
  { player: { name: 'Jahmyr Gibbs', sleeperId: '9221', position: 'RB' }, value: 11715.4 },
  { player: { name: '2027 1st (Early)', position: 'PICK' }, value: 4868 },
  { player: { name: '2027 1st', position: 'PICK' }, value: 2728 },
  { player: { name: '2028 1st', position: 'PICK' }, value: 2234 },
  { player: { name: 'No Id', position: 'WR' }, value: 900 },
];
const sf = [
  { player: { name: 'Jahmyr Gibbs', sleeperId: '9221', position: 'RB' }, value: 10500 },
  { player: { name: 'Josh Allen', sleeperId: '4984', position: 'QB' }, value: 9800 },
];
const idx = { sleeper: (sid) => ({ '9221': { slug: 'jahmyr-gibbs' } })[sid] ?? null };
const rows = fcRows(one, sf, idx);
assert.deepEqual(rows.find((r) => r.key === '9221'),
  { key: '9221', kind: 'player', sleeper_id: '9221', slug: 'jahmyr-gibbs', v1qb: 11715, vsf: 10500, source: 'fantasycalc' });
assert.deepEqual(rows.find((r) => r.key === '4984'),
  { key: '4984', kind: 'player', sleeper_id: '4984', slug: null, v1qb: null, vsf: 9800, source: 'fantasycalc' });
assert.deepEqual(rows.find((r) => r.kind === 'pick'),
  { key: 'pick:2027 Early 1st', kind: 'pick', label: '2027 Early 1st', v1qb: 4868, vsf: null, source: 'fantasycalc' });
assert.deepEqual(rows.filter((r) => r.label?.startsWith('2028')).map((r) => [r.label, r.v1qb]),
  [['2028 Early 1st', 2234], ['2028 Mid 1st', 2234], ['2028 Late 1st', 2234]]);
assert.equal(rows.length, 6);                          // no-id player and 2027's untiered 1st left out
console.log('fantasycalc rows: ok');

// A StatHead build more than eight days old is not put back on the board.
const now = Date.parse('2026-12-18T01:00:00Z');
assert.equal(statheadBoardStale('2026-11-18T18:54:19.453Z', now), true);
assert.equal(statheadBoardStale('2026-12-15T00:00:00Z', now), false);
assert.equal(statheadBoardStale(null, now), false);
console.log('stathead board staleness: ok');
