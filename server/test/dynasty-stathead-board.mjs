// StatHead's published dynasty board → dyn_board rows, FantasyCalc filling gaps (v0.749.7).
import assert from 'node:assert/strict';
import { shRows, mergeBoards } from '../src/poll/dynasty.js';

const board = { generatedAt: '2026-12-27T09:16:16Z', players: [
  { playerID: 9221, playerName: 'Jahmyr Gibbs', position: 'RB', value: 10900, superflexValue: 9940 },
  { playerID: -202711, playerName: '2027 Early 1st', position: 'RDP', value: 4390, superflexValue: 5220 },
  { playerID: -202812, playerName: '2028 Mid 1st', position: 'RDP', value: 2220, superflexValue: 2550 },
  { playerID: -1, playerName: 'Not a pick', position: 'RDP', value: 10, superflexValue: 10 },
  { playerID: null, playerName: 'No id', position: 'WR', value: 100, superflexValue: 100 },
  { playerID: 9488, playerName: 'JSN', position: 'WR', value: null, superflexValue: 10260 },
] };
const idx = { sleeper: (id) => (id === '9221' ? { slug: 'jahmyr-gibbs' } : null) };
const rows = shRows(board, idx);
assert.equal(rows.length, 4);
assert.deepEqual(rows[0], { key: '9221', kind: 'player', sleeper_id: '9221', slug: 'jahmyr-gibbs', v1qb: 10900, vsf: 9940, source: 'stathead' });
assert.deepEqual(rows[1], { key: 'pick:2027 Early 1st', kind: 'pick', label: '2027 Early 1st', v1qb: 4390, vsf: 5220, source: 'stathead' });
assert.equal(rows[2].key, 'pick:2028 Mid 1st');
assert.deepEqual([rows[3].v1qb, rows[3].vsf], [null, 10260]);

const fc = [
  { key: '9221', kind: 'player', v1qb: 11750, source: 'fantasycalc' },
  { key: '12345', kind: 'player', v1qb: 900, source: 'fantasycalc' },
  { key: 'pick:2027 Early 1st', kind: 'pick', v1qb: 4000, source: 'fantasycalc' },
  { key: 'pick:2029 Mid 1st', kind: 'pick', v1qb: 2000, source: 'fantasycalc' },
];
const all = mergeBoards(rows, fc);
assert.equal(all.length, 6);
assert.equal(all.find((r) => r.key === '9221').source, 'stathead');
assert.equal(all.find((r) => r.key === 'pick:2027 Early 1st').v1qb, 4390);
assert.ok(all.some((r) => r.key === '12345') && all.some((r) => r.key === 'pick:2029 Mid 1st'));
console.log('dynasty stathead board: ok');
