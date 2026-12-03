import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaults } from '../dist/limits.js';

export const schemaNames = ['controlled-sink-state', 'witness', 'report', 'manifest'];
export const schemas = Object.fromEntries(schemaNames.map((name) =>
  [name, JSON.parse(readFileSync(new URL(`../schemas/${name}.schema.json`, import.meta.url), 'utf8'))],
));
const digest = 'a'.repeat(64);
const profile = 'node-cooperative-isolation-v1';
const adapterId = 'memory';
const timestamp = '2026-12-03T00:00:00.123Z';
const runtime = { node: '24.22.3', platform: 'linux', arch: 'x64' };
const runId = '123e4567-e89b-42d3-a456-426614174000';
const gate = { operationId: 'alpha', label: '$dispatch', occurrence: 0 };
const signature = {
  code: 'FOREIGN_TARGET', scenarioId: 'first', operationId: 'alpha', sinkId: 'store',
  ruleId: null, surfaceId: 'effect:store', projectionPointer: null,
  expectedActorId: 'alpha', observedActorId: 'beta',
};
const evidence = {
  id: 'evidence-1', trialId: 'trial-1', sequence: 1, kind: 'effect',
  operationId: 'alpha', expectedActorId: 'alpha', observedAuthority: null,
  sinkId: 'store', effectId: 'synthetic-1', receiverSequence: 1, logicalOccurrence: 1,
  effectStage: 'committed', targetOwner: { kind: 'actor', actorId: 'beta' },
  bindingStatus: 'matched', provenance: [], late: false, projectionPointers: [],
  comparison: 'not-compared', safeSummary: 'Synthetic observation',
};
export const samples = {
  'controlled-sink-state': {
    records: [{ key: 'synthetic', owner: { kind: 'actor', actorId: 'alpha' }, data: [false, { score: 1 }] }],
    committedEffectIds: ['synthetic-1'], pendingWork: 0,
  },
  witness: {
    id: 'witness-1', runId, schemaVersion: 1, profile, suiteId: 'example', suiteVersion: '1.0.0',
    sourceDigest: digest, planDigest: digest, reducedPlanDigest: digest, adapterDigests: { [adapterId]: digest },
    scenarioId: 'first', operationIds: ['alpha'], decisions: [{ release: gate, enabled: [gate] }],
    targetFindingCode: 'FOREIGN_TARGET', targetSignature: signature,
    semantics: { lateObservationMs: 100, comparison: 'exact-json-owned-view-v1', scheduler: 'identified-cooperative-gates-v1' },
    originalLimits: defaults, runtime, seed: 1, minimality: 'not-established',
  },
  report: {
    schemaVersion: 1, profile, suiteId: 'example', suiteVersion: '1.0.0', verdict: 'violation', completed: false,
    findings: [{ id: 'finding-1', code: 'FOREIGN_TARGET', signature, classification: 'violation', scenarioId: 'first',
      operationId: 'alpha', sinkId: 'store', message: 'A synthetic effect targeted an undeclared owner.',
      evidenceIds: ['evidence-1'] }],
    witnesses: [],
    summary: { plannedSchedules: 1, completedSchedules: 0, trials: 1, invalidTrials: 0, incompleteTrials: 1,
      calibrationPassed: false, observedOperations: 1, observedReceipts: 1, durationMs: 2.5 },
    details: {
      identity: { runId, startedAt: timestamp, toolVersion: '0.0.0-dev.0', profile, suiteVersion: '1.0.0',
        sourceDigest: digest, planDigest: digest, adapterDigests: {}, runtime, seed: 1, limits: defaults,
        executor: 'in-process', trust: 'trusted-local-code', sourceCoverage: 'unverified' },
      trials: [{
        id: 'trial-1', scenarioId: 'first', worldId: 'baseline', role: 'baseline', scheduleId: 'schedule-1',
        verdict: 'violation', initialStateStatus: 'verified', drainStatus: 'unknown', disposeStatus: 'verified',
        operationsStarted: 1, operationsSettled: 1, receiptsObserved: 1,
        decisionTape: [{ release: gate, enabled: [gate] }], startedAt: timestamp, durationMs: 2,
        findingIds: ['finding-1'], evidenceIds: ['evidence-1'],
      }],
      calibration: [], coverage: [], evidence: [evidence], reduction: [], stopReason: 'DRAIN_INCOMPLETE',
      truncated: false, privacyMode: 'summary', omittedBenignEvidenceRecords: 0, warnings: [],
    },
  },
  manifest: {
    schemaVersion: 1, profile, suiteId: 'example', suiteVersion: '1.0.0', toolVersion: '0.0.0-dev.0',
    sourceDigest: digest, planDigest: digest, adapterDigests: { [adapterId]: digest }, limits: defaults,
    scenarios: [{
      id: 'first', actorIds: ['alpha','beta'],
      worlds: { id: 'pair', baselineId: 'baseline', variantId: 'variant',
        directedActorPair: { protectedActorId: 'alpha', changedActorIds: ['beta'] } },
      operations: [{ id: 'alpha', actorId: 'alpha', action: 'read', requires: [],
        expectedOutcome: { kind: 'allowed', code: 'ok', requiredDataPointers: ['/value'] }, effectRules: [] }],
      sinks: [{ id: 'store', adapter: { id: adapterId, version: '1.0.0', sourceDigest: digest }, claims: ['attempts'],
        visibleToActorIds: ['alpha'], dataPointers: ['/value'], sharedOwnerRuleIds: [], coverage: 'declared-boundary' }],
      responseProjections: [{ operationId: 'alpha', dataPointers: ['/value'] }], uncontrolledSurfaces: [],
    }],
    sourceFiles: [{ path: 'fixtures/account.mjs', sha256: digest }],
  },
};
export const rejectedSamples = {
  'controlled-sink-state': [
    { ...samples['controlled-sink-state'], records: [{ key: 'x', owner: { kind: 'unknown' }, data: 1 }] },
    { ...samples['controlled-sink-state'], committedEffectIds: ['repeat', 'repeat'] },
    { ...samples['controlled-sink-state'], records: [{ key: 'x', owner: { kind: 'actor', actorId: 'a' },
      data: JSON.parse('{"__proto__":1}') }] },
  ],
  witness: [
    { ...samples.witness, url: 'https://example.invalid/fixture.mjs' },
    { ...samples.witness, command: ['run'] },
    { ...samples.witness, schemaVersion: 2 },
    { ...samples.witness, decisions: [{ release: { ...gate, occurrence: 1 }, enabled: [gate] }] },
  ],
  report: [
    { ...samples.report, verdict: 'no-violation-observed' },
    { ...samples.report, findings: [] },
    { ...samples.report, details: { ...samples.report.details, evidence: [{ ...evidence, syntheticValue: 3 }] } },
  ],
  manifest: [
    { ...samples.manifest, sourceFiles: [{ path: '../secrets.json', sha256: digest }] },
    { ...samples.manifest, sourceFiles: [{ path: 'x/../secrets.json', sha256: digest }] },
    { ...samples.manifest, sourceFiles: [{ path: 'C:\\secrets.json', sha256: digest }] },
    { ...samples.manifest, sourceFiles: [{ path: '/home/secrets.json', sha256: digest }] },
    { ...samples.manifest, fixture: 'fixtures/account.mjs' },
  ],
};

function traverse(x, visit) {
  if (Array.isArray(x)) {
    for (const i of x) traverse(i, visit);
  } else if (x && typeof x === 'object') {
    visit(x);
    for (const i of Object.values(x)) traverse(i, visit);
  }
}

test('all versioned Draft 2020-12 schema definitions are closed and refs are self-contained', () => {
  assert.equal(new Set(Object.values(schemas).map((x) => x.$id)).size, 4);
  for (const [name, schema] of Object.entries(schemas)) {
    assert.equal(schema.$id, `urn:unhinged-labs:tenant-roulette:v1:${name}`);
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.additionalProperties, false);
    traverse(schema, (part) => {
      if (Object.hasOwn(part, '$ref')) {
        assert.match(part.$ref, /^#\/\$defs\/[a-zA-Z]+$/);
        assert.ok(Object.hasOwn(schema.$defs, part.$ref.split('/').at(-1)));
      }
      if (part.type === 'object') {
        assert.ok(Object.hasOwn(part, 'additionalProperties'));
        if (part.properties) assert.equal(part.additionalProperties, false);
        else assert.ok(part.propertyNames && part.maxProperties > 0);
      }
    });
  }
});

test('standalone and embedded witnesses agree, while identity/limit fields match runtime defaults', () => {
  const { $schema, $id, title, $defs, ...body } = schemas.witness;
  assert.deepEqual(body, schemas.report.$defs.witness);
  for (const [key, definition] of Object.entries($defs)) {
    assert.deepEqual(definition, schemas.report.$defs[key]);
  }
  assert.deepEqual(Object.keys(defaults).sort(), Object.keys(schemas.report.$defs.runLimits.properties).sort());
  assert.equal(schemas.witness.properties.schemaVersion.const, 1);
  assert.equal(schemas.witness.properties.profile.$ref, '#/$defs/profile');
  assert.equal(schemas.witness.$defs.profile.const, profile);
  assert.ok(!schemas.witness.properties.suiteFile && !schemas.witness.properties.command);
});

test('witness parser accepts the documented witness and rejects inert-data boundary violations', async () => {
  const { parseReplayWitness } = await import('../dist/witness.js');
  const parsed = parseReplayWitness(JSON.stringify(samples.witness));
  assert.equal(parsed.targetSignature.code, samples.witness.targetFindingCode);
  for (const rejected of rejectedSamples.witness) {
    assert.throws(() => parseReplayWitness(JSON.stringify(rejected)), {code:'INVALID_WITNESS'});
  }
});
