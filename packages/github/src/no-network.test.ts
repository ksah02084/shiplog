import { type AddressInfo, connect, createServer } from 'node:net';
import { describe, expect, test, vi } from 'vitest';

// Covers the guard installed by the root `vitest.setup.ts`.
describe('network guard', () => {
  test('global fetch is blocked', () => {
    expect(() => fetch('https://api.github.com')).toThrow(/network access is not allowed/);
  });

  test('a socket to a remote host is refused', () => {
    expect(() => connect({ host: 'api.github.com', port: 443 })).toThrow(/blocked/);
    expect(() => connect(443, 'example.com')).toThrow(/blocked/);
  });

  test('localhost stays reachable', async () => {
    const server = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise<void>((resolve, reject) => {
      const socket = connect({ host: 'localhost', port }, () => {
        socket.destroy();
        resolve();
      });
      socket.on('error', reject);
    });
    await new Promise((resolve) => server.close(resolve));
  });

  test('ALLOW_NETWORK_TESTS opts out', () => {
    vi.stubEnv('ALLOW_NETWORK_TESTS', 'true');
    // 192.0.2.0/24 is reserved for documentation; the socket is destroyed before any packet leaves.
    const socket = connect({ host: '192.0.2.1', port: 9 });
    socket.on('error', () => undefined);
    socket.destroy();
    vi.unstubAllEnvs();
  });
});
