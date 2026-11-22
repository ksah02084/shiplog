import { Socket } from 'node:net';
import { beforeEach, vi } from 'vitest';

// No test reaches the network (CONVENTIONS §11). This file is a `setupFiles` entry of both the
// `unit` and `integration` projects:
//  - global `fetch` is replaced by a stub that throws (clients receive an injected `fetch`);
//  - `net.Socket#connect` refuses any host other than localhost, which covers every other HTTP
//    client and `tls`. Localhost stays open for Postgres, Redis and the git http-backend.
//
// Opting out (for a manual run against the real service): set `ALLOW_NETWORK_TESTS=true` in the
// environment, or call `vi.stubEnv('ALLOW_NETWORK_TESTS', 'true')` in the test that needs it.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::']);
const OPT_OUT_VAR = 'ALLOW_NETWORK_TESTS';

const isAllowed = () => process.env[OPT_OUT_VAR] === 'true';

const realFetch = globalThis.fetch;

const blockedFetch: typeof fetch = (...args) => {
  if (isAllowed()) return realFetch(...args);
  throw new Error(`network access is not allowed in tests; inject a fake fetch (${OPT_OUT_VAR})`);
};

// Stubbed here as well as in `beforeEach`, because `vi.unstubAllGlobals()` in a test file would
// otherwise leave the real `fetch` behind.
vi.stubGlobal('fetch', blockedFetch);
beforeEach(() => {
  vi.stubGlobal('fetch', blockedFetch);
});

/** The target host of a `Socket#connect` call, or null for IPC paths and local defaults. */
function targetHost(args: unknown[]): string | null {
  const [first, second] = args;
  if (Array.isArray(first)) return targetHost(first);
  if (typeof first === 'object' && first !== null) {
    const { host, path } = first as { host?: string; path?: string };
    return path ? null : (host ?? null);
  }
  // `connect(port, host)`; a lone string is an IPC path.
  return typeof first === 'number' && typeof second === 'string' ? second : null;
}

const GUARD = Symbol.for('shiplog.network-guard');
const proto = Socket.prototype as typeof Socket.prototype & { [GUARD]?: true };
if (!proto[GUARD]) {
  proto[GUARD] = true;
  const connect = proto.connect as (this: Socket, ...args: unknown[]) => Socket;
  proto.connect = function guardedConnect(this: Socket, ...args: unknown[]): Socket {
    const host = targetHost(args);
    if (host !== null && !LOCAL_HOSTS.has(host.toLowerCase()) && !isAllowed()) {
      throw new Error(
        `connection to ${host} blocked: tests may only use localhost (${OPT_OUT_VAR})`,
      );
    }
    return connect.apply(this, args);
  } as typeof proto.connect;
}
