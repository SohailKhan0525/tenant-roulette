import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createControlledMemoryFixtureState } from './function-fixture.js';
import type { MemoryAccess, MemoryFixtureOptions } from './function-fixture.js';
import { cloneJson } from './json.js';
import { createLoopbackHttpFixture } from './node-http.js';
import type { Fixture, FixtureStateApi, JsonValue, OperationContext, Outcome, Principal } from './types.js';

type HttpAccess = Omit<MemoryAccess, 'ticket'>;

/** An explicitly owned synthetic receiver. No URL, port, or credential is exposed. */
export interface ControlledHttpFixture {
  readonly state: FixtureStateApi;
  access(request: HttpAccess, context: OperationContext): Promise<Outcome>;
  defer(request: HttpAccess, milliseconds: number, context: OperationContext): Promise<void>;
}

const PATH = '/internal-fixture-record';
const CAP = 65_536;

function invalid(): TypeError {
  return new TypeError('Invalid synthetic HTTP receiver request.');
}

function principalKey(principal: Principal): string {
  if (typeof principal?.subject !== 'string' || typeof principal.tenant !== 'string') throw invalid();
  return JSON.stringify([principal.subject, principal.tenant]);
}

function requestShape(value: JsonValue): {
  action: 'read' | 'write';
  recordKey: string;
  receiverBinding: string;
  delay: number | undefined;
  data: JsonValue | undefined;
} {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const args = value as Readonly<Record<string, JsonValue>>;
  const { action, recordKey, receiverBinding, delay, data } = args;
  if ((action !== 'read' && action !== 'write') || typeof recordKey !== 'string' ||
      typeof receiverBinding !== 'string' || (delay !== undefined &&
        (action !== 'write' || typeof delay !== 'number' ||
         !Number.isSafeInteger(delay) || delay < 0 || delay > 10_000))) throw invalid();
  return { action, recordKey, receiverBinding, delay, data };
}

async function readBody(request: IncomingMessage): Promise<JsonValue> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > CAP) throw invalid();
    chunks.push(chunk);
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes));
  return cloneJson(JSON.parse(text) as unknown, { maxBytes: CAP });
}

/**
 * Exercise actual local wire transport, then use the owned receiver's record store
 * and inspector. The supplied principal is an existing synthetic business identity;
 * it must not be derived from the plan or the operation ticket.
 */
export async function createControlledHttpFixtureState(
  options: MemoryFixtureOptions,
): Promise<ControlledHttpFixture> {
  const memory = createControlledMemoryFixtureState(options);
  const credentials = new Map<string, string>();
  const identities = new Map<string, Principal>();
  let transport: Fixture;
  try {
    for (const principal of Object.values(options.principals)) {
      const key = principalKey(principal);
      if (credentials.has(key)) throw invalid();
      const token = 'Synthetic ' + randomUUID();
      credentials.set(key, token);
      identities.set(token, Object.freeze({ subject: principal.subject, tenant: principal.tenant }));
    }
    transport = await createLoopbackHttpFixture({
      adapter: options.adapter,
      state: memory.state,
      route(operation) {
        // Input only comes from send(), below. Do not send identity claims in the body.
        const args = operation.input as Readonly<Record<string, JsonValue>>;
        if (typeof args.auth !== 'string' || args.payload === undefined) throw invalid();
        return {
          method: 'POST',
          path: PATH,
          headers: { authorization: args.auth },
          body: args.payload,
        };
      },
      observeIngress: () => ({ kind: 'unknown', reason: 'sink transport is not application ingress' }),
      async handler(request, response, context) {
        const principal = identities.get(request.headers.authorization ?? '');
        if (principal === undefined || request.method !== 'POST' || request.url !== PATH) {
          response.writeHead(401).end('null');
          return;
        }
        const args = requestShape(await readBody(request));
        const access: MemoryAccess = {
          action: args.action,
          recordKey: args.recordKey,
          receiverBinding: args.receiverBinding,
          principal,
          ticket: context.ticket,
          ...(args.data === undefined ? {} : { data: args.data }),
        };
        if (args.delay !== undefined) {
          memory.defer(access, args.delay);
          response.writeHead(202).end('null');
          return;
        }
        const result = memory.access(access);
        response.writeHead(result.kind === 'allowed' ? 200 : 403).end(JSON.stringify(result.data));
      },
    });
  } catch (error) {
    await memory.state.dispose();
    throw error;
  }

  async function send(request: HttpAccess, context: OperationContext, delay?: number): Promise<Outcome> {
    const auth = credentials.get(principalKey(request.principal));
    if (auth === undefined) throw invalid();
    const payload = cloneJson({
      action: request.action,
      recordKey: request.recordKey,
      receiverBinding: request.receiverBinding,
      ...(request.data === undefined ? {} : { data: request.data }),
      ...(delay === undefined ? {} : { delay }),
    }, { maxBytes: CAP });
    requestShape(payload);
    const sinkContext: OperationContext = {
      ticket: context.ticket,
      signal: context.signal,
      checkpoint: label => context.checkpoint(label),
      recordIngress: () => { /* Only the application adapter records application ingress. */ },
    };
    return transport.invoke({
      operationId: 'http-sink-receiver',
      actorId: 'not-used-by-receiver',
      action: 'receive',
      input: { auth, payload },
      bindingKey: 'not-used-by-receiver',
    }, sinkContext);
  }

  return Object.freeze({
    state: Object.freeze({
      readInitialState: () => transport.readInitialState(),
      drain: (signal: AbortSignal) => transport.drain(signal),
      async dispose() {
        credentials.clear();
        identities.clear();
        await transport.dispose();
      },
    }),
    async access(request: HttpAccess, context: OperationContext) {
      return await send(request, context);
    },
    async defer(request: HttpAccess, milliseconds: number, context: OperationContext) {
      if (request.action !== 'write' || !Number.isSafeInteger(milliseconds) ||
          milliseconds < 0 || milliseconds > 10_000) throw invalid();
      const outcome = await send(request, context, milliseconds);
      if (outcome.kind !== 'allowed' || outcome.code !== '202') throw invalid();
    },
  });
}
