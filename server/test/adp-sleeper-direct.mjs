// Sleeper's own ADP from its season projections, while StatHead publishes no ADP file (v0.749.8).
import assert from 'node:assert/strict';
import { adpRows, sleeperAdpFeed } from '../src/poll/adp.js';

const feed = sleeperAdpFeed([
  { player_id: '9221', stats: { adp_ppr: 1.4, adp_half_ppr: 1.4, adp_std: 2.7, adp_2qb: 1.8, adp_dynasty_ppr: 1.1, pts_ppr: 300 } },
  { player_id: '1', stats: { adp_ppr: 999, adp_half_ppr: 999, adp_std: 999, adp_2qb: 999, adp_dynasty_ppr: 4 } },
  { player_id: '2', stats: { adp_ppr: 150.04, adp_2qb: 999 } },
  { stats: { adp_ppr: 3 } },
], '2026-12-27T00:00:00Z');
assert.equal(feed.source, 'sleeper');
const rows = adpRows(feed, { sleeper: (id) => (id === '9221' ? { slug: 'jahmyr-gibbs' } : null) });
assert.equal(rows.length, 2);
assert.deepEqual(rows[0], { sleeper_id: '9221', slug: 'jahmyr-gibbs', adp_ppr: 1.4, adp_half: 1.4, adp_std: 2.7, adp_2qb: 1.8, adp_dyn: 1.1, source: 'sleeper' });
assert.deepEqual([rows[1].adp_ppr, rows[1].adp_2qb, rows[1].adp_half], [150, null, null]);
console.log('adp sleeper direct: ok');
