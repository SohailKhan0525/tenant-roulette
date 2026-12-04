// Synchronized with the approved protocol declaration contract.
import type { IncomingMessage, ServerResponse } from 'node:http';

export type JsonValue = null | boolean | number | string
  | readonly JsonValue[] | { readonly [key: string]: JsonValue };
export type Awaitable<T> = T | Promise<T>;
export type ActorId = string;
export type SinkId = string;
export type OperationId = string;
export type Verdict = 'violation' | 'no-violation-observed' | 'inconclusive'
  | 'invalid' | 'error' | 'cancelled';
export type ProfileId = 'node-cooperative-isolation-v1';

export interface Principal {
  readonly subject: string;
  readonly tenant: string;
}
export interface Actor {
  readonly id: ActorId;
  readonly principal: Principal;
}
export interface AdapterIdentity {
  readonly id: string;
  readonly version: string;
  readonly sourceDigest: string;
}
export interface Provenance {
  readonly adapterId: string;
  readonly source: 'receiver' | 'state-inspector' | 'ingress-boundary'
    | 'sut-asserted';
  readonly surface: string;
}
export type Authority =
  | { readonly kind: 'known'; readonly principal: Principal;
      readonly provenance: Provenance }
  | { readonly kind: 'anonymous'; readonly provenance: Provenance }
  | { readonly kind: 'unknown'; readonly reason: string };
export type Owner =
  | { readonly kind: 'actor'; readonly actorId: ActorId }
  | { readonly kind: 'shared'; readonly ruleId: string }
  | { readonly kind: 'unknown'; readonly reason: string };

export interface World {
  readonly id: string;
  readonly publicData: JsonValue;
  readonly privateData: Readonly<Record<ActorId, JsonValue>>;
  readonly initialSinkState: Readonly<Record<SinkId, ControlledSinkState>>;
}
export interface WorldPair {
  readonly id: string;
  readonly protectedActorId: ActorId;
  readonly changedActorIds: readonly ActorId[];
  readonly baseline: World;
  readonly variant: World;
}
export interface CountRange { readonly min: number; readonly max: number }
export interface EffectRule {
  readonly id: string;
  readonly sinkId: SinkId;
  readonly action: string;
  readonly allowedActorIds: readonly ActorId[];
  readonly allowedRecordKeys?: readonly string[];
  readonly allowedOwners: readonly Owner[];
  readonly attempted: CountRange;
  readonly committed: CountRange;
}
export interface OperationSpec {
  readonly id: OperationId;
  readonly actorId: ActorId;
  readonly action: string;
  readonly input: JsonValue;
  readonly requires: readonly OperationId[];
  readonly bindingKey: string;
  readonly expectedOutcome: {
    readonly kind: 'allowed' | 'denied';
    readonly code: string;
    readonly requiredDataPointers: readonly string[];
  };
  readonly effectRules: readonly EffectRule[];
}
export interface SinkSpec {
  readonly id: SinkId;
  readonly adapter: AdapterIdentity;
  readonly claims: readonly ('attempts' | 'commits' | 'final-state')[];
  readonly visibleToActorIds: readonly ActorId[];
  readonly dataPointers: readonly string[];
  readonly sharedOwnerRuleIds: readonly string[];
  readonly coverage: 'declared-boundary';
}
export interface ResponseProjection {
  readonly operationId: OperationId;
  readonly dataPointers: readonly string[];
}
export interface EffectReceipt {
  readonly sinkId: SinkId;
  readonly effectId: string;
  readonly receiverSequence: number;
  readonly logicalOccurrence: number;
  readonly action: string;
  readonly stage: 'attempted' | 'committed' | 'rejected' | 'rolled-back';
  readonly authority: Authority;
  readonly targetOwner: Owner;
  readonly receiverBinding: string;
  readonly data: JsonValue;
  readonly provenance: Provenance;
}
export interface Outcome {
  readonly kind: 'allowed' | 'denied';
  readonly code: string;
  readonly data: JsonValue;
}
export interface StateSnapshot {
  readonly publicData: JsonValue;
  readonly privateData: Readonly<Record<ActorId, JsonValue>>;
  readonly sinkState: Readonly<Record<SinkId, ControlledSinkState>>;
  readonly receiptWatermarks: Readonly<Record<SinkId, number>>;
  readonly provenance: readonly Provenance[];
}
export interface SinkSeal {
  readonly sinkId: SinkId;
  readonly throughReceiverSequence: number;
}
export interface DrainReceipt {
  readonly pendingWork: number;
  readonly seals: readonly SinkSeal[];
  readonly finalState: StateSnapshot;
}

declare const correlationTicketBrand: unique symbol;
export interface CorrelationTicket {
  readonly [correlationTicketBrand]: true;
}
export interface ObservationBus {
  recordEffect(ticket: CorrelationTicket | undefined,
    receipt: EffectReceipt): void;
  recordUnattributed(reason: string, sinkId: SinkId): void;
}
export interface OperationContext {
  readonly ticket: CorrelationTicket;
  readonly signal: AbortSignal;
  checkpoint(label: string): Promise<void>;
  recordIngress(authority: Authority): void;
}
export interface Invocation {
  readonly operationId: OperationId;
  readonly actorId: ActorId;
  readonly action: string;
  readonly input: JsonValue;
  readonly bindingKey: string;
}
export interface Fixture {
  readonly adapter: AdapterIdentity;
  readInitialState(): Awaitable<StateSnapshot>;
  invoke(request: Invocation, context: OperationContext): Awaitable<Outcome>;
  drain(signal: AbortSignal): Awaitable<DrainReceipt>;
  dispose(): Awaitable<void>;
}
export interface FixtureContext {
  readonly world: World;
  readonly signal: AbortSignal;
  readonly observations: ObservationBus;
}
export type FixtureFactory =
  (context: FixtureContext) => Awaitable<Fixture>;
export interface ScenarioSpec {
  readonly id: string;
  readonly actors: readonly Actor[];
  readonly worlds: WorldPair;
  readonly operations: readonly OperationSpec[];
  readonly sinks: readonly SinkSpec[];
  readonly responseProjections: readonly ResponseProjection[];
  readonly uncontrolledSurfaces: readonly string[];
  readonly createFixture: FixtureFactory;
}
export type CalibrationKind = 'healthy' | 'wrong-authority' | 'foreign-data'
  | 'unauthorized-effect' | 'sink-bypass' | 'missing-ticket'
  | 'ticket-swap' | 'late-effect';
export type FindingCode = 'EFFECT_AUTHORITY_MISMATCH'
  | 'FOREIGN_TARGET' | 'FORBIDDEN_EFFECT' | 'PRIVATE_DATA_INFLUENCE'
  | 'RECEIVER_BINDING_MISMATCH' | 'UNATTRIBUTED_EFFECT'
  | 'OBSERVER_GAP' | 'LATE_EFFECT' | 'DISPATCH_MISMATCH'
  | 'CONTROL_FAILED' | 'WORLD_RELATION_INVALID'
  | 'SCHEDULE_MISMATCH' | 'RESET_UNVERIFIED' | 'DRAIN_INCOMPLETE'
  | 'REPLAY_INCOMPATIBLE' | 'LIMIT_REACHED' | 'FIXTURE_ERROR';
export interface CalibrationCase {
  readonly id: string;
  readonly scenarioId: string;
  readonly kind: CalibrationKind;
  readonly surfaceIds: readonly string[];
  readonly createFixture: FixtureFactory;
  readonly acceptableVerdicts: readonly Verdict[];
  readonly requiredFindingCodes: readonly FindingCode[];
}
export interface IsolationSuite {
  readonly id: string;
  readonly version: string;
  readonly profile: ProfileId;
  readonly scenarios: readonly ScenarioSpec[];
  readonly calibrations: readonly CalibrationCase[];
  readonly sourceFiles: readonly string[];
}
export interface SuiteModuleContext {
  readonly seed: number;
  readonly profile: ProfileId;
}
export type SuiteModuleFactory =
  (context: SuiteModuleContext) => Awaitable<IsolationSuite>;
export interface RunLimits {
  readonly maxSchedules: number;
  readonly maxTrials: number;
  readonly maxShrinkTrials: number;
  readonly trialTimeoutMs: number;
  readonly suiteTimeoutMs: number;
  readonly drainTimeoutMs: number;
  readonly disposeTimeoutMs: number;
  readonly lateObservationMs: number;
  readonly maxReceiptsPerTrial: number;
  readonly maxValueBytes: number;
  readonly maxObservationBytesPerTrial: number;
  readonly maxRetainedEvidenceBytes: number;
  readonly maxReportBytes: number;
}
export interface RunOptions {
  readonly seed?: number;
  readonly limits?: Partial<RunLimits>;
  readonly signal?: AbortSignal;
  readonly shrink?: boolean;
  readonly evidence?: 'summary' | 'synthetic-values';
}
export interface ReplaySemantics {
  readonly lateObservationMs: number;
  readonly comparison: 'exact-json-owned-view-v1';
  readonly scheduler: 'identified-cooperative-gates-v1';
}
export interface GateKey {
  readonly operationId: OperationId;
  readonly label: string;
  readonly occurrence: number;
}
export interface Decision {
  readonly release: GateKey;
  readonly enabled: readonly GateKey[];
}
export interface FindingSignature {
  readonly code: FindingCode;
  readonly scenarioId: string;
  readonly operationId: OperationId | null;
  readonly sinkId: SinkId | null;
  readonly ruleId: string | null;
  readonly surfaceId: string;
  readonly projectionPointer: string | null;
  readonly expectedActorId: ActorId | null;
  readonly observedActorId: ActorId | null;
}
export interface ReplayWitness {
  readonly id: string;
  readonly runId: string;
  readonly schemaVersion: 1;
  readonly profile: ProfileId;
  readonly suiteId: string;
  readonly suiteVersion: string;
  readonly sourceDigest: string;
  readonly planDigest: string;
  readonly reducedPlanDigest: string;
  readonly adapterDigests: Readonly<Record<string, string>>;
  readonly scenarioId: string;
  readonly operationIds: readonly OperationId[];
  readonly decisions: readonly Decision[];
  readonly targetFindingCode: FindingCode;
  readonly targetSignature: FindingSignature;
  readonly semantics: ReplaySemantics;
  readonly originalLimits: RunLimits;
  readonly runtime: { readonly node: string; readonly platform: string;
    readonly arch: string };
  readonly seed: number;
  readonly minimality: 'not-established' | 'one-operation-minimal-tested';
}
export interface Finding {
  readonly id: string;
  readonly code: FindingCode;
  readonly signature: FindingSignature;
  readonly classification: 'violation' | 'incomplete' | 'fixture' | 'observation';
  readonly scenarioId: string;
  readonly operationId?: OperationId;
  readonly sinkId?: SinkId;
  readonly message: string;
  readonly evidenceIds: readonly string[];
}
export interface IsolationReport {
  readonly schemaVersion: 1;
  readonly profile: ProfileId;
  readonly suiteId: string;
  readonly suiteVersion: string;
  readonly verdict: Verdict;
  readonly completed: boolean;
  readonly findings: readonly Finding[];
  readonly witnesses: readonly ReplayWitness[];
  readonly summary: {
    readonly plannedSchedules: number;
    readonly completedSchedules: number;
    readonly trials: number;
    readonly invalidTrials: number;
    readonly incompleteTrials: number;
    readonly calibrationPassed: boolean;
    readonly observedOperations: number;
    readonly observedReceipts: number;
    readonly durationMs: number;
  };
  readonly details: ReportDetails;
}
export type VerificationStatus = 'verified' | 'failed' | 'unknown' | 'not-run';
export type CoverageStatus = 'complete' | 'incomplete' | 'not-observed';
export interface RuntimeIdentity {
  readonly node: string;
  readonly platform: string;
  readonly arch: string;
}
export interface RunIdentity {
  readonly runId: string;
  readonly startedAt: string;
  readonly toolVersion: string;
  readonly profile: ProfileId;
  readonly suiteVersion: string;
  readonly sourceDigest: string;
  readonly planDigest: string;
  readonly adapterDigests: Readonly<Record<string, string>>;
  readonly runtime: RuntimeIdentity;
  readonly seed: number;
  readonly limits: RunLimits;
  readonly executor: 'in-process' | 'subprocess';
  readonly trust: 'trusted-local-code';
  readonly sourceCoverage: 'declared-files-and-lockfile' | 'unverified';
}
export type ListenerObservation = 'two-own-writes' | 'two-overlapping-own-writes';
export interface TrialRecord {
  readonly listenerObservation?: ListenerObservation;
  readonly id: string;
  readonly scenarioId: string;
  readonly worldId: string;
  readonly role: 'control' | 'baseline' | 'baseline-repeat' | 'variant' | 'shrink';
  readonly scheduleId: string;
  readonly verdict: Verdict;
  readonly initialStateStatus: VerificationStatus;
  readonly drainStatus: VerificationStatus;
  readonly disposeStatus: VerificationStatus;
  readonly operationsStarted: number;
  readonly operationsSettled: number;
  readonly receiptsObserved: number;
  readonly decisionTape: readonly Decision[];
  readonly startedAt: string;
  readonly durationMs: number;
  readonly findingIds: readonly string[];
  readonly evidenceIds: readonly string[];
}
export interface CalibrationRecord {
  readonly caseId: string;
  readonly scenarioId: string;
  readonly kind: CalibrationKind;
  readonly surfaceIds: readonly string[];
  readonly adapterDigests: Readonly<Record<string, string>>;
  readonly expectedVerdicts: readonly Verdict[];
  readonly requiredCodes: readonly FindingCode[];
  readonly actualVerdict: Verdict | null;
  readonly actualCodes: readonly FindingCode[];
  readonly status: 'passed' | 'failed' | 'not-run';
  readonly trialIds: readonly string[];
}
export interface SurfaceCoverage {
  readonly surfaceId: string;
  readonly status: CoverageStatus;
}
export interface CoverageRecord {
  readonly scenarioId: string;
  readonly directedActorPair: {
    readonly protectedActorId: ActorId;
    readonly changedActorIds: readonly ActorId[];
  };
  readonly registeredSinks: readonly SinkId[];
  readonly controlledGates: readonly GateKey[];
  readonly uncontrolledSurfaces: readonly string[];
  readonly authorityCoverage: readonly SurfaceCoverage[];
  readonly responseCoverage: readonly SurfaceCoverage[];
  readonly effectCoverage: readonly SurfaceCoverage[];
  readonly initialStateVerified: boolean;
  readonly drainVerified: boolean;
  readonly plannedSchedules: number;
  readonly completedSchedules: number;
  readonly missingEvidence: readonly string[];
  readonly claimScope: string;
}
export type ReportedAuthority =
  | { readonly kind: 'mapped'; readonly actorId: ActorId;
      readonly provenance: Provenance }
  | { readonly kind: 'anonymous'; readonly provenance: Provenance }
  | { readonly kind: 'unmapped'; readonly opaqueLabel: string;
      readonly provenance: Provenance }
  | { readonly kind: 'unknown'; readonly reason: string };
export interface EvidenceRecord {
  readonly id: string;
  readonly trialId: string;
  readonly sequence: number;
  readonly kind: 'ingress' | 'response' | 'effect' | 'state' | 'lifecycle';
  readonly operationId: OperationId | null;
  readonly expectedActorId: ActorId | null;
  readonly observedAuthority: ReportedAuthority | null;
  readonly sinkId: SinkId | null;
  readonly effectId: string | null;
  readonly receiverSequence: number | null;
  readonly logicalOccurrence: number | null;
  readonly effectStage: EffectReceipt['stage'] | null;
  readonly targetOwner: Owner | null;
  readonly bindingStatus: 'matched' | 'mismatched' | 'missing'
    | 'ambiguous' | 'not-applicable';
  readonly provenance: readonly Provenance[];
  readonly late: boolean;
  readonly projectionPointers: readonly string[];
  readonly comparison: 'equal' | 'different' | 'not-compared' | 'unknown';
  readonly safeSummary: string;
  readonly syntheticValue?: JsonValue;
}
export interface ReductionRecord {
  readonly witnessId: string;
  readonly attemptedCandidates: number;
  readonly validCandidates: number;
  readonly invalidCandidates: number;
  readonly inconclusiveCandidates: number;
  readonly acceptedCandidates: number;
  readonly targetFindingCode: FindingCode;
  readonly targetSignature: FindingSignature;
  readonly neighborhood: 'single-operation-deletion';
  readonly minimality: ReplayWitness['minimality'];
  readonly stoppedByBudget: boolean;
  readonly finalOperationIds: readonly OperationId[];
}
export interface ReportDetails {
  readonly identity: RunIdentity;
  readonly trials: readonly TrialRecord[];
  readonly calibration: readonly CalibrationRecord[];
  readonly coverage: readonly CoverageRecord[];
  readonly evidence: readonly EvidenceRecord[];
  readonly reduction: readonly ReductionRecord[];
  readonly stopReason: FindingCode | ErrorCode | 'CANCELLED' | null;
  readonly truncated: boolean;
  readonly privacyMode: 'summary' | 'synthetic-values';
  readonly omittedBenignEvidenceRecords: number;
  readonly warnings: readonly string[];
}
export type ErrorCode = 'INVALID_SUITE' | 'INVALID_WITNESS'
  | 'UNSUPPORTED_PROFILE' | 'UNSUPPORTED_RUNTIME' | 'SCHEMA_LIMIT'
  | 'REPLAY_MISMATCH' | 'WORKER_START_FAILED' | 'WORKER_PROTOCOL_ERROR'
  | 'IO_ERROR' | 'INTERNAL_ERROR';
/** Typed error for invalid inputs, unsupported environments and execution failures. */
export class TenantRouletteError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = 'TenantRouletteError';
    this.code = code;
  }
}

export interface FixtureStateApi {
  readInitialState(): Awaitable<StateSnapshot>;
  drain(signal: AbortSignal): Awaitable<DrainReceipt>;
  dispose(): Awaitable<void>;
}
export interface FunctionFixtureOptions {
  readonly adapter: AdapterIdentity;
  readonly state: FixtureStateApi;
  readonly ingress: (request: Invocation) => Awaitable<Authority>;
  readonly handlers: Readonly<Record<string,
    (request: Invocation, context: OperationContext) => Awaitable<Outcome>>>;
}

export interface LoopbackRequest {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: JsonValue;
}
export interface LoopbackHttpFixtureOptions {
  readonly adapter: AdapterIdentity;
  readonly state: FixtureStateApi;
  readonly route: (request: Invocation) => LoopbackRequest;
  readonly observeIngress: (request: IncomingMessage) => Awaitable<Authority>;
  readonly handler: (request: IncomingMessage, response: ServerResponse,
    context: OperationContext) => Awaitable<void>;
}

export interface ControlledRecord {
  readonly key: string;
  readonly owner: Exclude<Owner, { readonly kind: 'unknown' }>;
  readonly data: JsonValue;
}
export interface ControlledSinkState {
  readonly records: readonly ControlledRecord[];
  readonly committedEffectIds: readonly string[];
  readonly pendingWork: number;
}
