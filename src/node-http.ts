import {createDeadline} from './deadline.js';
import { randomUUID } from 'node:crypto';
import {
  createServer, type ClientRequest,
  type IncomingMessage, type ServerResponse,
} from 'node:http';
import { addAbortListener } from 'node:events';
import type { Socket } from 'node:net';

import {CORRELATION, HOST, IO_TIMEOUT, MAX_HEADERS, LoopbackFixtureError, fixtureError, prepare, sendLoopbackRequest} from './loopback-request.js';
import type {
  Authority, Fixture, Invocation, LoopbackHttpFixtureOptions,
  OperationContext, Outcome,
} from './types.js';
export type { LoopbackHttpFixtureOptions, LoopbackRequest } from './types.js';

const MAX_IN_FLIGHT = 128;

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
  const requests = new Set<ClientRequest>();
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
      const outcome = await sendLoopbackRequest(port, plan, requests, signal, context.signal, nonce);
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
