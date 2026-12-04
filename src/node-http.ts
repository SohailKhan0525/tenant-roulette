import {createDeadline} from './deadline.js';
import { randomUUID } from 'node:crypto';
import {
  createServer, request as localRequest, validateHeaderName, validateHeaderValue,
  type IncomingMessage, type ServerResponse,
} from 'node:http';
import { addAbortListener } from 'node:events';
import type { Socket } from 'node:net';

import { cloneJson } from './json.js';
import type {
  Authority, Fixture, Invocation, JsonValue, LoopbackHttpFixtureOptions, LoopbackRequest,
  OperationContext, Outcome,
} from './types.js';
export type { LoopbackHttpFixtureOptions, LoopbackRequest } from './types.js';

const HOST = '127.0.0.1';
const CORRELATION = 'x-tenant-roulette-local-correlation';
const MAX_BODY = 65_536;
const MAX_HEADERS = 16_384;
const MAX_PATH = 4_096;
const MAX_IN_FLIGHT = 128;
const IO_TIMEOUT = 30_000;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const RESERVED = new Set([
  CORRELATION, 'host', 'content-length', 'transfer-encoding', 'connection',
  'content-encoding', 'content-type', 'expect', 'upgrade', 'trailer', 'te',
  'keep-alive', 'proxy-authorization', 'proxy-connection',
]);

class LoopbackFixtureError extends Error {}

function fixtureError(reason: string): LoopbackFixtureError {
  // Only call with fixed adapter diagnostics; input, values and nonce stay private.
  return new LoopbackFixtureError(`Loopback fixture: ${reason}`);
}

function prepare(route: LoopbackRequest): {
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

function extractCorrelation(req: IncomingMessage): string | undefined {
  const values: string[] = [];
  // Node lazily reads rawHeaders using the parser's original header count.
  // Materialize both public caches first, then remove correlation from every view.
  const { headers, headersDistinct } = req;
  for (let i = req.rawHeaders.length - 2; i >= 0; i -= 2) {
    if (req.rawHeaders[i]?.toLowerCase() === CORRELATION) {
      const candidate = req.rawHeaders[i + 1];
      if (candidate !== undefined) values.push(candidate);
      req.rawHeaders.splice(i, 2);
    }
  }
  delete headers[CORRELATION];
  delete headersDistinct[CORRELATION];
  return values.length === 1 ? values[0] : undefined;
}

function abortable<T>(value: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(fixtureError('operation cancelled'));
    const cleanup = addAbortListener(signal, abort);
    if (signal.aborted) abort();
    // Attach handlers even for a previously aborted signal, to observe late rejections.
    void value.then(resolve, reject).finally(() => cleanup[Symbol.dispose]());
  });
}

type Pending = {
  context: OperationContext; method: string; path: string; claimed: boolean;
  observed: Promise<void>; finishObservation: () => void;
};

export async function createLoopbackHttpFixture(options: LoopbackHttpFixtureOptions): Promise<Fixture> {
  const adapter = Object.freeze({ ...options.adapter });
  const pending = new Map<string, Pending>();
  const sockets = new Set<Socket>();
  const requests = new Set<ReturnType<typeof localRequest>>();
  const handlers = new Set<Promise<void>>();
  let closing = false;
  let draining = false;
  let failedHandler = false;
  let disposal: Promise<void> | undefined;

  const readInitialState = options.state.readInitialState.bind(options.state);
  const drainState = options.state.drain.bind(options.state);
  const disposeState = options.state.dispose.bind(options.state);
  const observeIngress = options.observeIngress;
  const handle = options.handler;
  const route = options.route;
  const server = createServer({
    maxHeaderSize: MAX_HEADERS,
    headersTimeout: IO_TIMEOUT,
    requestTimeout: IO_TIMEOUT,
    connectionsCheckingInterval: 1_000,
  }, (req, response) => {
    const nonce = extractCorrelation(req);
    const entry = nonce === undefined ? undefined : pending.get(nonce);
    if (closing || entry === undefined || entry.claimed ||
        req.socket.remoteAddress !== HOST || req.method !== entry.method || req.url !== entry.path) {
      response.writeHead(400, { connection: 'close' }).end();
      return;
    }
    entry.claimed = true;
    response.shouldKeepAlive = false;
    response.on('error', () => response.destroy());
    req.on('error', () => response.destroy());

    // Observe on the same incoming transport without awaiting or wrapping the subject.
    // Failures in an independent observer become unknown ingress instead of affecting app flow.
    const record = (value: Authority): void => {
      try { entry.context.recordIngress(value); } catch { /* Passive observer may not interrupt the subject. */ }
    };
    const unknown = (): void => record({ kind: 'unknown', reason: 'loopback ingress observer failed' });
    try {
      const observed = observeIngress(req);
      if (observed !== null && typeof observed === 'object' &&
          'then' in observed && typeof observed.then === 'function') {
        void Promise.resolve(observed).then(record, unknown).finally(entry.finishObservation);
      } else {
        record(observed as Authority);
        entry.finishObservation();
      }
    } catch {
      unknown();
      entry.finishObservation();
    }
    const failHandler = (): void => {
      failedHandler = true;
      response.destroy();
    };
    let completed: Promise<void>;
    try {
      completed = Promise.resolve(handle(req, response, entry.context)).then(() => {
        if (!response.writableEnded) failHandler();
      }, failHandler);
    } catch {
      failHandler();
      completed = Promise.resolve();
    }
    const work = Promise.all([completed, entry.observed]).then(() => undefined);
    handlers.add(work);
    void work.then(() => handlers.delete(work), () => handlers.delete(work));
  });
  server.maxConnections = MAX_IN_FLIGHT;
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  server.on('upgrade', (_request, socket) => socket.destroy());
  server.on('connect', (_request, socket) => socket.destroy());
  server.setTimeout(IO_TIMEOUT, socket => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    const listener = (): void => reject(fixtureError('could not open a local listener'));
    server.once('error', listener);
    server.listen({ host: HOST, port: 0, exclusive: true }, () => {
      server.removeListener('error', listener);
      server.on('error', () => {
        for (const request of requests) request.destroy(fixtureError('local listener failed'));
      });
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string' || address.address !== HOST) {
    server.close();
    throw fixtureError('unexpected listener address');
  }
  const port = address.port;

  async function invoke(invocation: Invocation, context: OperationContext): Promise<Outcome> {
    if (closing || draining) throw fixtureError('fixture is not accepting operations');
    if (context.signal.aborted) throw fixtureError('operation cancelled');
    if (pending.size >= MAX_IN_FLIGHT || handlers.size >= MAX_IN_FLIGHT) throw fixtureError('too many concurrent requests');

    let plan: ReturnType<typeof prepare>;
    try {
      plan = prepare(route(invocation));
    } catch (error) {
      if (error instanceof LoopbackFixtureError) throw error;
      throw fixtureError('route callback failed');
    }
    const nonce = randomUUID();
    let finishObservation!: () => void;
    const observed = new Promise<void>(resolve => { finishObservation = resolve; });
    const entry: Pending = {
      context, method: plan.method, path: plan.path, claimed: false, observed, finishObservation,
    };
    pending.set(nonce, entry);
    const deadline = createDeadline(IO_TIMEOUT);
    try {
      const signal = AbortSignal.any([context.signal, deadline.signal]);
      const outcome = await new Promise<Outcome>((resolve, reject) => {
        const req = localRequest({
          protocol: 'http:', hostname: HOST, port, family: 4, agent: false,
          path: plan.path, method: plan.method, timeout: IO_TIMEOUT, signal,
          maxHeaderSize: MAX_HEADERS,
          headers: { ...plan.headers, [CORRELATION]: nonce, connection: 'close' },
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
        req.once('error', () => reject(fixtureError(context.signal.aborted
          ? 'operation cancelled' : 'local request failed')));
        req.once('timeout', () => req.destroy(fixtureError('local request timed out')));
        req.end(plan.payload);
      });
      if (!entry.claimed) throw fixtureError('request correlation did not resolve');
      await abortable(observed, signal);
      return outcome;
    } finally {
      deadline.dispose();
      pending.delete(nonce);
    }
  }

  return Object.freeze({
    adapter,
    readInitialState,
    invoke,
    async drain(signal: AbortSignal) {
      if (closing || draining || signal.aborted) throw fixtureError('cannot drain local fixture');
      draining = true;
      try {
        if (pending.size !== 0) throw fixtureError('invoke must settle before drain');
        await abortable(Promise.all([...handlers]), signal);
        const state = await abortable(Promise.resolve(drainState(signal)), signal);
        if (failedHandler) throw fixtureError('application handler did not complete cleanly');
        return state;
      } finally {
        draining = false;
      }
    },
    dispose() {
      if (disposal !== undefined) return disposal;
      closing = true;
      pending.clear();
      for (const req of requests) req.destroy(fixtureError('local fixture was disposed'));
      // server.close() is initiated before closing tracked accepted sockets.
      const stopped = new Promise<void>((resolve, reject) => server.close(error => error
        ? reject(fixtureError('local listener could not close')) : resolve()));
      for (const socket of sockets) socket.destroy();
      disposal = Promise.all([stopped, Promise.resolve().then(disposeState)]).then(() => undefined);
      return disposal;
    },
  });
}
