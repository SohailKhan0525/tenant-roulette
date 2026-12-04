import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { canonicalJson, cloneJson, JSON_CAPS, parseJsonPointer } from './json.js';
import { defaults, hardLimits, profileCaps, resolveLimits } from './limits.js';
import {
  TenantRouletteError,
  type Decision,
  type FindingCode,
  type FindingSignature,
  type GateKey,
  type OperationId,
  type ReplaySemantics,
  type ReplayWitness,
  type RunLimits,
  type RuntimeIdentity,
  type ScenarioSpec,
} from './types.js';

const profile = 'node-cooperative-isolation-v1';
const defaultBytes = 1_048_576;
const maxInputBytes = 16_777_216;
const maxDecisions = profileCaps.operations * (profileCaps.checkpointsPerOperation + 1);
const maxRetainedKeys = 262_144;
const ordinaryId = /^[A-Za-z][A-Za-z0-9_.-]{0,63}(?![\s\S])/u;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\s\S])/u;
const sha256 = /^[0-9a-f]{64}(?![\s\S])/u;
const version = /^[A-Za-z0-9][A-Za-z0-9_.+ -]{0,63}(?![\s\S])/u;
const nodeVersion = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[A-Za-z0-9.-]+)?(?![\s\S])/u;
const runtimeLabel = /^[a-z][a-z0-9_]{0,23}(?![\s\S])/u;
const findingCodes = [
  'EFFECT_AUTHORITY_MISMATCH', 'FOREIGN_TARGET', 'FORBIDDEN_EFFECT', 'PRIVATE_DATA_INFLUENCE',
  'RECEIVER_BINDING_MISMATCH', 'UNATTRIBUTED_EFFECT', 'OBSERVER_GAP', 'LATE_EFFECT',
  'DISPATCH_MISMATCH', 'CONTROL_FAILED', 'WORLD_RELATION_INVALID', 'SCHEDULE_MISMATCH',
  'RESET_UNVERIFIED', 'DRAIN_INCOMPLETE', 'REPLAY_INCOMPATIBLE', 'LIMIT_REACHED', 'FIXTURE_ERROR',
] as const satisfies readonly FindingCode[];

export interface WitnessOptions {
  readonly maxBytes?: number;
}

export const DEFAULT_REPLAY_SEMANTICS: Readonly<ReplaySemantics> = Object.freeze({
  lateObservationMs: defaults.lateObservationMs,
  comparison: 'exact-json-owned-view-v1',
  scheduler: 'identified-cooperative-gates-v1',
});

function invalid(field: string, reason: string): never {
  // Field and reason are internal constants. Never interpolate input values.
  throw new TenantRouletteError('INVALID_WITNESS', `Witness ${field}: ${reason}`);
}

function record(value: unknown, field: string, keys?: readonly string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return invalid(field, 'expected a data record');
  }
  if (keys) {
    const actual = Object.keys(value);
    if (actual.length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
      return invalid(field, 'unexpected or missing field');
    }
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, field: string, min: number, max: number): readonly unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    return invalid(field, 'invalid list length');
  }
  return value;
}

function stringMatching(value: unknown, field: string, pattern: RegExp, max = 64): string {
  if (typeof value !== 'string' || value.length > max || !pattern.test(value)) {
    return invalid(field, 'invalid string');
  }
  return value;
}

function id(value: unknown, field: string): string {
  return stringMatching(value, field, ordinaryId);
}

function numberIn(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    return invalid(field, 'invalid integer');
  }
  return value;
}

function literal<const T extends string | number>(
  value: unknown, field: string, allowed: readonly T[],
): T {
  if (!allowed.some(x => x === value)) return invalid(field, 'unsupported value');
  return value as T;
}

function semanticsOf(value: unknown): ReplaySemantics {
  const r = record(value, 'semantics', ['lateObservationMs', 'comparison', 'scheduler']);
  return Object.freeze({
    lateObservationMs: numberIn(r.lateObservationMs, 'semantics.lateObservationMs', 0, hardLimits.lateObservationMs),
    comparison: literal(r.comparison, 'semantics.comparison', [DEFAULT_REPLAY_SEMANTICS.comparison]),
    scheduler: literal(r.scheduler, 'semantics.scheduler', [DEFAULT_REPLAY_SEMANTICS.scheduler]),
  });
}

function checkedLimits(value: unknown): RunLimits {
  const fields = Object.keys(hardLimits);
  const r = record(value, 'originalLimits', fields);
  const numbers: Partial<Record<keyof RunLimits, number>> = {};
  for (const field of fields as (keyof RunLimits)[]) {
    numbers[field] = numberIn(r[field], 'originalLimits', 0, hardLimits[field]);
  }
  try { return resolveLimits(numbers); } catch {
    return invalid('originalLimits', 'values violate required execution bounds');
  }
}

function runtime(value: unknown): RuntimeIdentity {
  const r = record(value, 'runtime', ['node', 'platform', 'arch']);
  return Object.freeze({
    node: stringMatching(r.node, 'runtime.node', nodeVersion),
    arch: stringMatching(r.arch, 'runtime.arch', runtimeLabel, 24),
    platform: stringMatching(r.platform, 'runtime.platform', runtimeLabel, 24),
  });
}

function signatureOf(value: unknown): FindingSignature {
  const r = record(value, 'targetSignature', [
    'code', 'scenarioId', 'operationId', 'sinkId', 'ruleId', 'surfaceId',
    'projectionPointer', 'expectedActorId', 'observedActorId',
  ]);
  const nullableId = (item: unknown): string | null => item === null ? null : id(item, 'targetSignature');
  const pointer = r.projectionPointer;
  if (pointer !== null) {
    if (typeof pointer !== 'string' || pointer.length > 4096) return invalid('targetSignature.projectionPointer', 'invalid pointer');
    try { parseJsonPointer(pointer); } catch { return invalid('targetSignature.projectionPointer', 'invalid pointer'); }
  }
  const surfaceId = r.surfaceId;
  if (typeof surfaceId !== 'string' || surfaceId.length === 0 || surfaceId.length > 129) {
    return invalid('targetSignature.surfaceId', 'invalid surface identifier');
  }
  const surface = surfaceId.split(':');
  if (surface.length > 2 || surface.some(part => !ordinaryId.test(part))) {
    return invalid('targetSignature.surfaceId', 'invalid surface identifier');
  }
  return Object.freeze({
    code: literal(r.code, 'targetSignature.code', findingCodes),
    scenarioId: id(r.scenarioId, 'targetSignature.scenarioId'),
    operationId: nullableId(r.operationId),
    sinkId: nullableId(r.sinkId),
    ruleId: nullableId(r.ruleId),
    surfaceId, projectionPointer: pointer,
    expectedActorId: nullableId(r.expectedActorId),
    observedActorId: nullableId(r.observedActorId),
  });
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a === b ? 0 : 1;
}

function compareGate(a: GateKey, b: GateKey): number {
  return cmp(a.operationId, b.operationId) || cmp(a.label, b.label) || a.occurrence - b.occurrence;
}

function gateId(gate: GateKey): string {
  return `${gate.operationId}:${gate.label}:${gate.occurrence}`;
}

function gate(value: unknown, operations: Set<string>): GateKey {
  const r = record(value, 'decisions.gate', ['operationId', 'label', 'occurrence']);
  const operationId = id(r.operationId, 'decisions.gate.operationId');
  if (!operations.has(operationId)) return invalid('decisions.gate.operationId', 'undeclared operation');
  const label = r.label === '$dispatch' ? r.label : id(r.label, 'decisions.gate.label');
  const dispatch = label === '$dispatch';
  const occurrence = numberIn(r.occurrence, 'decisions.gate.occurrence',
    dispatch ? 0 : 1, dispatch ? 0 : profileCaps.checkpointsPerOperation);
  return Object.freeze({ operationId, label, occurrence });
}

export function checkedTape(value: unknown, operations: Set<string>): readonly Decision[] {
  return validateTape(value, operations, true);
}

export function checkedTapePrefix(value: unknown, operations: Set<string>): readonly Decision[] {
  return validateTape(value, operations, false);
}

function validateTape(value: unknown, operations: Set<string>, complete: boolean): readonly Decision[] {
  const entries = list(value, 'decisions', complete ? operations.size : 0, maxDecisions);
  const previous = new Map<string, GateKey>();
  const released = new Set<string>();
  const launched = new Set<string>();
  const labelByRegistration = new Map<string, string>();
  const registeredCount = new Map<string, number>();
  let retainedKeys = 0;
  const decisions: Decision[] = [];
  for (const entry of entries) {
    const r = record(entry, 'decisions.entry', ['release', 'enabled']);
    const release = gate(r.release, operations);
    const enabled = list(r.enabled, 'decisions.enabled', 1, maxDecisions).map(raw => gate(raw, operations));
    retainedKeys += enabled.length + 1;
    if (retainedKeys > maxRetainedKeys) return invalid('decisions', 'retained gate count exceeded');
    const next = new Map<string, GateKey>();
    const newOccurrences = new Map<string, number[]>();
    let prior: GateKey | undefined;
    for (const current of enabled) {
      const key = gateId(current);
      if (released.has(key) || (prior && compareGate(prior, current) >= 0)) {
        return invalid('decisions.enabled', 'not strictly sorted or contains an already released gate');
      }
      prior = current;
      next.set(key, current);
      if (current.label !== '$dispatch') {
        if (!launched.has(current.operationId)) {
          return invalid('decisions.enabled', 'checkpoint registered before dispatch');
        }
        const registration = `${current.operationId}:${current.occurrence}`;
        const knownLabel = labelByRegistration.get(registration);
        if (knownLabel === undefined) {
          labelByRegistration.set(registration, current.label);
          const occurrences = newOccurrences.get(current.operationId) ?? [];
          occurrences.push(current.occurrence);
          newOccurrences.set(current.operationId, occurrences);
        } else if (knownLabel !== current.label) {
          return invalid('decisions.enabled', 'checkpoint label changed for the same registration');
        }
      }
    }
    for (const [operationId, occurrences] of newOccurrences) {
      let expected = registeredCount.get(operationId) ?? 0;
      for (const occurrence of occurrences.sort((a, b) => a - b)) {
        if (occurrence !== ++expected) return invalid('decisions.enabled', 'gap in checkpoint registration order');
      }
      registeredCount.set(operationId, expected);
    }
    for (const old of previous.keys()) if (!next.has(old)) {
      return invalid('decisions.enabled', 'a pending gate disappeared without release');
    }
    const chosen = gateId(release);
    if (!next.delete(chosen)) return invalid('decisions.release', 'released gate is not enabled');
    released.add(chosen);
    if (release.label === '$dispatch') launched.add(release.operationId);
    previous.clear();
    for (const [key, pending] of next) previous.set(key, pending);
    decisions.push(Object.freeze({ release, enabled: Object.freeze(enabled) }));
  }
  if (complete && (launched.size !== operations.size || previous.size !== 0)) {
    return invalid('decisions', 'tape ends before every operation dispatches and all pending gates release');
  }
  return Object.freeze(decisions);
}

/** JSON.parse ignores duplicate members; reject even differently escaped duplicates first. */
function decodeText(input: string, maxBytes: number): unknown {
  if (input.length > maxBytes || Buffer.byteLength(input, 'utf8') > maxBytes) {
    return invalid('input', 'byte count exceeded');
  }
  if (input.charCodeAt(0) === 0xfeff) return invalid('input', 'unexpected byte order mark');
  const frames: (Set<string> | null)[] = [];
  let scannedNodes = 0;
  const touch = (): void => {
    if (++scannedNodes > JSON_CAPS.maxNodes) invalid('input', 'JSON node count exceeded');
  };
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    if (ch === 34) {
      const start = i;
      while (++i < input.length && input.charCodeAt(i) !== 34) {
        if (input.charCodeAt(i) === 92) i++;
      }
      let j = i + 1;
      while (input[j] === ' ' || input[j] === '\t' || input[j] === '\n' || input[j] === '\r') j++;
      const keys = frames.at(-1);
      if (keys && input[j] === ':') {
        let key: unknown;
        try { key = JSON.parse(input.slice(start, i + 1)); } catch { return invalid('input', 'malformed JSON'); }
        if (typeof key !== 'string' || keys.has(key)) return invalid('input', 'duplicate JSON member');
        keys.add(key);
      }
      touch();
    } else if (ch === 123 || ch === 91) {
      if (frames.length > JSON_CAPS.maxDepth) return invalid('input', 'JSON depth exceeded');
      frames.push(ch === 123 ? new Set() : null);
      touch();
    } else if (ch === 125 || ch === 93) {
      if (frames.length === 0) return invalid('input', 'malformed JSON');
      frames.pop();
    }
  }
  try { return JSON.parse(input) as unknown; } catch { return invalid('input', 'malformed JSON'); }
}

/** Parse bounded data only. This function never loads a suite or executes witness content. */
export function parseReplayWitness(input: unknown, options: WitnessOptions = {}): ReplayWitness {
  const maxBytes = numberIn(options.maxBytes ?? defaultBytes, 'maxBytes', 1, maxInputBytes);
  const raw = typeof input === 'string' ? decodeText(input, maxBytes) : input;
  let value: unknown;
  try { value = cloneJson(raw, { maxBytes }); } catch {
    return invalid('input', 'requires bounded, plain JSON data');
  }
  const r = record(value, 'shape', [
    'id', 'runId', 'schemaVersion', 'profile', 'suiteId', 'suiteVersion', 'sourceDigest',
    'planDigest', 'reducedPlanDigest', 'adapterDigests', 'scenarioId', 'operationIds',
    'decisions', 'targetFindingCode', 'targetSignature', 'semantics', 'originalLimits', 'runtime',
    'seed', 'minimality',
  ]);
  const scenarioId = id(r.scenarioId, 'scenarioId');
  const operationIds = list(r.operationIds, 'operationIds', 1, profileCaps.operations)
    .map(item => id(item, 'operationIds'));
  const operations = new Set(operationIds);
  if (operations.size !== operationIds.length) return invalid('operationIds', 'duplicate operation');
  const targetFindingCode = literal(r.targetFindingCode, 'targetFindingCode', findingCodes);
  const targetSignature = signatureOf(r.targetSignature);
  if (targetSignature.code !== targetFindingCode || targetSignature.scenarioId !== scenarioId
    || (targetSignature.operationId !== null && !operations.has(targetSignature.operationId))) {
    return invalid('targetSignature', 'target does not match the selected scenario, operation and code');
  }
  const semantics = semanticsOf(r.semantics);
  const originalLimits = checkedLimits(r.originalLimits);
  if (semantics.lateObservationMs !== originalLimits.lateObservationMs) {
    return invalid('semantics', 'late observation window conflicts with the original limits');
  }
  const adapterDigests: Record<string, string> = {};
  const digests = Object.entries(record(r.adapterDigests, 'adapterDigests'));
  if (digests.length < 1 || digests.length > profileCaps.sinks + 1) {
    return invalid('adapterDigests', 'invalid adapter count');
  }
  for (const [key, digest] of digests) {
    Object.defineProperty(adapterDigests, id(key, 'adapterDigests.key'), {
      value: stringMatching(digest, 'adapterDigests.value', sha256),
      enumerable: true,
    });
  }
  return Object.freeze({
    id: id(r.id, 'id'),
    runId: typeof r.runId === 'string' && uuid.test(r.runId) ? r.runId : id(r.runId, 'runId'),
    schemaVersion: literal(r.schemaVersion, 'schemaVersion', [1]),
    profile: literal(r.profile, 'profile', [profile]),
    suiteId: id(r.suiteId, 'suiteId'),
    suiteVersion: stringMatching(r.suiteVersion, 'suiteVersion', version),
    sourceDigest: stringMatching(r.sourceDigest, 'sourceDigest', sha256),
    planDigest: stringMatching(r.planDigest, 'planDigest', sha256),
    reducedPlanDigest: stringMatching(r.reducedPlanDigest, 'reducedPlanDigest', sha256),
    adapterDigests: Object.freeze(adapterDigests),
    scenarioId,
    operationIds: Object.freeze(operationIds),
    decisions: checkedTape(r.decisions, operations),
    targetFindingCode,
    targetSignature,
    semantics,
    originalLimits,
    runtime: runtime(r.runtime),
    seed: numberIn(r.seed, 'seed', 0, 0xffffffff),
    minimality: literal(r.minimality, 'minimality', ['not-established', 'one-operation-minimal-tested']),
  });
}

/** SHA-256 identity for canonical public code/configuration data. Do not pass secrets. */
export function digestJson(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value, { maxBytes: maxInputBytes })).digest('hex');
}

/** Hash the same documented data fields for original and reduced scenario plans. */
export function digestReplayPlan(
  scenario: ScenarioSpec,
  operationIds?: readonly OperationId[],
  semantics: ReplaySemantics = DEFAULT_REPLAY_SEMANTICS,
): string {
  const requested = operationIds === undefined ? undefined : new Set(operationIds);
  const operations = requested === undefined
    ? scenario.operations
    : scenario.operations.filter(op => requested.has(op.id));
  if (requested !== undefined && operationIds !== undefined && (
    operations.length === 0 || operations.length !== operationIds.length
    || operations.some((op, index) => op.id !== operationIds[index]
      || op.requires.some(parent => !requested.has(parent)))
  )) {
    throw new TenantRouletteError('REPLAY_MISMATCH', 'Reduced operations must be ordered, unique and dependency-closed');
  }
  const projections = requested === undefined ? scenario.responseProjections
    : scenario.responseProjections.filter(item => requested.has(item.operationId));

  // Hash canonical JSON in field order. Independently validated worlds may
  // each reach the per-world cap, so do not concatenate the entire plan first.
  const hash = createHash('sha256');
  const add = (item: unknown): void => { hash.update(canonicalJson(item, { maxBytes: maxInputBytes })); };
  const array = (items: readonly unknown[]): void => {
    hash.update('[');
    items.forEach((item, index) => { if (index !== 0) hash.update(','); add(item); });
    hash.update(']');
  };
  hash.update('{"actors":'); array(scenario.actors);
  hash.update(',"id":'); add(scenario.id);
  hash.update(',"operations":'); array(operations);
  hash.update(',"responseProjections":'); array(projections);
  hash.update(',"semantics":'); add(semanticsOf(semantics));
  hash.update(',"sinks":'); array(scenario.sinks);
  hash.update(',"uncontrolledSurfaces":'); array(scenario.uncontrolledSurfaces);
  const w = scenario.worlds;
  hash.update(',"worlds":{"baseline":'); add(w.baseline);
  hash.update(',"changedActorIds":'); array(w.changedActorIds);
  hash.update(',"id":'); add(w.id);
  hash.update(',"protectedActorId":'); add(w.protectedActorId);
  hash.update(',"variant":'); add(w.variant);
  return hash.update('}}').digest('hex');
}
