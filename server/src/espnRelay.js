// THE ESPN RELAY (v0.741.0, #1446). From Dec 1, ESPN answered every request
// from the Fly worker with 403 — in iad and, after a move, in ord too — while
// the same URLs answered 200 from elsewhere. The NFL tick's first call is the
// scoreboard, so week 13 never locked a matchup or stored a play.
//
// This wraps the process's fetch once, at boot: a GET to one of ESPN's public
// JSON hosts goes direct as before, and when ESPN refuses it (403) the worker
// switches to the fantasy-proxy Edge Function for RELAY_MS, then tries direct
// again. Every module keeps calling fetch(url) unchanged; the relay hands back
// an ordinary Response, so r.ok / r.json() read the same.
import { config } from './config.js';

const RELAYED = new Set([
  'site.api.espn.com',
  'site.web.api.espn.com',
  'sports.core.api.espn.com',
  'content.core.api.espn.com',
]);
const RELAY_MS = 30 * 60e3;

let relayUntil = 0;
let relayed = 0;

const relayUrl = () => (config.supabaseUrl ? `${config.supabaseUrl.replace(/\/$/, '')}/functions/v1/fantasy-proxy` : null);

/** Is this call one the relay may carry: a plain GET to an ESPN JSON host. */
export function relayable(input, init) {
  if (init?.method && String(init.method).toUpperCase() !== 'GET') return false;
  if (init?.body != null) return false;
  let u;
  try { u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url); } catch { return false; }
  return u.protocol === 'https:' && RELAYED.has(u.hostname);
}

/** The proxy answers { ok, data } (or { ok:false, error }, 502 on an upstream
 *  failure); turn that back into the Response ESPN would have sent. */
export async function viaRelay(url, rawFetch) {
  const r = await rawFetch(relayUrl(), {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: config.supabaseServiceKey, authorization: `Bearer ${config.supabaseServiceKey}` },
    body: JSON.stringify({ url }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await r.json().catch(() => null);
  if (body?.ok) return new Response(JSON.stringify(body.data), { status: 200, headers: { 'content-type': 'application/json' } });
  const status = r.ok ? 502 : r.status;
  return new Response(JSON.stringify({ error: body?.error ?? `relay ${r.status}` }), { status, headers: { 'content-type': 'application/json' } });
}

export function installEspnRelay(log = console.log) {
  if (globalThis.__espnRelay) return;
  const rawFetch = globalThis.fetch.bind(globalThis);
  globalThis.__espnRelay = true;
  globalThis.fetch = async (input, init) => {
    if (!relayUrl() || !relayable(input, init)) return rawFetch(input, init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (Date.now() < relayUntil) { relayed++; return viaRelay(url, rawFetch); }
    const r = await rawFetch(input, init);
    if (r.status !== 403) return r;
    relayUntil = Date.now() + RELAY_MS;
    log(new Date().toISOString(), `espn relay: ESPN answered 403 direct — relaying ESPN calls through fantasy-proxy for ${RELAY_MS / 60e3}m (${relayed} relayed so far)`);
    relayed++;
    return viaRelay(url, rawFetch);
  };
}

installEspnRelay();
