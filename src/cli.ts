#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, link, open, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, parse, resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { defaults, profileCaps, resolveLimits } from './limits.js';
import { parseReplayWitness } from './witness.js';
import { validateIsolationReport } from './report.js';
import version from './version.js';
import {ownedEntry} from './owned-source.js';
import type { IsolationReport, ReplayWitness, RunLimits, RunOptions, Verdict } from './types.js';

const exits: Readonly<Record<Verdict, number>> = Object.freeze({
  'no-violation-observed': 0, violation: 1, invalid: 2, error: 3, inconclusive: 4, cancelled: 130,
});
const help = `Usage: tenant-roulette <command> [options]

check <suite.mjs> [--seed <uint32>] [--json] [--professional] [--shrink]
  [--max-schedules <n>] [--max-trials <n>] [--timeout-ms <n>] [--trial-timeout-ms <n>]
  [--include-synthetic-values] [--out-dir <directory>] [--force]
replay <witness.json> --suite <suite.mjs> [--json] [--professional] [--out-dir <directory>] [--force]
explain <report.json> [--professional]
schema <manifest|report|witness|controlled-sink-state>
--help | --version

Executables must be explicitly selected, trusted local fixtures using synthetic data.
The CLI supervises one process per run. It is not a security sandbox.
`;
const schemas = new Set(['manifest','report','witness','controlled-sink-state']);
const booleans = new Set(['json','professional','shrink','include-synthetic-values','force']);
const values = new Set(['seed','suite','out-dir','max-schedules','max-trials','timeout-ms','trial-timeout-ms']);
const numericFlags = {
  'max-schedules': 'maxSchedules', 'max-trials': 'maxTrials',
  'timeout-ms': 'suiteTimeoutMs', 'trial-timeout-ms': 'trialTimeoutMs',
} as const;
const diagnostics: Readonly<Record<string, string>> = Object.freeze({
  INVALID_ARGUMENT: 'Check the command, file selections and flags. See --help.',
  INVALID_SUITE: 'The selected local suite could not be loaded or failed validation.',
  INVALID_WITNESS: 'The selected replay witness failed validation.',
  INVALID_REPORT: 'The input is not a valid version 1 isolation report.',
  UNSUPPORTED_PROFILE: 'The selected profile is not supported.',
  UNSUPPORTED_RUNTIME: 'The current Node version is not supported.',
  SCHEMA_LIMIT: 'The input exceeds the bounded schema limits.',
  REPLAY_MISMATCH: 'The witness is incompatible with the selected suite, plan or runtime.',
  WORKER_START_FAILED: 'The local fixture worker could not be started.',
  WORKER_PROTOCOL_ERROR: 'The worker did not produce a valid bounded final report.',
  INTERNAL_ERROR: 'The fixture worker failed without a validated final report.',
  WORKER_DEADLINE: 'The worker did not return a final report before the deadline; observation is incomplete.',
  WORKER_LOG_LIMIT: 'The worker exceeded its log budget; observation is incomplete.',
  WORKER_OUTPUT_LIMIT: 'The worker exceeded its result budget; observation is incomplete.',
  CANCELLED: 'The process was cancelled before a final report was available.',
  IO_ERROR: 'The selected output could not be written safely; no replacement is claimed.',
});
class CliError extends Error {
  constructor(public readonly code: string) { super(code); }
}
type Flags = ReadonlyMap<string, string | true>;
type Message =
  | { readonly type: 'report'; readonly report: IsolationReport }
  | { readonly type: 'failure'; readonly verdict: Exclude<Verdict, 'no-violation-observed' | 'violation'>;
    readonly code: string };

const fail = (verdict: 'invalid'|'error'|'inconclusive'|'cancelled', code: string): Message =>
  ({ type: 'failure', verdict, code });
const invalid = (code = 'INVALID_ARGUMENT'): never => { throw new CliError(code); };
function split(args: readonly string[], allowed: readonly string[]): { args: string[]; flags: Flags } {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  let literal = false;
  for (let i = 0; i < args.length; i++) {
    const item = args[i]!;
    if (!literal && item === '--') { literal = true; continue; }
    if (literal || !item.startsWith('-')) { positional.push(item); continue; }
    const key = item.slice(2);
    if (!item.startsWith('--') || !allowed.includes(key) || flags.has(key)) invalid();
    if (booleans.has(key)) flags.set(key, true);
    else if (values.has(key)) {
      const arg = args[++i];
      if (!arg || arg.startsWith('-')) invalid();
      else flags.set(key, arg);
    } else invalid();
  }
  return { args: positional, flags };
}
function uint(text: string, max: number): number {
  if (!/^(0|[1-9]\d{0,9})(?![\s\S])/u.test(text) || Number(text) > max) invalid();
  return Number(text);
}
function localPath(path: string): string {
  if (!path || path.includes('\0') || /^[\\/]{2}/u.test(path) ||
      (/^[a-z][a-z\d+.-]*:/iu.test(path) && !(process.platform === 'win32' && /^[a-z]:[\\/]/iu.test(path)))) invalid();
  return resolve(path);
}
async function regularFile(path: string, type: 'module'|'json'): Promise<string> {
  const input = localPath(path);
  if (!(type === 'module' ? /\.m?js$/iu : /\.json$/iu).test(input)) invalid();
  try {
    const canonical = await realpath(input);
    if ((input===ownedEntry || canonical===ownedEntry) && input!==canonical) invalid();
    if (!(await stat(canonical)).isFile()) invalid();
    if (type === 'module' && !/\.m?js$/iu.test(canonical)) invalid();
    return localPath(canonical);
  } catch { return invalid(); }
}
async function readText(path: string | URL, cap: number): Promise<string> {
  const handle = await open(path, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > cap) invalid('SCHEMA_LIMIT');
    const bytes = Buffer.alloc(info.size + 1);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total !== info.size) invalid('SCHEMA_LIMIT');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, total));
  } finally { await handle.close(); }
}
const safe = (text: unknown): string => typeof text === 'string'
  ? text.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 160) : '';
const plain = (value: unknown): value is Record<string, unknown> => typeof value === 'object'
  && value !== null && !Array.isArray(value);

// Final-only transport validates shape and references, not independently streamed evidence.
function transportReport(value: unknown): IsolationReport {
  try {
    const report = validateIsolationReport(value);
    if (!/^[a-z0-9-]{1,64}(?![\s\S])/iu.test(report.details.identity.runId)) invalid('INVALID_REPORT');
    return report;
  } catch { return invalid('INVALID_REPORT'); }
}

function diagnose(message: Message, json: boolean, professional: boolean): number {
  if (message.type === 'failure') {
    const explanation = diagnostics[message.code] ?? diagnostics.INTERNAL_ERROR!;
    const body = { type: 'cli-diagnostic', verdict: message.verdict, completed: false,
      code: message.code, message: explanation };
    if (json) process.stdout.write(JSON.stringify(body) + '\n');
    else process.stderr.write(explanation + '\n');
    return exits[message.verdict];
  }
  const report = message.report;
  if (json) process.stdout.write(JSON.stringify(report) + '\n');
  else {
    const label = professional ? 'Isolation check' : 'Tenant roulette isolation check';
    process.stdout.write(`${label}: ${report.verdict}${report.completed ? '' : ' (incomplete)'}\n`);
    for (const finding of report.findings.slice(0, 30)) {
      process.stdout.write(`  ${safe(finding.code)} • ${safe(finding.scenarioId)}` +
        (finding.operationId ? ` / ${safe(finding.operationId)}` : '') + '\n');
    }
    if (report.findings.length > 30) process.stdout.write('  More findings are available in JSON.\n');
    if (report.verdict === 'no-violation-observed') process.stdout.write('Bounded evidence, not a guarantee of isolation.\n');
    const cause = safe(report.details.stopReason);
    if (cause) process.stdout.write(`Stopped: ${cause}\n`);
  }
  return exits[report.verdict];
}

function supervise(suite: string, options: RunOptions, limits: Readonly<RunLimits>, witness?: ReplayWitness): Promise<Message> {
  return new Promise(resolveMessage => {
    const env: NodeJS.ProcessEnv = {};
    for (const key of ['PATH','Path','SYSTEMROOT','SystemRoot','WINDIR','TEMP','TMP','TMPDIR','LANG','LC_ALL']) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    // No shell, no inherited loaders/inspect flags, no arbitrary executable selected by input.
    const child = spawn(process.execPath, ['--max-old-space-size=256', fileURLToPath(new URL('./cli-worker.js', import.meta.url))],
      { stdio: ['pipe', 'pipe', 'pipe', 'pipe', 'pipe'], env, windowsHide: true, detached: process.platform !== 'win32' });
    const wire = child.stdio[3] as Readable;
    const cancellation = child.stdio[4] as Writable;
    cancellation.on('error', () => { /* The bounded hard-stop timer remains active. */ });
    child.once('exit', () => cancellation.destroy());
    const buffers: Buffer[] = [];
    let bytes = 0;
    let stop: Message | undefined;
    let closingTimer: ReturnType<typeof setTimeout> | undefined;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    function cleanup(): void {
      clearTimeout(timer);
      if (closingTimer) clearTimeout(closingTimer);
      if (graceTimer) clearTimeout(graceTimer);
      process.removeListener('SIGINT', interrupt);
      process.removeListener('SIGTERM', interrupt);
    }
    function signalOwned(signal: 'SIGTERM'|'SIGKILL'): void {
      const pid=child.pid;
      if(pid!==undefined&&process.platform!=='win32') {
        try{process.kill(-pid,signal);return;} catch {/* Group may have exited. */}
      }
      try{child.kill(signal);}catch{/* Child already gone. */}
    }
    function kill(message: Message,graceful=false): void {
      if (stop) return;
      stop = message;
      if (graceful) {
        // Give the supervisor time to reap its own trial process on every OS.
        // A pipe works on Windows without assuming SIGTERM is catchable there.
        cancellation.end(Buffer.from([1]));
        graceTimer = setTimeout(() => signalOwned('SIGKILL'),650);
      } else signalOwned('SIGKILL');
      // The process normally closes promptly. Do not hang forever on inherited pipe handles.
      closingTimer = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.stdin?.destroy();
        wire.destroy();
        cancellation.destroy();
        child.unref();
        cleanup();
        resolveMessage(message);
      }, 1250);
    }
    function interrupt(): void { kill(fail('cancelled', 'CANCELLED'),true); }
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    // Stop admitting check trials with 20% of the suite budget (at most 2s)
    // left for in-flight work, worker cleanup, and report validation/transport.
    // The parent watchdog remains authoritative if any of those stages stalls.
    const admitUntil = Date.now() + limits.suiteTimeoutMs - Math.min(2000, Math.floor(limits.suiteTimeoutMs / 5));
    const timer = setTimeout(() => kill(fail('inconclusive', 'WORKER_DEADLINE'),true), limits.suiteTimeoutMs);
    for (const stream of [child.stdout, child.stderr]) {
      let logBytes = 0;
      stream?.on('data', (data: Buffer) => {
        logBytes += data.length;
        if (logBytes > profileCaps.workerLogBytes) kill(fail('inconclusive', 'WORKER_LOG_LIMIT'));
      }).on('error', () => { kill(fail('error', 'WORKER_PROTOCOL_ERROR')); });
    }
    wire.on('data', (data: Buffer) => {
      if (stop && !graceTimer) return;
      bytes += data.length;
      if (bytes > limits.maxReportBytes + 128) {
        if(stop) signalOwned('SIGKILL'); else kill(fail('inconclusive', 'WORKER_OUTPUT_LIMIT'));
      }
      else buffers.push(data);
    }).on('error', () => { kill(fail('error', 'WORKER_PROTOCOL_ERROR')); });
    child.once('error', () => { stop ??= fail('error', 'WORKER_START_FAILED'); });
    child.once('close', (code) => {
      cleanup();
      if (stop) {
        if(code===0&&bytes<=limits.maxReportBytes+128) {
          try {
            const data:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(buffers)));
            if(plain(data)&&data.type==='report'){
              const report=transportReport(data.report);
              if(report.verdict==='violation'&&Buffer.byteLength(JSON.stringify(report))<=limits.maxReportBytes)
                return resolveMessage({type:'report',report});
            }
          }catch{/* A partial stream must not become a verdict. */}
        }
        return resolveMessage(stop);
      }
      if (code !== 0) return resolveMessage(fail('error', 'WORKER_PROTOCOL_ERROR'));
      try {
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(buffers));
        const data: unknown = JSON.parse(raw);
        if (!plain(data)) return resolveMessage(fail('error','WORKER_PROTOCOL_ERROR'));
        if (data.type === 'report') {
          const report = transportReport(data.report);
          if (Buffer.byteLength(JSON.stringify(report)) > limits.maxReportBytes)
            return resolveMessage(fail('inconclusive', 'WORKER_OUTPUT_LIMIT'));
          return resolveMessage({ type: 'report', report });
        }
        if (data.type === 'failure' && (data.verdict === 'invalid' || data.verdict === 'error') &&
            typeof data.code === 'string' && Object.hasOwn(diagnostics, data.code))
          return resolveMessage(fail(data.verdict, data.code));
        return resolveMessage(fail('error','WORKER_PROTOCOL_ERROR'));
      } catch { resolveMessage(fail('error','WORKER_PROTOCOL_ERROR')); }
    });
    child.stdin?.on('error', () => { /* Child may exit before consuming a rejected payload. */ });
    child.stdin?.end(JSON.stringify({ suite, mode: witness ? 'replay' : 'check', options, witness, admitUntil }));
  });
}

async function outFile(directory: string, name: string, artifact: unknown, force: boolean, inputPaths: readonly string[]): Promise<void> {
  if (basename(name) !== name || !/^(report|witness)-[a-z0-9-]+\.json$/iu.test(name))
    throw new CliError('IO_ERROR');
  const target = join(directory, name);
  const comparable = (p: string) => process.platform === 'win32' ? p.toLowerCase() : p;
  if (inputPaths.some(input => comparable(input) === comparable(target))) throw new CliError('IO_ERROR');
  const scratch = join(directory, `.tenant-roulette-${randomUUID()}.tmp`);
  try {
    await writeFile(scratch, JSON.stringify(artifact) + '\n', { flag: 'wx', mode: 0o600 });
    try { await link(scratch, target); }
    catch (error) {
      if (!force || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const before = await lstat(target);
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) throw new CliError('IO_ERROR');
      const existing: unknown = JSON.parse(await readText(target, defaults.maxReportBytes));
      if (name.startsWith('report-')) {
        const old = transportReport(existing);
        if (name !== `report-${old.details.identity.runId}.json`) throw new CliError('IO_ERROR');
      } else {
        const old = parseReplayWitness(existing);
        if (name !== `witness-${old.runId}-${old.id}.json`) throw new CliError('IO_ERROR');
      }
      const after = await lstat(target);
      if (!after.isFile() || before.ino !== after.ino || before.dev !== after.dev || before.mtimeMs !== after.mtimeMs)
        throw new CliError('IO_ERROR');
      await rename(scratch, target);
    }
  } finally { await rm(scratch, { force: true }).catch(() => undefined); }
}

async function main(argv: readonly string[]): Promise<number> {
  const cmd = argv[0];
  // Preserve machine-readable diagnostics even when argument parsing fails.
  const json = argv.includes('--json');
  const professional = argv.includes('--professional');
  try {
    if (argv.length === 0 || (argv.length === 1 && cmd === '--help')) {
      process.stdout.write(help); return 0;
    }
    if (argv.length === 1 && cmd === '--version') { process.stdout.write(version + '\n'); return 0; }
    if (cmd === 'schema') {
      if (argv.length !== 2 || !schemas.has(argv[1]!)) return invalid();
      try {
        const schema = await readText(new URL(`../schemas/${argv[1]}.schema.json`, import.meta.url), 1048576);
        process.stdout.write(JSON.stringify(JSON.parse(schema), null, 2) + '\n'); return 0;
      } catch { return diagnose(fail('error', 'IO_ERROR'), json, professional); }
    }
    if (cmd === 'explain') {
      const parsed = split(argv.slice(1), ['professional']);
      if (parsed.args.length !== 1) return invalid();
      try {
        const report = transportReport(JSON.parse(await readText(await regularFile(parsed.args[0]!, 'json'), 16777216)));
        diagnose({ type: 'report', report }, false, professional);
        return 0;
      } catch { return invalid('INVALID_REPORT'); }
    }
    if (cmd !== 'check' && cmd !== 'replay') return invalid();
    const common = ['json','professional','out-dir','force'];
    const parsed = split(argv.slice(1), cmd === 'check'
      ? [...common, 'seed','shrink','include-synthetic-values',...Object.keys(numericFlags)]
      : [...common, 'suite']);
    if (parsed.args.length !== 1 || (parsed.flags.has('force') && !parsed.flags.has('out-dir'))) return invalid();
    let witness: ReplayWitness | undefined;
    let witnessInput: string | undefined;
    let suite;
    if (cmd === 'replay') {
      const selected = parsed.flags.get('suite');
      if (typeof selected !== 'string') return invalid();
      try {
        witnessInput = await regularFile(parsed.args[0]!, 'json');
        witness = parseReplayWitness(await readText(witnessInput, 1048576));
      }
      catch { return invalid('INVALID_WITNESS'); }
      suite = await regularFile(selected, 'module');
    } else suite = await regularFile(parsed.args[0]!, 'module');
    const seedFlag = parsed.flags.get('seed');
    const limits: { -readonly [K in keyof RunLimits]?: number } = {};
    for (const [flag, field] of Object.entries(numericFlags)) {
      const raw = parsed.flags.get(flag);
      if (typeof raw === 'string') limits[field] = uint(raw, 0xffffffff);
    }
    let resolved: Readonly<RunLimits>;
    try { resolved = resolveLimits(witness?.originalLimits ?? limits); }
    catch { return invalid('INVALID_ARGUMENT'); }
    const options: RunOptions = {
      ...(typeof seedFlag === 'string' ? { seed: uint(seedFlag, 0xffffffff) } : {}),
      ...(witness ? {} : { limits }),
      ...(parsed.flags.has('shrink') ? { shrink: true } : {}),
      ...(parsed.flags.has('include-synthetic-values') ? { evidence: 'synthetic-values' as const } : {}),
    };
    const outDir = parsed.flags.get('out-dir');
    let dir: string | undefined;
    if (typeof outDir === 'string') {
      try {
        dir = localPath(await realpath(localPath(outDir)));
        if (!(await stat(dir)).isDirectory() || !isAbsolute(dir) || dir === parse(dir).root) invalid();
      } catch { return invalid(); }
    }
    const result = await supervise(suite, options, resolved, witness);
    if (dir && result.type === 'report') {
      try {
        const { report } = result;
        const force = parsed.flags.has('force');
        const inputs = witnessInput ? [suite, witnessInput] : [suite];
        await outFile(dir, `report-${report.details.identity.runId}.json`, report, force, inputs);
        for (const item of report.witnesses) {
          const verified = parseReplayWitness(item);
          await outFile(dir, `witness-${verified.runId}-${verified.id}.json`, verified, force, inputs);
        }
      } catch {
        process.stderr.write(diagnostics.IO_ERROR + '\n');
        const code = diagnose(result, json, professional);
        return code === 1 ? 1 : 3;
      }
    }
    return diagnose(result, json, professional);
  } catch (error) {
    return error instanceof CliError
      ? diagnose(fail('invalid', error.code), json, professional)
      : diagnose(fail('error', 'INTERNAL_ERROR'), json, professional);
  }
}

let outputFailure = false;
function markOutputFailure(): void {
  outputFailure = true;
  if (process.exitCode !== undefined && process.exitCode !== 1) process.exitCode = 3;
}
process.stdout.on('error', markOutputFailure);
process.stderr.on('error', markOutputFailure);
void main(process.argv.slice(2)).then(code => { process.exitCode = outputFailure && code !== 1 ? 3 : code; });
