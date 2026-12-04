import { setImmediate as nextTurn } from 'node:timers/promises';
import type { Decision, GateKey } from './types.js';

export interface ScheduledOperation {
  readonly id: string;
  readonly requires: readonly string[];
  readonly invoke: (checkpoint: (label: string) => Promise<void>) => unknown;
}
export interface ScheduleOptions {
  readonly strategy?: 'sequential' | 'reversed' | 'seeded';
  readonly seed?: number;
  readonly replay?: readonly Decision[];
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxDecisions?: number;
}
type Status = 'complete' | 'invalid' | 'mismatch' | 'cancelled' | 'timeout' | 'limit' | 'error';
export interface ScheduleResult {
  readonly status: Status;
  readonly decisions: readonly Decision[];
  readonly started: readonly string[];
  readonly settled: readonly string[];
  readonly detail?: string;
}
type Stop = { readonly status: Exclude<Status, 'complete'>; readonly detail: string };
type Pending = { readonly key: GateKey; readonly resolve: () => void; readonly reject: (error: Error) => void };

const idPattern = /^[a-zA-Z][a-zA-Z0-9._-]{0,63}(?![\s\S])/u;
const validId = (s: unknown): s is string => typeof s === 'string' && idPattern.test(s);
const dispatchLabel = '$dispatch';
export const MAX_CHECKPOINTS_PER_OPERATION = 64;
const maxOperations = 32;
const maxDecisionCount = maxOperations * (MAX_CHECKPOINTS_PER_OPERATION + 1);
const maxRetainedGateKeys = 262144;
const cmpText = (a: string, b: string): number => a < b ? -1 : a === b ? 0 : 1;
const compare = (a: GateKey, b: GateKey): number =>
  cmpText(a.operationId, b.operationId) || cmpText(a.label, b.label) || a.occurrence - b.occurrence;
const copyKey = ({ operationId, label, occurrence }: GateKey): GateKey =>
  Object.freeze({ operationId, label, occurrence });
const keyString = (key: GateKey): string => JSON.stringify([key.operationId, key.label, key.occurrence]);
const int = (x: number, min: number, max: number): boolean => Number.isSafeInteger(x) && x >= min && x <= max;
const quietRejection = (message: string): Promise<never> => {
  const p = Promise.reject<never>(new Error(message));
  void p.catch(() => undefined);
  return p;
};

export async function runSchedule(
  operations: readonly ScheduledOperation[], options: ScheduleOptions = {},
  afterFirstSettlement?: (id: string, decisions: readonly Decision[]) => Promise<void>,
): Promise<ScheduleResult> {
  const decisions: Decision[] = [];
  const started: string[] = [];
  const settled = new Set<string>();
  const result = (status: Status, detail?: string): ScheduleResult =>
    Object.freeze({ status, decisions: Object.freeze([...decisions]),
      started: Object.freeze([...started]), settled: Object.freeze([...settled]),
      ...(detail === undefined ? {} : { detail }) });
  const { strategy = 'sequential', seed = 1, signal, maxDecisions = maxDecisionCount, timeoutMs = 10000 } = options;
  const rawReplay = options.replay;
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > maxOperations ||
      !int(timeoutMs, 1, 60000) || !int(maxDecisions, 1, maxDecisionCount) || !int(seed, 0, 0xffffffff) ||
      !['sequential', 'reversed', 'seeded'].includes(strategy)) {
    return result('invalid', 'Invalid schedule options or operation count');
  }
  const plan = new Map<string, ScheduledOperation>();
  for (const op of operations) {
    if (!op || !validId(op.id) || plan.has(op.id) || typeof op.invoke !== 'function' ||
        !Array.isArray(op.requires) || op.requires.length > operations.length ||
        [...op.requires].some(x => !validId(x)) || new Set(op.requires).size !== op.requires.length) {
      return result('invalid', 'Invalid operation or prerequisite');
    }
    plan.set(op.id, { id: op.id, invoke: op.invoke, requires: [...op.requires] });
  }
  const edges = new Map<string, string[]>();
  const degree = new Map<string, number>();
  const ready: string[] = [];
  for (const op of plan.values()) {
    degree.set(op.id, op.requires.length);
    if (op.requires.length === 0) ready.push(op.id);
    for (const dep of op.requires) {
      if (!plan.has(dep)) return result('invalid', 'Missing prerequisite');
      const successors = edges.get(dep) ?? [];
      successors.push(op.id);
      edges.set(dep, successors);
    }
  }
  for (let i = 0; i < ready.length; i++) {
    for (const successor of edges.get(ready[i]!) ?? []) {
      const remaining = degree.get(successor)! - 1;
      degree.set(successor, remaining);
      if (remaining === 0) ready.push(successor);
    }
  }
  if (ready.length !== plan.size) return result('invalid', 'Cyclic prerequisites');
  const order = new Map([...plan.keys()].map((id, i) => [id, i]));
  const replay: Decision[] | undefined = rawReplay === undefined ? undefined : [];
  if (rawReplay !== undefined) {
    if (!Array.isArray(rawReplay)) return result('invalid', 'Invalid decision tape');
    if (rawReplay.length > maxDecisions) return result('limit', 'Decision tape exceeds budget');
    const keyValid = (key: GateKey): boolean =>
      !!key && plan.has(key.operationId) && (key.label === dispatchLabel ? key.occurrence === 0 :
        validId(key.label) && int(key.occurrence, 1, MAX_CHECKPOINTS_PER_OPERATION));
    let retainedKeys = 0;
    const released = new Set<string>();
    for (const entry of rawReplay) {
      if (!entry || !keyValid(entry.release) || !Array.isArray(entry.enabled) ||
          entry.enabled.length === 0 || entry.enabled.length > maxDecisionCount) {
        return result('invalid', 'Invalid, unsorted, or ambiguous decision entry');
      }
      retainedKeys += entry.enabled.length + 1;
      if (retainedKeys > maxRetainedGateKeys) return result('limit', 'Decision evidence budget exceeded');
      if (
          [...entry.enabled].some((k: GateKey) => !keyValid(k) || released.has(keyString(k))) ||
          entry.enabled.some((k: GateKey, i: number) => i > 0 && compare(entry.enabled[i - 1]!, k) >= 0) ||
          !entry.enabled.some((k: GateKey) => compare(k, entry.release) === 0)) {
        return result('invalid', 'Invalid, unsorted, or ambiguous decision entry');
      }
      replay!.push({ release: copyKey(entry.release), enabled: entry.enabled.map(copyKey) });
      released.add(keyString(entry.release));
    }
  }
  if (signal?.aborted) return result('cancelled', 'Schedule cancelled before dispatch');

  const notStarted = new Set(plan.keys());
  const active = new Set<string>();
  const pending = new Map<string, Pending>();
  const perOpPending = new Map<string, number>();
  const stop: { value?: Stop } = {};
  const setStopped = (value: Stop): void => {
    stop.value ??= value;
    notify();
  };
  let closed = false;
  let wake: (() => void) | undefined;
  function notify(): void { const resolve = wake; wake = undefined; resolve?.(); }
  function waitForChange(): Promise<void> { return new Promise(resolve => { wake = resolve; }); }

  const onAbort = (): void => setStopped({ status: 'cancelled', detail: 'Schedule cancelled' });
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const timer = setTimeout(() => {
    setStopped(replay === undefined
      ? { status: 'timeout', detail: 'Schedule deadline exceeded' }
      : { status: 'mismatch', detail: 'Replay did not complete before deadline' });
  }, timeoutMs);

  let random = seed >>> 0;
  let retainedKeys = 0;
  function launch(op: ScheduledOperation): void {
    notStarted.delete(op.id);
    active.add(op.id);
    started.push(op.id);
    let count = 0;
    function checkpoint(label: string): Promise<void> {
      if (closed || stop.value) return quietRejection('Schedule stopped');
      if (!active.has(op.id) || !validId(label)) {
        setStopped({ status: replay === undefined ? 'invalid' : 'mismatch',
          detail: 'Invalid label or checkpoint outside an active invocation' });
        return quietRejection('Invalid checkpoint');
      }
      if (count >= MAX_CHECKPOINTS_PER_OPERATION || decisions.length + pending.size >= maxDecisions) {
        setStopped({ status: 'limit', detail: 'Checkpoint decision budget exceeded' });
        return quietRejection('Checkpoint decision budget exceeded');
      }
      const key = copyKey({ operationId: op.id, label, occurrence: ++count });
      const promise = new Promise<void>((resolve, reject) => {
        pending.set(keyString(key), { key, resolve, reject });
        perOpPending.set(op.id, (perOpPending.get(op.id) ?? 0) + 1);
      });
      // An adapter called without awaiting is reported, not an unhandled rejection.
      void promise.catch(() => undefined);
      notify();
      return promise;
    }
    function finish(failed: boolean): void {
      if (closed) return;
      active.delete(op.id);
      settled.add(op.id);
      if (failed) {
        // Do not propagate user-controlled error messages or stack data.
        setStopped({ status: 'error', detail: 'Invocation failed' });
      } else if ((perOpPending.get(op.id) ?? 0) > 0) {
        setStopped({ status: 'mismatch', detail: 'Invocation settled with unreleased checkpoints' });
      }
      notify();
    }
    try {
      const returned = op.invoke(checkpoint);
      void Promise.resolve(returned).then(() => finish(false), () => finish(true));
    } catch {
      finish(true);
    }
  }

  try {
    for (;;) {
      if (stop.value) return result(stop.value.status, stop.value.detail);
      if (settled.size === plan.size) {
        if (replay !== undefined && decisions.length !== replay.length)
          return result('mismatch', 'Replay contains unused decisions');
        return result('complete');
      }
      if (afterFirstSettlement && settled.size === 1 && active.size === 0 && pending.size === 0) {
        const retain = afterFirstSettlement;
        afterFirstSettlement = undefined;
        await retain(started[0]!, Object.freeze([...decisions]));
        continue; // Recheck cancellation and the deadline before dispatch.
      }
      const dispatches: GateKey[] = [];
      for (const id of notStarted) {
        if (plan.get(id)!.requires.every(dep => settled.has(dep))) {
          dispatches.push(copyKey({ operationId: id, label: dispatchLabel, occurrence: 0 }));
        }
      }
      const enabled = [...dispatches, ...[...pending.values()].map(p => p.key)].sort(compare);
      if (enabled.length === 0) {
        await waitForChange();
        continue;
      }
      if (decisions.length >= maxDecisions) return result('limit', 'Decision budget exceeded');
      let chosen: GateKey;
      if (replay !== undefined) {
        const step = replay[decisions.length];
        if (!step || step.enabled.length !== enabled.length ||
            !enabled.every((k, i) => compare(k, step.enabled[i]!) === 0)) {
          return result('mismatch', 'Replay enabled gates differ from decision tape');
        }
        chosen = step.release;
      } else if (strategy === 'seeded') {
        random = (Math.imul(1664525, random) + 1013904223) >>> 0;
        chosen = enabled[Math.floor(random / 0x100000000 * enabled.length)]!;
      } else {
        const choices = pending.size > 0 ? enabled.filter(k => k.label !== dispatchLabel) : dispatches;
        // Sequential controls finish an active invocation before starting the next.
        if (pending.size === 0 && active.size > 0) {
          await waitForChange();
          continue;
        }
        const sign = strategy === 'reversed' ? -1 : 1;
        chosen = [...choices].sort((a, b) =>
          sign * (order.get(a.operationId)! - order.get(b.operationId)!) || a.occurrence - b.occurrence)[0]!;
      }
      retainedKeys += enabled.length + 1;
      if (retainedKeys > maxRetainedGateKeys) return result('limit', 'Decision evidence budget exceeded');
      decisions.push(Object.freeze({ release: Object.freeze(chosen), enabled: Object.freeze(enabled) }));
      if (chosen.label === dispatchLabel) {
        launch(plan.get(chosen.operationId)!);
      } else {
        const key = keyString(chosen);
        const p = pending.get(key)!;
        pending.delete(key);
        perOpPending.set(chosen.operationId, perOpPending.get(chosen.operationId)! - 1);
        p.resolve();
      }
      // Let promise continuations register their next cooperative checkpoints.
      // This does not attempt to control timers, I/O, or the event loop.
      await nextTurn();
    }
  } finally {
    closed = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    for (const p of pending.values()) p.reject(new Error('Schedule stopped'));
    pending.clear();
  }
}
