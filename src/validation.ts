import { types } from 'node:util';
import { cloneJson, canonicalJson, equalJson, parseJsonPointer } from './json.js';
import { TenantRouletteError } from './types.js';
import type {
  AdapterIdentity, Actor, CalibrationCase, ControlledRecord, ControlledSinkState,
  EffectRule, FindingCode, FixtureFactory, IsolationSuite, JsonValue, OperationSpec,
  Owner, Provenance, ResponseProjection, ScenarioSpec, SinkSpec, StateSnapshot, Verdict, World,
} from './types.js';

const profile = 'node-cooperative-isolation-v1';
const identifier = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/u;
const blocked = new Set(['__proto__', 'prototype', 'constructor']);
const size = { nodes: 100_000, string: 65_536 };
const encoder = new TextEncoder();

function invalid(path: string, issue: string): never {
  throw new TenantRouletteError('INVALID_SUITE', `${path}: ${issue}`);
}
function record(value: unknown, path: string, fields?: readonly string[], optional?: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || types.isProxy(value)) invalid(path, 'expected a plain record');
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) invalid(path, 'expected a plain record');
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || blocked.has(key) || (fields && !fields.includes(key) && key !== optional)) {
      invalid(path, 'unexpected field');
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) invalid(path, 'expected an enumerable data field');
    result[key] = descriptor.value;
  }
  if (fields && Object.keys(result).length !== fields.length + Number(optional !== undefined && Object.hasOwn(result, optional))) invalid(path, 'required fields missing');
  return result;
}
function array<T>(value: unknown, path: string, max: number, parse: (v: unknown, p: string) => T, min = 0): readonly T[] {
  if (!Array.isArray(value) || types.isProxy(value) || value.length < min || value.length > max) invalid(path, 'invalid list length');
  if (Reflect.ownKeys(value).length !== value.length + 1) invalid(path, 'expected a dense list without extra fields');
  const result: T[] = [];
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) invalid(path, 'expected a dense data list');
    result.push(parse(descriptor.value, `${path}[${i}]`));
  }
  return Object.freeze(result);
}
function boundedString(value: unknown, path: string, max: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > max || encoder.encode(value).length > max) {
    return invalid(path, 'expected a nonempty bounded string');
  }
  return value;
}
function id(value: unknown, path: string): string {
  if (typeof value !== 'string' || !identifier.test(value) || blocked.has(value)) return invalid(path, 'invalid identifier');
  return value;
}
function pick<const T extends string>(value: unknown, path: string, choices: readonly T[]): T {
  if (typeof value !== 'string' || !(choices as readonly string[]).includes(value)) return invalid(path, 'unsupported value');
  return value as T;
}
function count(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return invalid(path, 'expected a nonnegative safe integer');
  return Object.is(value, -0) ? 0 : value;
}
function unique<T>(items: readonly T[], path: string, key: (v: T) => string): readonly T[] {
  if (new Set(items.map(key)).size !== items.length) invalid(path, 'duplicate value');
  return items;
}
function ids(value: unknown, path: string, max: number, min = 0): readonly string[] {
  return unique(array(value, path, max, id, min), path, x => x);
}
function pointers(value: unknown, path: string, min = 0): readonly string[] {
  return unique(array(value, path, 128, (raw, p) => {
    if (typeof raw !== 'string' || raw.length > 4096) return invalid(p, 'invalid JSON pointer');
    try { parseJsonPointer(raw); } catch { return invalid(p, 'invalid JSON pointer'); }
    return raw;
  }, min), path, x => x);
}
function json(value: unknown, path: string): JsonValue {
  try { return cloneJson(value); } catch { return invalid(path, 'invalid JSON data'); }
}
function freeze<T extends object>(value: T): Readonly<T> { return Object.freeze(value); }
function mapping<T>(input: unknown, path: string, max: number, parse: (x: unknown, p: string) => T): Readonly<Record<string, T>> {
  const raw = record(input, path);
  const keys = Object.keys(raw);
  const out = Object.create(null) as Record<string, T>;
  if (keys.length > max) invalid(path, 'too many entries');
  for (const key of keys) out[id(key, path)] = parse(raw[key], path);
  return freeze(out);
}
function sameKeys(input: object, expected: Set<string>, path: string): void {
  const keys = Object.keys(input);
  if (keys.length !== expected.size || keys.some(key => !expected.has(key))) invalid(path, 'unexpected or missing map entries');
}
function checkedAdapter(value: unknown, path: string): AdapterIdentity {
  const r = record(value, path, ['id', 'version', 'sourceDigest']);
  if (typeof r.sourceDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(r.sourceDigest)) invalid(path, 'invalid SHA-256 adapter digest');
  return freeze({ id: id(r.id, path), version: boundedString(r.version, path, 64), sourceDigest: r.sourceDigest });
}
function owner(value: unknown, path: string): ControlledRecord['owner'] {
  const base = record(value, path);
  if (base.kind === 'actor') {
    const r = record(value, path, ['kind', 'actorId']);
    return freeze({ kind: 'actor', actorId: id(r.actorId, path) });
  }
  if (base.kind === 'shared') {
    const r = record(value, path, ['kind', 'ruleId']);
    return freeze({ kind: 'shared', ruleId: id(r.ruleId, path) });
  }
  return invalid(path, 'expected an actor or explicitly shared owner');
}
function controlledSinkState(value: unknown, path: string): ControlledSinkState {
  const r = record(value, path, ['records', 'committedEffectIds', 'pendingWork']);
  const records = unique(array(r.records, path, size.nodes, (entry, p): ControlledRecord => {
    const item = record(entry, p, ['key', 'owner', 'data']);
    return freeze({ key: boundedString(item.key, p, size.string), owner: owner(item.owner, p), data: json(item.data, p) });
  }), path, x => x.key);
  const committedEffectIds = unique(array(r.committedEffectIds, path, 65_536, (effectId, p) => boundedString(effectId, p, 128)), path, x => x);
  return freeze({ records: freeze([...records].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0)), committedEffectIds, pendingWork: count(r.pendingWork, path) });
}
export function validateControlledSinkState(value: unknown): ControlledSinkState {
  return controlledSinkState(value, 'controlled sink state');
}
function provenance(value: unknown, path: string): Provenance {
  const r = record(value, path, ['adapterId', 'source', 'surface']);
  return freeze({
    adapterId: id(r.adapterId, path),
    source: pick(r.source, path, ['receiver', 'state-inspector', 'ingress-boundary', 'sut-asserted']),
    surface: boundedString(r.surface, path, 129),
  });
}
export function validateStateSnapshot(value: unknown): StateSnapshot {
  const path = 'state snapshot';
  const r = record(value, path, ['publicData', 'privateData', 'sinkState', 'receiptWatermarks', 'provenance']);
  const sinkState = mapping(r.sinkState, path, 16, controlledSinkState);
  const receiptWatermarks = mapping(r.receiptWatermarks, path, 16, count);
  sameKeys(receiptWatermarks, new Set(Object.keys(sinkState)), path);
  return freeze({
    publicData: json(r.publicData, path), privateData: mapping(r.privateData, path, 8, json),
    sinkState, receiptWatermarks, provenance: array(r.provenance, path, 128, provenance),
  });
}
export function equalInitialState(snapshot: StateSnapshot, world: World): boolean {
  return equalJson(snapshot.publicData, world.publicData)
    && equalJson(snapshot.privateData, world.privateData)
    && equalJson(snapshot.sinkState, world.initialSinkState)
    && Object.values(snapshot.receiptWatermarks).every(n => n === 0);
}
function actor(value: unknown, path: string): Actor {
  const r = record(value, path, ['id', 'principal']);
  const principal = record(r.principal, path, ['subject', 'tenant']);
  return freeze({ id: id(r.id, path), principal: freeze({
    subject: boundedString(principal.subject, path, 256), tenant: boundedString(principal.tenant, path, 256),
  }) });
}
function sink(value: unknown, path: string): SinkSpec {
  const r = record(value, path, ['id', 'adapter', 'claims', 'visibleToActorIds', 'dataPointers', 'sharedOwnerRuleIds', 'coverage']);
  const claims = unique(array(r.claims, path, 3,
    (x, p) => pick(x, p, ['attempts', 'commits', 'final-state']), 1), path, x => x);
  return freeze({ id: id(r.id, path), adapter: checkedAdapter(r.adapter, path), claims,
    visibleToActorIds: ids(r.visibleToActorIds, path, 8), dataPointers: pointers(r.dataPointers, path),
    sharedOwnerRuleIds: ids(r.sharedOwnerRuleIds, path, 128), coverage: pick(r.coverage, path, ['declared-boundary']),
  });
}
function range(value: unknown, path: string): { readonly min: number; readonly max: number } {
  const r = record(value, path, ['min', 'max']);
  const min = count(r.min, path), max = count(r.max, path);
  if (min > max) invalid(path, 'invalid count range');
  return freeze({ min, max });
}
function effect(value: unknown, path: string): EffectRule {
  const r = record(value, path, ['id', 'sinkId', 'action', 'allowedActorIds', 'allowedOwners', 'attempted', 'committed'], 'allowedRecordKeys');
  const restricted = Object.hasOwn(r, 'allowedRecordKeys');
  if (restricted && (r.sinkId !== 'store' || (r.action !== 'read' && r.action !== 'write')))
    invalid(path, 'record keys require a store read or write rule');
  return freeze({
    id: id(r.id, path), sinkId: id(r.sinkId, path), action: id(r.action, path),
    allowedActorIds: ids(r.allowedActorIds, path, 1, 1),
    allowedOwners: unique(array(r.allowedOwners, path, 128, owner), path, x => x.kind === 'actor' ? `actor:${x.actorId}` : `shared:${x.ruleId}`),
    ...(restricted ? {allowedRecordKeys: unique(array(r.allowedRecordKeys, path, 128,
      (key, p) => boundedString(key, p, 256), 1), path, key => key)} : {}),
    attempted: range(r.attempted, path), committed: range(r.committed, path),
  });
}
function operation(value: unknown, path: string): OperationSpec {
  const r = record(value, path, ['id', 'actorId', 'action', 'input', 'requires', 'bindingKey', 'expectedOutcome', 'effectRules']);
  const e = record(r.expectedOutcome, path, ['kind', 'code', 'requiredDataPointers']);
  const effectRules = unique(array(r.effectRules, path, 256, effect), path, x => x.id);
  unique(effectRules, path, x => `${x.sinkId}:${x.action}`);
  return freeze({
    id: id(r.id, path), actorId: id(r.actorId, path), action: id(r.action, path), input: json(r.input, path),
    requires: ids(r.requires, path, 32), bindingKey: boundedString(r.bindingKey, path, 256),
    expectedOutcome: freeze({ kind: pick(e.kind, path, ['allowed', 'denied']), code: boundedString(e.code, path, 128),
      requiredDataPointers: pointers(e.requiredDataPointers, path) }),
    effectRules,
  });
}
function factory(value: unknown, path: string): FixtureFactory {
  if (typeof value !== 'function') return invalid(path, 'expected a trusted local fixture factory');
  return value as FixtureFactory;
}
function checkedWorld(value: unknown, path: string, actors: Set<string>, sinks: ReadonlyMap<string, SinkSpec>): World {
  // Account for the world as an aggregate before creating per-field copies.
  const data = json(value, path);
  const r = record(data, path, ['id', 'publicData', 'privateData', 'initialSinkState']);
  const privateData = mapping(r.privateData, path, 8, json);
  const initialSinkState = mapping(r.initialSinkState, path, 16, controlledSinkState);
  sameKeys(privateData, actors, path);
  sameKeys(initialSinkState, new Set(sinks.keys()), path);
  const represented = new Set<string>();
  for (const [sinkId, state] of Object.entries(initialSinkState)) {
    if (state.pendingWork !== 0 || state.committedEffectIds.length !== 0) invalid(path, 'initial sink is not pristine');
    const sinkSpec = sinks.get(sinkId);
    if (!sinkSpec) return invalid(path, 'unknown sink');
    for (const row of state.records) {
      if (row.owner.kind === 'actor') {
        if (!actors.has(row.owner.actorId)) invalid(path, 'unknown record owner');
        represented.add(row.owner.actorId);
      } else if (!sinkSpec.sharedOwnerRuleIds.includes(row.owner.ruleId)) invalid(path, 'unknown sharing rule');
    }
  }
  for (const actorId of actors) {
    const privateValue = privateData[actorId];
    if (!represented.has(actorId) || privateValue === undefined || privateValue === null || privateValue === ''
      || (typeof privateValue === 'object' && Object.keys(privateValue).length === 0)) invalid(path, 'actor lacks nonempty private fixture data or records');
  }
  return freeze({ id: id(r.id, path), publicData: json(r.publicData, path), privateData, initialSinkState });
}
function ownerEqual(a: Owner, b: Owner): boolean { return equalJson(a, b); }
function validateRelation(baseline: World, variant: World, actors: Set<string>, changed: Set<string>, path: string): void {
  if (baseline.id === variant.id || !equalJson(baseline.publicData, variant.publicData)) invalid(path, 'world identities or public data invalid');
  for (const actorId of actors) {
    if (equalJson(baseline.privateData[actorId], variant.privateData[actorId]) === changed.has(actorId)) {
      invalid(path, 'actual private-data relation does not match changed actors');
    }
  }
  for (const [sinkId, before] of Object.entries(baseline.initialSinkState)) {
    const after = variant.initialSinkState[sinkId];
    if (!after) return invalid(path, 'missing variant sink');
    const beforeRows = new Map(before.records.map(row => [row.key, row]));
    const afterRows = new Map(after.records.map(row => [row.key, row]));
    for (const key of new Set([...beforeRows.keys(), ...afterRows.keys()])) {
      const a = beforeRows.get(key), b = afterRows.get(key);
      if (a && b && ownerEqual(a.owner, b.owner) && equalJson(a.data, b.data)) continue;
      // A stable key cannot switch owners, even if both owners are foreign.
      if (a && b && !ownerEqual(a.owner, b.owner)) invalid(path, 'world variants changed ownership of an existing record');
      for (const row of [a, b]) {
        if (row && (row.owner.kind !== 'actor' || !changed.has(row.owner.actorId))) {
          invalid(path, 'world variants changed shared or protected inventory');
        }
      }
    }
  }
}
function assertScheduleGraph(operations: readonly OperationSpec[], path: string): void {
  const byId = new Map(operations.map(op => [op.id, op]));
  const pending = new Set<string>();
  const complete = new Set<string>();
  function visit(key: string): void {
    if (complete.has(key)) return;
    if (pending.has(key)) invalid(path, 'cyclic operation dependency');
    const item = byId.get(key);
    if (!item) return invalid(path, 'unknown operation dependency');
    pending.add(key);
    for (const parent of item.requires) visit(parent);
    pending.delete(key);
    complete.add(key);
  }
  for (const key of byId.keys()) visit(key);
}
function scenario(value: unknown, path: string): ScenarioSpec {
  const r = record(value, path, ['id', 'actors', 'worlds', 'operations', 'sinks', 'responseProjections', 'uncontrolledSurfaces', 'createFixture']);
  const actors = unique(array(r.actors, path, 8, actor, 2), path, x => x.id);
  unique(actors, path, x => x.principal.tenant);
  const actorIds = new Set(actors.map(x => x.id));
  const sinks = unique(array(r.sinks, path, 16, sink, 1), path, x => x.id);
  const sinkMap = new Map(sinks.map(x => [x.id, x]));
  for (const s of sinks) {
    if (s.visibleToActorIds.some(key => !actorIds.has(key))) invalid(path, 'unknown sink visibility actor');
  }
  const operations = unique(array(r.operations, path, 32, operation, 1), path, x => x.id);
  unique(operations, path, x => x.bindingKey);
  assertScheduleGraph(operations, path);
  const positive = new Set<string>();
  for (const op of operations) {
    if (!actorIds.has(op.actorId)) invalid(path, 'unknown operation actor');
    for (const rule of op.effectRules) {
      const s = sinkMap.get(rule.sinkId);
      if (!s) return invalid(path, 'unknown effect sink');
      if (rule.allowedActorIds[0] !== op.actorId
        || rule.allowedOwners.some(x => x.kind === 'actor' ? x.actorId !== op.actorId : x.kind !== 'shared' || !s.sharedOwnerRuleIds.includes(x.ruleId))) {
        invalid(path, 'effect policy permits a foreign or undeclared owner or actor');
      }
      if (op.expectedOutcome.kind === 'allowed' && ((rule.attempted.min > 0 && s.claims.includes('attempts'))
        || (rule.committed.min > 0 && s.claims.includes('commits')))) {
        positive.add(op.actorId);
      }
    }
  }
  for (const a of actorIds) if (!positive.has(a)) invalid(path, 'every actor needs a receipt-backed positive operation');
  const operationIds = new Set(operations.map(op => op.id));
  const responseProjections = unique(array(r.responseProjections, path, 32, (x, p): ResponseProjection => {
    const entry = record(x, p, ['operationId', 'dataPointers']);
    const operationId = id(entry.operationId, p);
    if (!operationIds.has(operationId)) invalid(p, 'unknown projected operation');
    return freeze({ operationId, dataPointers: pointers(entry.dataPointers, p, 1) });
  }), path, x => x.operationId);
  const w = record(r.worlds, path, ['id', 'protectedActorId', 'changedActorIds', 'baseline', 'variant']);
  const protectedActorId = id(w.protectedActorId, path);
  const changedActorIds = ids(w.changedActorIds, path, actors.length - 1, 1);
  if (!actorIds.has(protectedActorId) || changedActorIds.some(key => key === protectedActorId || !actorIds.has(key))) {
    invalid(path, 'invalid protected or changed actors');
  }
  const baseline = checkedWorld(w.baseline, path, actorIds, sinkMap);
  const variant = checkedWorld(w.variant, path, actorIds, sinkMap);
  validateRelation(baseline, variant, actorIds, new Set(changedActorIds), path);
  return freeze({
    id: id(r.id, path), actors, worlds: freeze({ id: id(w.id, path), protectedActorId, changedActorIds, baseline, variant }),
    operations, sinks, responseProjections, uncontrolledSurfaces: unique(array(r.uncontrolledSurfaces, path, 128,
      (x, p) => boundedString(x, p, 256)), path, x => x), createFixture: factory(r.createFixture, path),
  });
}
const kinds = ['healthy', 'wrong-authority', 'foreign-data', 'unauthorized-effect', 'sink-bypass', 'missing-ticket', 'ticket-swap', 'late-effect'] as const;
const verdicts = ['violation', 'no-violation-observed', 'inconclusive', 'invalid', 'error', 'cancelled'] as const;
const codes = [
  'EFFECT_AUTHORITY_MISMATCH', 'FOREIGN_TARGET', 'FORBIDDEN_EFFECT', 'PRIVATE_DATA_INFLUENCE',
  'RECEIVER_BINDING_MISMATCH', 'UNATTRIBUTED_EFFECT', 'OBSERVER_GAP', 'LATE_EFFECT', 'DISPATCH_MISMATCH',
  'CONTROL_FAILED', 'WORLD_RELATION_INVALID', 'SCHEDULE_MISMATCH', 'RESET_UNVERIFIED', 'DRAIN_INCOMPLETE',
  'REPLAY_INCOMPATIBLE', 'LIMIT_REACHED', 'FIXTURE_ERROR',
] as const satisfies readonly FindingCode[];
function calibration(value: unknown, path: string, scenarios: ReadonlyMap<string, ScenarioSpec>): CalibrationCase {
  const r = record(value, path, ['id', 'scenarioId', 'kind', 'surfaceIds', 'createFixture', 'acceptableVerdicts', 'requiredFindingCodes']);
  const scenarioId = id(r.scenarioId, path);
  const s = scenarios.get(scenarioId);
  if (!s) return invalid(path, 'unknown calibration scenario');
  const surfaceIds = unique(array(r.surfaceIds, path, 128, (x, p) => {
    const raw = boundedString(x, p, 129);
    const components = raw.split(':');
    if (components.length !== 2) return invalid(p, 'invalid calibration surface');
    const type = pick(components[0], p, ['ingress', 'response', 'effect', 'correlation']);
    const key = id(components[1], p);
    if (type === 'response' && !s.responseProjections.some(projection => projection.operationId === key)) invalid(p, 'unknown response projection');
    if (type === 'effect' && !s.sinks.some(sinkSpec => sinkSpec.id === key)) invalid(p, 'unknown effect sink');
    return raw;
  }, 1), path, x => x);
  const kind = pick(r.kind, path, kinds);
  const acceptableVerdicts = array(r.acceptableVerdicts, path, 1, (x, p) => pick(x, p, verdicts), 1);
  const verdict = acceptableVerdicts[0];
  const requiredFindingCodes = unique(array(r.requiredFindingCodes, path, codes.length, (x, p) => pick(x, p, codes)), path, x => x);
  const has = (x: FindingCode): boolean => requiredFindingCodes.includes(x);
  const direct = (['EFFECT_AUTHORITY_MISMATCH', 'FOREIGN_TARGET', 'FORBIDDEN_EFFECT'] as const).filter(has);
  const choice = (): boolean => Number(has('FORBIDDEN_EFFECT')) + Number(has('FOREIGN_TARGET')) === 1;
  const v = (expected: Verdict, required: FindingCode): boolean => verdict === expected && has(required);
  const valid = {
    healthy: verdict === 'no-violation-observed' && requiredFindingCodes.length === 0,
    'wrong-authority': v('violation', 'EFFECT_AUTHORITY_MISMATCH'),
    'foreign-data': v('violation', 'PRIVATE_DATA_INFLUENCE'),
    'unauthorized-effect': verdict === 'violation' && choice(),
    'sink-bypass': (verdict === 'violation' && direct.length === 1) || v('inconclusive', 'OBSERVER_GAP'),
    'missing-ticket': v('inconclusive', 'UNATTRIBUTED_EFFECT'),
    'ticket-swap': (verdict === 'violation' || verdict === 'inconclusive') && has('RECEIVER_BINDING_MISMATCH'),
    'late-effect': v('violation', 'LATE_EFFECT') && direct.length === 1,
  }[kind];
  if (!valid) invalid(path, 'invalid predetermined calibration finding or verdict');
  return freeze({ id: id(r.id, path), scenarioId, kind, surfaceIds, createFixture: factory(r.createFixture, path),
    acceptableVerdicts, requiredFindingCodes });
}
const canonicalSuites = new WeakSet<object>();
export function defineIsolationSuite(spec: IsolationSuite): IsolationSuite {
  if (typeof spec === 'object' && spec !== null && canonicalSuites.has(spec)) return spec;
  const path = 'suite';
  const r = record(spec, path, ['id', 'version', 'profile', 'scenarios', 'calibrations', 'sourceFiles']);
  if (r.profile !== profile) throw new TenantRouletteError('UNSUPPORTED_PROFILE', 'Unsupported isolation profile');
  const scenarios = unique(array(r.scenarios, path, 16, scenario, 1), path, x => x.id);
  // Group by independently declared principals, not by scenario or actor order.
  const twoActorGroups = new Map<string, Set<string>>();
  for (const s of scenarios) {
    if (s.actors.length !== 2) continue;
    const signature = canonicalJson([...s.actors].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const protectedIds = twoActorGroups.get(signature) ?? new Set<string>();
    protectedIds.add(s.worlds.protectedActorId);
    twoActorGroups.set(signature, protectedIds);
  }
  for (const directions of twoActorGroups.values()) {
    if (directions.size !== 2) invalid(path, 'two-actor suites require both protected/varied directions');
  }
  const scenarioMap = new Map(scenarios.map(s => [s.id, s]));
  const calibrations = unique(array(r.calibrations, path, 128, (x, p) => calibration(x, p, scenarioMap)), path, x => x.id);
  const sourceFiles = unique(array(r.sourceFiles, path, 256, (x, p) => {
    const file = boundedString(x, p, 1024);
    if (file.includes('\\') || /[:\x00-\x1f]/u.test(file)
      || file.split('/').some(part => part === '' || part === '.' || part === '..')) return invalid(p, 'expected a normalized relative source file');
    return file;
  }), path, x => x);
  const suite = freeze<IsolationSuite>({ id: id(r.id, path), version: boundedString(r.version, path, 64), profile, scenarios, calibrations, sourceFiles });
  canonicalSuites.add(suite);
  return suite;
}
