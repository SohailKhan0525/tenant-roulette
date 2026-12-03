import {TenantRouletteError, type RunLimits} from './types.js';

export const defaults: Readonly<RunLimits> = Object.freeze({
  maxSchedules: 100, maxTrials: 1_000, maxShrinkTrials: 100,
  trialTimeoutMs: 10_000, suiteTimeoutMs: 120_000, drainTimeoutMs: 2_000,
  disposeTimeoutMs: 1_000, lateObservationMs: 100, maxReceiptsPerTrial: 4_096,
  maxValueBytes: 65_536, maxObservationBytesPerTrial: 8_388_608,
  maxRetainedEvidenceBytes: 33_554_432, maxReportBytes: 1_048_576,
});

export const hardLimits: Readonly<RunLimits> = Object.freeze({
  maxSchedules: 1_000, maxTrials: 5_000, maxShrinkTrials: 1_000,
  trialTimeoutMs: 60_000, suiteTimeoutMs: 600_000, drainTimeoutMs: 10_000,
  disposeTimeoutMs: 10_000, lateObservationMs: 2_000, maxReceiptsPerTrial: 65_536,
  maxValueBytes: 1_048_576, maxObservationBytesPerTrial: 33_554_432,
  maxRetainedEvidenceBytes: 134_217_728, maxReportBytes: 16_777_216,
});

export const profileCaps = Object.freeze({
  actors: 8, operations: 32, sinks: 16, scenarios: 16, calibrations: 128,
  checkpointsPerOperation: 64, jsonDepth: 32, jsonNodes: 100_000,
  retainedTrialNodes: 500_000, retainedControllerNodes: 1_000_000,
  identifierLength: 64, jsonStringBytes: 65_536, worldBytes: 1_048_576,
  workerLogBytes: 131_072, workerFrameBytes: 131_072, workerQueueFrames: 256,
  workerBufferedBytes: 4_194_304, fixtureWorkers: 1,
});

const floor: Partial<RunLimits> = {
  maxShrinkTrials: 0, lateObservationMs: 0, maxValueBytes: 1_024,
  maxObservationBytesPerTrial: 1_048_576, maxReportBytes: 262_144,
};

export function resolveLimits(input: Partial<RunLimits> = {}): Readonly<RunLimits> {
  if (!input || typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    throw new TenantRouletteError('INVALID_SUITE', 'Limits must be a plain record');
  }
  const result = {...defaults};
  for (const [key,descriptor] of Object.entries(Object.getOwnPropertyDescriptors(input))) {
    if (!Object.hasOwn(defaults, key) || !Object.hasOwn(descriptor,'value'))
      throw new TenantRouletteError('INVALID_SUITE','Unknown or invalid limit');
    const k = key as keyof RunLimits;
    const n: unknown = descriptor.value;
    if (typeof n !== 'number' || !Number.isSafeInteger(n) ||
        n < (floor[k] ?? 1) || n > hardLimits[k]) {
      throw new TenantRouletteError('INVALID_SUITE',`Invalid limit: ${k}`);
    }
    result[k] = n;
  }
  if (result.trialTimeoutMs <= result.drainTimeoutMs + result.disposeTimeoutMs + result.lateObservationMs ||
      result.suiteTimeoutMs < result.trialTimeoutMs ||
      result.maxObservationBytesPerTrial < result.maxValueBytes ||
      result.maxRetainedEvidenceBytes < 2 * result.maxObservationBytesPerTrial + result.maxReportBytes)
    throw new TenantRouletteError('INVALID_SUITE', 'Incompatible limits');
  return Object.freeze(result);
}
