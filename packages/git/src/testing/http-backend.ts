import { execFile, spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface GitHttpServer {
  /** Base URL, e.g. `http://127.0.0.1:41234/`. Repositories are served at `<baseUrl><name>`. */
  baseUrl: string;
  /** `Authorization` header values received, in order. */
  authorizations: (string | undefined)[];
  close(): Promise<void>;
}

/**
 * Serves bare repositories under `root` over smart HTTP with `git http-backend`. When
 * `requiredToken` is set, requests must carry `Basic base64("x-access-token:<token>")`.
 */
export async function startGitHttpServer(
  root: string,
  requiredToken?: string,
): Promise<GitHttpServer> {
  const execPath = (await execFileAsync('git', ['--exec-path'])).stdout.trim();
  const backend = `${execPath}/git-http-backend`;
  const authorizations: (string | undefined)[] = [];
  const expected = requiredToken
    ? `basic ${Buffer.from(`x-access-token:${requiredToken}`).toString('base64')}`
    : undefined;

  const server: Server = createServer(async (req, res) => {
    req.on('error', onStreamError(req));
    res.on('error', onStreamError(res));
    try {
      authorizations.push(req.headers.authorization);
      if (expected && normalizeScheme(req.headers.authorization) !== expected) {
        send(res, 401, { 'WWW-Authenticate': 'Basic realm="git"' });
        return;
      }
      const body = await readBody(req);
      const url = new URL(req.url ?? '/', 'http://localhost');
      const cgi = spawn(backend, [], {
        env: {
          GIT_PROJECT_ROOT: root,
          GIT_HTTP_EXPORT_ALL: '1',
          GIT_CONFIG_NOSYSTEM: '1',
          REQUEST_METHOD: req.method ?? 'GET',
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          CONTENT_TYPE: req.headers['content-type'] ?? '',
          CONTENT_LENGTH: String(body.length),
          HTTP_CONTENT_ENCODING: String(req.headers['content-encoding'] ?? ''),
          HTTP_GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
          REMOTE_ADDR: '127.0.0.1',
        },
      });
      // A spawn failure (e.g. missing backend) surfaces as a stdout error, so the read below rejects.
      cgi.on('error', (err) => cgi.stdout.destroy(err));
      for (const stream of [cgi.stdin, cgi.stdout, cgi.stderr]) {
        stream.on('error', onStreamError(stream));
      }
      // The child may exit before reading stdin (EPIPE); the stream error listener above covers it.
      if (cgi.stdin.writable) cgi.stdin.end(body);
      const chunks: Buffer[] = [];
      for await (const chunk of cgi.stdout) chunks.push(chunk as Buffer);
      sendCgiResponse(Buffer.concat(chunks), res);
    } catch {
      // Reached when the request is cut short or the CGI fails; respond only if the client is still there.
      if (res.headersSent) res.destroy();
      else send(res, 500);
    }
  });

  // Every connection gets an error listener so a client reset cannot surface as an uncaught 'error'.
  server.on('connection', (socket: Socket) => {
    socket.on('error', onStreamError(socket));
  });
  server.on('clientError', (_err, socket) => {
    if (socket.writable && !socket.destroyed) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } else {
      socket.destroy();
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}/`,
    authorizations,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function sendCgiResponse(output: Buffer, res: ServerResponse): void {
  const split = output.indexOf('\r\n\r\n');
  const head = output.subarray(0, split).toString('utf8').split('\r\n');
  const headers: Record<string, string> = {};
  let status = 200;
  for (const line of head) {
    const colon = line.indexOf(':');
    const name = line.slice(0, colon);
    const value = line.slice(colon + 1).trim();
    if (name.toLowerCase() === 'status') status = Number.parseInt(value, 10);
    else headers[name] = value;
  }
  send(res, status, headers, output.subarray(split + 4));
}

/** Writes and ends the response only while its socket is still open and writable. */
function send(
  res: ServerResponse,
  status: number,
  headers?: Record<string, string>,
  body?: Buffer,
): void {
  const socket = res.socket;
  if (res.destroyed || res.writableEnded || !socket || socket.destroyed || !socket.writable) return;
  res.writeHead(status, headers).end(body);
}

/** Errors from a client that went away (EPIPE/ECONNRESET) are expected and ignored; others tear the stream down. */
function onStreamError(stream: { destroy(): void }): (err: Error) => void {
  return (err) => {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EPIPE' && code !== 'ECONNRESET') stream.destroy();
  };
}

/** The auth scheme is case-insensitive; git is configured to send `basic`, the credentials are not. */
function normalizeScheme(header: string | undefined): string | undefined {
  return header?.replace(/^\w+/, (scheme) => scheme.toLowerCase());
}
