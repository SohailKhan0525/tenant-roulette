import { setTimeout as sleep } from 'node:timers/promises';
import { cloneJson } from './json.js';
import { TenantRouletteError } from './types.js';
import type {
  AdapterIdentity, Authority, ControlledRecord, ControlledSinkState, CorrelationTicket,
  EffectReceipt, Fixture, FixtureContext, FixtureStateApi, FunctionFixtureOptions, Invocation,
  JsonValue, OperationContext, Outcome, Principal, Provenance, StateSnapshot,
} from './types.js';

function invalid(message: string): never {
  throw new TenantRouletteError('INVALID_SUITE', message);
}

/** Run through already chosen local business handlers; no auto-instrumentation or context restoration. */
export function createFunctionFixture(options: FunctionFixtureOptions): Fixture {
  if (!options || typeof options.ingress !== 'function' || !options.state ||
      typeof options.state.readInitialState !== 'function' ||
      typeof options.state.drain !== 'function' || typeof options.state.dispose !== 'function' ||
      !options.handlers || !options.adapter) {
    return invalid('A direct fixture requires identity, ingress, handlers, and state lifecycle.');
  }
  const handlers = new Map<string, FunctionFixtureOptions['handlers'][string]>();
  for (const [name, property] of Object.entries(Object.getOwnPropertyDescriptors(options.handlers))) {
    if (!('value' in property) || typeof property.value !== 'function') {
      return invalid('A direct fixture handler must be an own data property containing a function.');
    }
    handlers.set(name, property.value as FunctionFixtureOptions['handlers'][string]);
  }
  const adapter = Object.freeze({ ...options.adapter });
  const { state, ingress } = options;
  let disposed = false;
  function invoke(request: Invocation, context: OperationContext): ReturnType<Fixture['invoke']> {
    if (disposed) throw new Error('Direct fixture already disposed.');
    context.signal.throwIfAborted();
    const handler = handlers.get(request.action);
    if (!handler) return invalid('No direct fixture handler for the plan action.');
    const businessHandler = handler;
    function call(authority: Authority) {
      // The controller observer is passive; no Promise coercion of a synchronous handler.
      try { context.recordIngress(authority); } catch { /* Observer outages cannot repair the subject. */ }
      context.signal.throwIfAborted();
      return businessHandler(request, context);
    }
    const authority = ingress(request);
    return typeof (authority as Promise<Authority>)?.then === 'function'
      ? (authority as Promise<Authority>).then(call)
      : call(authority as Authority);
  }
  return Object.freeze({
    adapter,
    readInitialState: () => state.readInitialState(),
    invoke,
    drain: (signal: AbortSignal) => state.drain(signal),
    dispose() {
      if (disposed) return;
      disposed = true;
      return state.dispose();
    },
  });
}

export interface MemoryFixtureOptions {
  readonly context: FixtureContext;
  readonly sinkId: string;
  readonly adapter: AdapterIdentity;
  readonly actorRecordKeys: Readonly<Record<string, string>>;
  readonly principals: Readonly<Record<string, Principal>>;
  readonly sharedReadRuleIds?: readonly string[];
}

export interface MemoryAccess {
  readonly action: 'read' | 'write';
  readonly recordKey: string;
  readonly principal: Principal;
  readonly ticket?: CorrelationTicket;
  readonly receiverBinding: string;
  readonly data?: JsonValue;
}

export interface MemoryFixture {
  readonly state: FixtureStateApi;
  access(request: MemoryAccess): Outcome;
  defer(request: MemoryAccess, ms: number): void;
}

/**
 * Local synthetic reference receiver. The principal supplied here must come from the
 * caller's existing trusted business identity, not from the operation plan or ticket.
 * One owned record per actor represents that actor's private fixture projection.
 */
export function createControlledMemoryFixtureState(options: MemoryFixtureOptions): MemoryFixture {
  const { context, sinkId, adapter, actorRecordKeys, principals } = options;
  const declaredSharing=options.sharedReadRuleIds??[];
  if(!Array.isArray(declaredSharing)||declaredSharing.length>16||
     new Set(declaredSharing).size!==declaredSharing.length||
     declaredSharing.some(id=>typeof id!=='string'||!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u.test(id)))
    return invalid('Invalid shared read rules.');
  const sharedReads=new Set(declaredSharing);
  const initial = context.world.initialSinkState[sinkId];
  if (!initial || initial.pendingWork !== 0 || initial.committedEffectIds.length !== 0)
    return invalid('Memory fixture requires a fresh, empty effect ledger.');
  const records = new Map<string, ControlledRecord>();
  for (const row of initial.records) {
    if (records.has(row.key)) return invalid('Duplicate synthetic memory record.');
    records.set(row.key, { key: row.key, owner: { ...row.owner }, data: cloneJson(row.data) });
  }
  const ownership = Object.entries(actorRecordKeys);
  if (new Set(ownership.map(([, key]) => key)).size !== ownership.length)
    return invalid('Synthetic actors need distinct private seed records.');
  for (const [actorId, key] of ownership) {
    const owner = records.get(key)?.owner;
    if (owner?.kind !== 'actor' || owner.actorId !== actorId)
      return invalid('Private seed record does not belong to its declared synthetic actor.');
  }
  const registry = Object.entries(principals).map(([id,p]) => [id, {...p}] as const);
  const publicData = cloneJson(context.world.publicData);
  const committedEffectIds: string[] = [];
  const pending = new Set<Promise<void>>();
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, context.signal]);
  const occurrences = new Map<string, number>();
  let sequence = 0;
  let nextEffectId = 0;
  let deferredErrors = 0;
  const surface = 'effect:' + sinkId;
  const receiver: Provenance = Object.freeze({ adapterId: adapter.id, source: 'receiver', surface });
  const inspector: Provenance = Object.freeze({ adapterId: adapter.id, source: 'state-inspector', surface });

  function snapshot(): StateSnapshot {
    const privateData: Record<string, JsonValue> = Object.create(null);
    for (const [id, key] of ownership) {
      const row = records.get(key);
      if (row) privateData[id] = cloneJson(row.data);
    }
    const sink: ControlledSinkState = {
      records: [...records.values()].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
        .map((row) => ({key: row.key, owner: { ...row.owner }, data: cloneJson(row.data)})),
      committedEffectIds: [...committedEffectIds],
      pendingWork: pending.size,
    };
    return {
      publicData: cloneJson(publicData), privateData, sinkState: { [sinkId]: sink },
      receiptWatermarks: { [sinkId]: sequence }, provenance: [inspector],
    };
  }

  function access(request: MemoryAccess): Outcome {
    signal.throwIfAborted();
    if (request.action !== 'read' && request.action !== 'write')
      throw new TypeError('The synthetic receiver only accepts reads and writes.');
    const record = records.get(request.recordKey);
    const observedPrincipal: Principal = Object.freeze({ ...request.principal });
    const actorId = registry.find(([, p]) => p.tenant === observedPrincipal.tenant &&
      p.subject === observedPrincipal.subject)?.[0];
    const authority: Authority = Object.freeze({ kind: 'known', principal: observedPrincipal, provenance: receiver });
    const targetOwner = record?.owner ?? {kind: 'unknown' as const, reason: 'record-missing'};
    const canAccess = actorId !== undefined && (targetOwner.kind === 'actor' && targetOwner.actorId === actorId ||
      targetOwner.kind === 'shared' && request.action === 'read' && sharedReads.has(targetOwner.ruleId));
    const counterKey = JSON.stringify([request.receiverBinding, request.action]);
    if (nextEffectId >= 65_536) throw new Error('Synthetic receiver effect limit reached.');
    const logicalOccurrence = (occurrences.get(counterKey) ?? 0) + 1;
    occurrences.set(counterKey, logicalOccurrence);
    const effectId = 'effect-' + (++nextEffectId);
    const writeValue = request.action === 'write' && request.data !== undefined ? cloneJson(request.data) : undefined;
    function recordEffect(stage: EffectReceipt['stage'], data: JsonValue): void {
      const receipt: EffectReceipt = {
        sinkId, effectId, receiverSequence: ++sequence, logicalOccurrence, action: request.action,
        stage, authority, targetOwner: { ...targetOwner }, receiverBinding: request.receiverBinding,
        data, provenance: receiver,
      };
      try { context.observations.recordEffect(request.ticket, receipt); } catch { /* Snapshot watermarks expose gaps. */ }
    }
    recordEffect('attempted', { key: request.recordKey });
    if (!record || !canAccess || (request.action === 'write' && writeValue === undefined)) {
      recordEffect('rejected', { key: request.recordKey });
      return { kind: 'denied', code: 'DENIED', data: null };
    }
    const value = writeValue === undefined ? record.data : writeValue;
    if (request.action === 'write') records.set(record.key, { ...record, data: cloneJson(value) });
    committedEffectIds.push(effectId);
    recordEffect('committed', { key: request.recordKey, value: cloneJson(value) });
    return { kind: 'allowed', code: 'OK', data: cloneJson(value) };
  }

  function defer(request: MemoryAccess, ms: number): void {
    signal.throwIfAborted();
    if (!Number.isSafeInteger(ms) || ms < 0 || ms > 10_000 || pending.size >= 1_024)
      throw new RangeError('Synthetic deferred write exceeds the receiver limits.');
    if (request.action !== 'write') throw new TypeError('Only writes can be deferred.');
    const pinned: MemoryAccess = { ...request, principal: { ...request.principal },
      ...(request.data === undefined ? {} : { data: cloneJson(request.data) }) };
    const work = sleep(ms, undefined, { signal }).then(() => { access(pinned); })
      .catch(() => { if (!signal.aborted) deferredErrors++; });
    pending.add(work);
    void work.finally(() => pending.delete(work));
  }

  async function waitPending(waitSignal: AbortSignal): Promise<void> {
    waitSignal.throwIfAborted();
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(waitSignal.reason);
      waitSignal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      while (pending.size > 0) await Promise.race([aborted, Promise.all(pending)]);
      waitSignal.throwIfAborted();
    } finally {
      if (onAbort) waitSignal.removeEventListener('abort', onAbort);
    }
  }

  return Object.freeze({
    access, defer,
    state: Object.freeze({
      readInitialState: snapshot,
      async drain(waitSignal: AbortSignal) {
        await waitPending(waitSignal);
        if (deferredErrors > 0) throw new Error('Deferred synthetic receiver operation did not finish.');
        const finalState = snapshot();
        return { pendingWork: pending.size, seals: [{ sinkId, throughReceiverSequence: sequence }], finalState };
      },
      async dispose() {
        controller.abort();
        await Promise.all(pending);
      },
    }),
  });
}
