// Where Stathead's published files are read from (v0.742.0): stathead.app by
// default, STATHEAD_DATA to move the folder, STATHEAD_RAW for the old git-raw
// layout. Run from server/: `npx tsx test/stathead-data.mjs`.
import assert from 'node:assert/strict';
import { statheadDataUrl } from '../src/statheadData.js';

assert.equal(statheadDataUrl('player-crosswalk.json', {}), 'https://stathead.app/data/player-crosswalk.json');
assert.equal(statheadDataUrl('x.json', { STATHEAD_DATA: 'https://data.example.test/v1/' }), 'https://data.example.test/v1/x.json');
assert.equal(statheadDataUrl('x.json', { STATHEAD_RAW: 'https://raw.example.test/o/r', STATHEAD_REF: 'main' }), 'https://raw.example.test/o/r/main/public/data/x.json');
assert.equal(statheadDataUrl('x.json', { STATHEAD_RAW: 'https://raw.example.test/o/r' }), 'https://raw.example.test/o/r/claude/nfl-fantasy-workbench-6D1yd/public/data/x.json');
console.log('stathead data: ok');

// Never backwards: a file older than what Drip holds is refused; unknowns pass.
const { isOlder } = await import('../src/statheadData.js');
assert.equal(isOlder('2026-11-19T23:08:30+00:00', '2026-11-25T04:15:54.856+00:00'), true);
assert.equal(isOlder('2026-12-08T10:00:00Z', '2026-11-25T04:15:54Z'), false);
assert.equal(isOlder(null, '2026-11-25T04:15:54Z'), false);
assert.equal(isOlder('2026-11-19T00:00:00Z', null), false);
console.log('stathead never-backwards: ok');
