// Every outside call ends (v0.749.2). Run from server/: `npx tsx test/fetch-timeout.mjs`.
import assert from 'node:assert/strict';
import http from 'node:http';
process.env.FETCH_TIMEOUT_MS = '300';
await import('../src/fetchTimeout.js');
const srv = http.createServer(() => {});           // accepts, never answers
await new Promise((r) => srv.listen(0, r));
const url = `http://127.0.0.1:${srv.address().port}/`;
const t0 = Date.now();
await assert.rejects(fetch(url), /abort|timeout/i);
assert.ok(Date.now() - t0 < 3000, 'gave up on its own');
// A caller's own signal is kept (here: longer than the default, aborted by hand).
const ac = new AbortController();
const p = fetch(url, { signal: ac.signal });
setTimeout(() => ac.abort(), 600);
const t1 = Date.now();
await assert.rejects(p);
assert.ok(Date.now() - t1 >= 550, 'the caller\'s signal, not the default');
srv.close(); srv.closeAllConnections?.();
console.log('fetch timeout: ok');
