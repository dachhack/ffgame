// EVERY OUTSIDE CALL ENDS (v0.749.2). The tick is non-reentrant: while one
// runs, every firing is skipped. So one await that never settles — a socket
// a host stops answering without closing — freezes the whole worker: no
// locks, no finals, no bracket advance, no projections. It happened in week
// 13 (#1446) and again from Dec 21, when week 15 never closed and Turf
// Warriors sat on WK 15 · LIVE for three days.
//
// Wrapped once, at boot, before the ESPN relay (so the relay's own calls are
// covered too): a fetch with no signal of its own gets one that aborts after
// FETCH_TIMEOUT_MS. A caller that passes its own signal keeps it.
const MS = Number(process.env.FETCH_TIMEOUT_MS || 120_000);

export function installFetchTimeout() {
  if (globalThis.__fetchTimeout) return;
  globalThis.__fetchTimeout = true;
  const raw = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init) => {
    if (init?.signal || (input && typeof input === 'object' && 'signal' in input && input.signal)) return raw(input, init);
    return raw(input, { ...(init ?? {}), signal: AbortSignal.timeout(MS) });
  };
}
installFetchTimeout();
