// Internal transport for listeners allocated by the owned fixture.
import {request as localRequest, validateHeaderName, validateHeaderValue, type ClientRequest} from 'node:http';
import {cloneJson} from './json.js';
import type {JsonValue, LoopbackRequest, Outcome} from './types.js';

export const HOST = '127.0.0.1';
export const CORRELATION = 'x-tenant-roulette-local-correlation';
const MAX_BODY = 65_536;
export const MAX_HEADERS = 16_384;
const MAX_PATH = 4_096;
export const IO_TIMEOUT = 30_000;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const RESERVED = new Set([
  CORRELATION, 'host', 'content-length', 'transfer-encoding', 'connection',
  'content-encoding', 'content-type', 'expect', 'upgrade', 'trailer', 'te',
  'keep-alive', 'proxy-authorization', 'proxy-connection',
]);

export class LoopbackFixtureError extends Error {}

export function fixtureError(reason: string): LoopbackFixtureError {
  // Only call with fixed adapter diagnostics; input, values and nonce stay private.
  return new LoopbackFixtureError(`Loopback fixture: ${reason}`);
}

export function prepare(route: LoopbackRequest): {
  method: string; path: string; headers: Record<string, string>; payload: string | undefined;
} {
  const { method, path } = route;
  if (!METHODS.has(method) || typeof path !== 'string' || !path.startsWith('/') ||
      path.startsWith('//') || path.length > MAX_PATH || /[\\#\x00-\x20\x7f-\uffff]/u.test(path)) {
    throw fixtureError('only local origin-form paths and supported methods are allowed');
  }
  if (route.headers === null || typeof route.headers !== 'object' ||
      (Object.getPrototypeOf(route.headers) !== Object.prototype &&
       Object.getPrototypeOf(route.headers) !== null)) {
    throw fixtureError('headers must be a plain record');
  }
  const headers: Record<string, string> = Object.create(null) as Record<string, string>;
  let headerBytes = 0;
  for (const [key, value] of Object.entries(route.headers)) {
    const name = key.toLowerCase();
    if (RESERVED.has(name) || Object.hasOwn(headers, name) || typeof value !== 'string') {
      throw fixtureError('reserved, duplicate, or non-string header');
    }
    try {
      validateHeaderName(key);
      validateHeaderValue(key, value);
    } catch {
      throw fixtureError('invalid HTTP header');
    }
    headerBytes += Buffer.byteLength(key) + Buffer.byteLength(value) + 4;
    if (headerBytes > MAX_HEADERS / 2) throw fixtureError('request headers are too large');
    headers[name] = value;
  }
  if (method === 'GET' && route.body !== null) throw fixtureError('GET requires a null body');
  let payload: string | undefined;
  if (method !== 'GET') {
    try {
      payload = JSON.stringify(cloneJson(route.body, { maxBytes: MAX_BODY }));
      if (Buffer.byteLength(payload) > MAX_BODY) throw fixtureError('request body is too large');
    } catch {
      throw fixtureError('invalid or oversized JSON body');
    }
    headers['content-length'] = String(Buffer.byteLength(payload));
    headers['content-type'] = 'application/json';
  }
  return { method, path, headers, payload };
}

export function sendLoopbackRequest(port: number, plan: ReturnType<typeof prepare>,
    requests: Set<ClientRequest>, signal: AbortSignal, cancellation: AbortSignal, nonce?: string): Promise<Outcome> {
  return new Promise<Outcome>((resolve, reject) => {
    const req = localRequest({
      protocol: 'http:', hostname: HOST, port, family: 4, agent: false,
      path: plan.path, method: plan.method, timeout: IO_TIMEOUT, signal,
      maxHeaderSize: MAX_HEADERS,
      headers: { ...plan.headers, ...(nonce === undefined ? {} : { [CORRELATION]: nonce }), connection: 'close' },
    }, response => {
      const fail = (reason: string) => {
        reject(fixtureError(reason));
        response.destroy();
        req.destroy();
      };
      response.on('error', () => reject(fixtureError('response stream failed')));
      response.on('aborted', () => reject(fixtureError('local response was incomplete')));
      const status = response.statusCode ?? 0;
      const kind = status >= 200 && status < 300 ? 'allowed'
        : status === 401 || status === 403 ? 'denied' : null;
      if (kind === null) { fail('unexpected local response status'); return; }
      if (response.headers['content-encoding'] !== undefined) {
        fail('encoded responses are not supported'); return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      response.on('data', (value: Buffer) => {
        bytes += value.byteLength;
        if (bytes > MAX_BODY) { fail('response body is too large'); return; }
        chunks.push(value);
      });
      response.on('end', () => {
        try {
          if (!response.complete) { fail('local response was incomplete'); return; }
          const body = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
          const parsed: unknown = JSON.parse(body);
          const data: JsonValue = cloneJson(parsed, { maxBytes: MAX_BODY });
          resolve({ kind, code: String(status), data });
        } catch {
          fail('invalid or missing JSON response');
        }
      });
    });
    requests.add(req);
    req.once('close', () => requests.delete(req));
    req.once('error', () => reject(fixtureError(cancellation.aborted
      ? 'operation cancelled' : 'local request failed')));
    req.once('timeout', () => req.destroy(fixtureError('local request timed out')));
    req.end(plan.payload);
  });
}
