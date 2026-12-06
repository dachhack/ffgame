// The ESPN relay (v0.741.0, #1446): a 403 from ESPN switches ESPN GETs to the
// fantasy-proxy Edge Function, and its { ok, data } comes back as a plain
// Response. Run from server/: `npx tsx test/espn-relay.mjs`.
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'https://db.example.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';
const calls = [];
globalThis.fetch = async (input, init) => {
  const url = String(input);
  calls.push({ url, init });
  if (url.startsWith('https://site.api.espn.com/')) return new Response('denied', { status: 403 });
  if (url === 'https://db.example.test/functions/v1/fantasy-proxy') {
    const { url: target } = JSON.parse(init.body);
    if (target.includes('missing')) return new Response(JSON.stringify({ ok: false, error: 'Upstream 404' }), { status: 502 });
    return new Response(JSON.stringify({ ok: true, data: { events: [{ id: '401873096' }], target } }), { status: 200 });
  }
  return new Response('{"other":true}', { status: 200 });
};
const { relayable } = await import('../src/espnRelay.js');

assert.equal(relayable('https://site.api.espn.com/apis/x'), true);
assert.equal(relayable('https://api.sleeper.app/v1/state/nfl'), false);
assert.equal(relayable('https://site.api.espn.com/apis/x', { method: 'POST', body: '{}' }), false);

// First ESPN call: direct 403, then the relay — the caller sees ESPN's JSON.
const sb = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=2026&seasontype=2&week=13';
const r = await fetch(sb);
assert.equal(r.ok, true);
assert.equal((await r.json()).events[0].id, '401873096');
assert.deepEqual(calls.map((c) => c.url), [sb, 'https://db.example.test/functions/v1/fantasy-proxy']);
assert.equal(calls[1].init.headers.apikey, 'test-key');

// Inside the window: straight to the relay, no direct attempt.
calls.length = 0;
await fetch('https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=1');
assert.deepEqual(calls.map((c) => new URL(c.url).hostname), ['db.example.test']);

// An upstream failure stays a failure (r.ok false), not a fake 200.
const miss = await fetch('https://site.api.espn.com/missing');
assert.equal(miss.ok, false);

// Other hosts are untouched.
calls.length = 0;
assert.deepEqual(await (await fetch('https://api.sleeper.app/v1/state/nfl')).json(), { other: true });
assert.deepEqual(calls.map((c) => c.url), ['https://api.sleeper.app/v1/state/nfl']);
console.log('espn relay: ok');
