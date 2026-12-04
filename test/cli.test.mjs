import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const project = fileURLToPath(new URL('..', import.meta.url));
const packageVersion = JSON.parse(readFileSync(join(project, 'package.json'), 'utf8')).version;
const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
  encoding: 'utf8', timeout: 16000, cwd: project,
});
const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tenant-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const source = (dir, contents) => {
  const file = join(dir, 'fixture.mjs');
  writeFileSync(file, contents);
  return file;
};

test('version, help, and all schema documents are readable', () => {
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /explicitly selected, trusted local fixtures/);
  assert.equal(run('--version').stdout.trim(), packageVersion);
  for (const name of ['manifest', 'report', 'witness', 'controlled-sink-state']) {
    const schema = run('schema', name);
    assert.equal(schema.status, 0, schema.stderr);
    assert.equal(typeof JSON.parse(schema.stdout), 'object');
  }
});

test('CLI rejects remote suites and malformed witnesses without importing code', t => {
  const dir = temp(t);
  const flag = join(dir, 'touched');
  const suite = source(dir, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(flag)}, 'unexpected');`);
  const witness = join(dir, 'witness.json');
  writeFileSync(witness, JSON.stringify({ suite: 'https://invalid.example/no.mjs' }));
  const reply = run('replay', witness, '--suite', suite, '--json');
  assert.equal(reply.status, 2);
  assert.equal(JSON.parse(reply.stdout).code, 'INVALID_WITNESS');
  assert.equal(readdirSync(dir).includes('touched'), false);
  const remote = run('check', 'https://invalid.example/no.mjs', '--json');
  assert.equal(remote.status, 2);
  assert.equal(JSON.parse(remote.stdout).code, 'INVALID_ARGUMENT');
});

test('invalid trusted suite reports only a safe diagnostic', t => {
  const dir = temp(t);
  const suite = source(dir, `console.log('secret logs'); throw new Error('secret error');`);
  const reply = run('check', suite, '--json');
  assert.equal(reply.status, 2);
  assert.equal(JSON.parse(reply.stdout).code, 'INVALID_SUITE');
  assert.doesNotMatch(reply.stdout + reply.stderr, /secret/);
});

test('driver cuts off noisy trusted fixtures and does not leak logs', t => {
  const suite = source(temp(t), `console.error('sensitive-marker'.repeat(20000)); export default () => ({});`);
  const reply = run('check', suite, '--json');
  assert.equal(reply.status, 4);
  assert.equal(JSON.parse(reply.stdout).code, 'WORKER_LOG_LIMIT');
  assert.doesNotMatch(reply.stdout + reply.stderr, /sensitive-marker/);
});

test('driver enforces a deadline even on a stuck suite import', t => {
  const suite = source(temp(t), `await new Promise(() => setInterval(() => {}, 1000));`);
  const reply = run('check', suite, '--json', '--timeout-ms', '3600', '--trial-timeout-ms', '3500');
  assert.equal(reply.status, 4);
  assert.equal(JSON.parse(reply.stdout).code, 'WORKER_DEADLINE');
});

test('real CLI fixture yields a validated machine report, safe artifact and explanation', t => {
  const dir = temp(t);
  const example = fileURLToPath(new URL('../fixtures/memory-suite.mjs', import.meta.url));
  const suite = source(dir, `export { fixtureSuite as default } from ${JSON.stringify(new URL('../fixtures/memory-suite.mjs', import.meta.url).href)};`);
  assert.ok(example);
  const reply = run('check', suite, '--json', '--max-schedules', '1', '--out-dir', dir);
  assert.ok([0, 4].includes(reply.status), reply.stdout + reply.stderr);
  const report = JSON.parse(reply.stdout);
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.details.identity.executor, 'subprocess');
  const name = readdirSync(dir).find(item => /^report-.+\.json$/u.test(item));
  assert.ok(name);
  const saved = join(dir, name);
  assert.deepEqual(JSON.parse(readFileSync(saved, 'utf8')), report);
  const explained = run('explain', saved, '--professional');
  assert.equal(explained.status, 0);
  assert.match(explained.stdout, /^Isolation check: /);
  assert.doesNotMatch(explained.stdout, /Tenant roulette/iu);
});

test('cooperative check returns observed coverage when its scheduling budget expires', () => {
  const reply = run('check', 'examples/local-suite.mjs', '--seed', '1', '--json',
    '--timeout-ms', '6000', '--trial-timeout-ms', '3500');
  assert.equal(reply.status, 4, reply.stderr);
  const report = JSON.parse(reply.stdout);
  assert.equal(report.verdict, 'inconclusive');
  assert.equal(report.completed, false);
  assert.equal(report.details.stopReason, 'LIMIT_REACHED');
  assert.equal(report.details.identity.limits.suiteTimeoutMs, 6000);
  const {trials, coverage} = report.details;
  assert.ok(report.summary.completedSchedules > 0);
  assert.ok(report.summary.completedSchedules < report.summary.plannedSchedules);
  assert.equal(report.summary.completedSchedules, coverage.reduce((n, c) => n + c.completedSchedules, 0));
  assert.equal(report.summary.observedOperations, trials.reduce((n, t) => n + t.operationsStarted, 0));
  assert.equal(report.summary.observedReceipts, trials.reduce((n, t) => n + t.receiptsObserved, 0));
  assert.ok(report.summary.observedReceipts > 0);
});

test('suite deadline releases the controller and active trial loopback listeners', async t => {
  const dir = temp(t);
  const example = new URL('../fixtures/memory-suite.mjs', import.meta.url).href;
  const fixture = source(dir, `
    import {writeFileSync} from 'node:fs';
    import {createServer} from 'node:net';
    import {once} from 'node:events';
    import {join} from 'node:path';
    import {fixtureSuite} from ${JSON.stringify(example)};
    const role = process.argv[1]?.endsWith('trial-worker.js') ? 'trial' : 'controller';
    const server = createServer();
    server.listen({host:'127.0.0.1', port:0, exclusive:true});
    await once(server,'listening');
    writeFileSync(join(${JSON.stringify(dir)}, role), JSON.stringify({
      pid:process.pid, parent:process.ppid, port:server.address().port,
    }), {flag:'wx'});
    if (role==='trial') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,15_000);
    export default fixtureSuite;
  `);
  const reply = run('check', fixture, '--json', '--max-schedules', '1',
    '--timeout-ms', '3500', '--trial-timeout-ms', '3500');
  assert.equal(reply.status, 4, reply.stderr + reply.stdout);
  assert.equal(JSON.parse(reply.stdout).code, 'WORKER_DEADLINE');
  const [controller, trial] = ['controller','trial'].map(role =>
    JSON.parse(readFileSync(join(dir, role), 'utf8')));
  assert.equal(controller.parent, reply.pid);
  assert.equal(trial.parent, controller.pid);
  assert.notEqual(controller.pid, trial.pid);
  assert.notEqual(controller.port, trial.port);
  for (const {pid, port} of [controller, trial]) {
    assert.ok(Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid);
    assert.throws(() => process.kill(pid, 0), {code:'ESRCH'});
    assert.ok(Number.isSafeInteger(port) && port > 0 && port <= 65535);
    const listener = createServer();
    listener.listen({host:'127.0.0.1', port, exclusive:true});
    await once(listener, 'listening');
    await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  }
});

test('CLI caps trial evidence at 48 findings without undercounting omitted ordinary receipts', t => {
  const fixture = new URL('../fixtures/memory-suite.mjs', import.meta.url).href;
  for (const count of [48, 49]) {
    const entry = source(temp(t), `import {fixtureSuite} from ${JSON.stringify(fixture)};
      export default function(){
        const suite=fixtureSuite();
        for(const scenario of suite.scenarios){
          const create=scenario.createFixture;
          for(const op of scenario.operations) op.input='private-payload-marker';
          scenario.createFixture=ctx=>{
            const f=create(ctx);
            for(let i=0;i<${count};i++) ctx.observations.recordUnattributed('private-diagnostic-marker','store');
            return f;
          };
        }
        return suite;
      }`);
    const result = run('check', entry, '--max-schedules', '1', '--json');
    assert.ifError(result.error);
    assert.equal(result.status, 4);
    assert.doesNotMatch(result.stdout + result.stderr, /private-(payload|diagnostic)-marker/);
    const report = JSON.parse(result.stdout), details = report.details;
    assert.equal(report.completed, false);
    assert.equal(details.truncated, count === 49);
    assert.equal(details.stopReason, count === 49 ? 'LIMIT_REACHED' : null);
    assert.equal(details.trials.length, count === 49 ? 1 : 6);
    for (const trial of details.trials) {
      const records = details.evidence.filter(e => e.trialId === trial.id);
      assert.equal(trial.receiptsObserved, 4);
      assert.equal(records.length, 48);
      assert.ok(records.every(e => e.safeSummary === 'UNATTRIBUTED_EFFECT' && e.kind === 'lifecycle'));
      assert.deepEqual(trial.evidenceIds, records.map(e => e.id));
      const findings = report.findings.filter(f => trial.findingIds.includes(f.id));
      assert.deepEqual(findings.flatMap(f => f.evidenceIds), trial.evidenceIds);
    }
    assert.equal(details.omittedBenignEvidenceRecords, 4 * details.trials.length);
  }
});
