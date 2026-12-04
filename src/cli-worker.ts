// Internal one-worker transport for explicitly selected trusted local test code.
import { createWriteStream } from 'node:fs';
import { Socket } from 'node:net';
import { pathToFileURL } from 'node:url';
import { flushWorkerLogs } from './flush-worker-logs.js';
import {ownedEntry,verifyOwnedSource} from './owned-source.js';
import {ownedWritesRunner} from './owned-loopback.js';
import type {TrialRunner} from './trial-executor.js';
import { inspectedNotesRunner } from './inspected-notes-runner.js';
import * as api from './index.js';
import { resolveLimits } from './limits.js';
import { identifySources } from './identity.js';
import { makeIsolatedTrialRunner, verifyEntry } from './isolated-trial.js';
import { TenantRouletteError, type IsolationReport, type RunOptions, type SuiteModuleFactory } from './types.js';
import { parseReplayWitness } from './witness.js';

interface Request {
  readonly suite: string;
  readonly mode: 'check' | 'replay';
  readonly options: RunOptions;
  readonly witness?: unknown;
  readonly admitUntil: number;
}
const invalidCodes = new Set(['INVALID_SUITE', 'INVALID_WITNESS', 'UNSUPPORTED_PROFILE',
  'UNSUPPORTED_RUNTIME', 'SCHEMA_LIMIT', 'REPLAY_MISMATCH']);
const failure = (error: unknown) => error instanceof TenantRouletteError && invalidCodes.has(error.code)
  ? { type: 'failure', verdict: 'invalid', code: error.code }
  : { type: 'failure', verdict: 'error', code: 'INTERNAL_ERROR' };

const cancelled=new AbortController();
const cancellation = new Socket({fd:4,readable:true,writable:false});
cancellation.once('data', () => cancelled.abort());
cancellation.once('end', () => cancelled.abort());
cancellation.once('error', () => cancelled.abort());
cancellation.unref();
process.once('SIGINT',()=>cancelled.abort());
process.once('SIGTERM',()=>cancelled.abort());

async function run(): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const item of process.stdin) {
    const chunk = Buffer.isBuffer(item) ? item : Buffer.from(item);
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new TenantRouletteError('SCHEMA_LIMIT', 'Worker request was too large');
    chunks.push(chunk);
  }
  const req = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Request;
  const witness = req.mode === 'replay' ? parseReplayWitness(req.witness) : undefined;
  const options:RunOptions={...req.options,signal:cancelled.signal};
  resolveLimits(options.limits);
  // The path comes from an explicit CLI argument verified as a local .mjs/.js by the supervisor.
  const entry=await verifyEntry(req.suite);
  if(entry.path===ownedEntry)await verifyOwnedSource();
  let createSuite: unknown, inspector: unknown, markerControl: unknown;
  try { ({default:createSuite, inspectedNotes:inspector, notesMarkerControl:markerControl}=await import(pathToFileURL(entry.path).href)); }
  catch { throw new TenantRouletteError('INVALID_SUITE', 'Could not import the suite module'); }
  if (typeof createSuite !== 'function') throw new TenantRouletteError('INVALID_SUITE', 'No default suite factory');
  let suite;
  try { suite = await (createSuite as SuiteModuleFactory)({ profile: 'node-cooperative-isolation-v1',
    seed: witness?.seed ?? options.seed ?? 1 }); }
  catch { throw new TenantRouletteError('INVALID_SUITE', 'Suite factory failed'); }
  const checked=api.defineIsolationSuite(suite);
  const entryAfterLoad=await verifyEntry(req.suite);
  if(entryAfterLoad.path!==entry.path||entryAfterLoad.entryDigest!==entry.entryDigest)
    throw new TenantRouletteError('REPLAY_MISMATCH','Suite entry changed during initialization.');
  const identity=entry.path===ownedEntry?await verifyOwnedSource():await identifySources(checked);
  const markers:unknown[]=markerControl===undefined?[]:Array.isArray(markerControl)?markerControl:[markerControl];
  if(markerControl!==undefined && (typeof inspector!=='function' || markers.length<1 || markers.length>2))
    throw new TenantRouletteError('INVALID_SUITE','Invalid notes marker calibration declaration.');
  const markerIds:string[]=[];
  const markerScenarios=new Set<string>();
  for(const id of markers){
    const control=checked.calibrations.find(c=>c.id===id && c.kind==='sink-bypass' &&
      c.surfaceIds.length===1 && c.surfaceIds[0]==='effect:notes');
    if(typeof id!=='string'||!control||markerScenarios.has(control.scenarioId))
      throw new TenantRouletteError('INVALID_SUITE','Invalid notes marker calibration declaration.');
    markerScenarios.add(control.scenarioId);
    markerIds.push(id);
  }
  const seed=witness?.seed??options.seed??1;
  const runner:TrialRunner=entry.path===ownedEntry?ownedWritesRunner(checked,seed,identity.digest,entry.entryDigest):inspector!==undefined?inspectedNotesRunner(entry,seed,checked,identity,inspector,markerIds):makeIsolatedTrialRunner(entry.path,witness?.seed??options.seed??1,
    identity.verified?identity.digest:undefined);
  const report:IsolationReport=witness
    ?await api.replayWithTrialExecutor(checked,witness,options,runner)
    :await api.runWithTrialExecutor(checked,options,runner,req.admitUntil);
  return {type:'report',report};
}

void run().catch(failure).then(async (message) => {
  cancellation.destroy();
  await flushWorkerLogs();
  const channel = createWriteStream('', { fd: 3, autoClose: true });
  channel.once('error', () => process.exit(1));
  channel.once('close', () => process.exit(0));
  channel.end(JSON.stringify(message), 'utf8');
}).catch(() => { process.exit(1); });
