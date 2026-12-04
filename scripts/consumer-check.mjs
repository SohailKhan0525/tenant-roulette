// Check the already built npm package as an actual, isolated consumer.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {
  copyFileSync, existsSync, lstatSync, renameSync, symlinkSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter, dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const args = process.argv.slice(2);
assert(args.length === 0 || (args.length === 4 && args[0] === '--tarball' &&
  args[2] === '--sha256' && /^[a-f0-9]{64}$/u.test(args[3])),
  'Usage: node scripts/consumer-check.mjs [--tarball <local.tgz> --sha256 <hex>]');
const exact = args.length === 0 ? undefined : {path: resolve(args[1]), digest: args[3]};
const expectedRepack = process.env.TENANT_ROULETTE_EXPECT_SHA256 || undefined;
assert(expectedRepack === undefined || /^[a-f0-9]{64}$/u.test(expectedRepack),
  'Expected a lowercase SHA-256 digest from the workflow.');

const repo = fileURLToPath(new URL('..', import.meta.url));
const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
const exeDir = dirname(process.execPath);
const candidates = [
  join(exeDir, 'node_modules/npm/bin/npm-cli.js'), // official Windows distribution
  join(exeDir, '../lib/node_modules/npm/bin/npm-cli.js'), // official Unix distribution
  ...((process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, 'npm'))),
];
const npmCli = candidates.flatMap(path => {
  try {
    const absolute = realpathSync(path);
    return absolute.endsWith('npm-cli.js') ? [absolute] : [];
  } catch {
    return [];
  }
})[0];
assert(npmCli, 'The Node installation must provide a runnable npm CLI.');

function node(args, cwd, env) {
  const result = spawnSync(process.execPath, args, {
    cwd, env, encoding: 'utf8', timeout: 90_000, maxBuffer: 4 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${args[0]} failed (${result.status ?? result.signal})\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

const temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'tenant-roulette-consumer-')));
try {
  const env = {...process.env, npm_config_cache: join(temp, 'npm-cache')};
  delete env.NODE_PATH; // do not accidentally satisfy imports from a global installation
  const npm = (args, cwd) => node([npmCli, ...args], cwd, env);
  let requestedTarball;
  if (exact) {
    const info = lstatSync(exact.path);
    assert(info.isFile() && info.size <= 8 * 1024 * 1024, 'Expected a bounded regular tarball file.');
    const bytes = readFileSync(exact.path);
    assert(bytes.length <= 8 * 1024 * 1024, 'Tarball exceeds the verification budget.');
    assert.equal(createHash('sha256').update(bytes).digest('hex'), exact.digest, 'Tarball SHA-256 mismatch.');
    // Inspect and install an immutable-for-this-run copy of the exact checked bytes.
    requestedTarball = join(temp, 'exact-package.tgz');
    writeFileSync(requestedTarball, bytes, {flag: 'wx'});
  }
  const packs = JSON.parse(requestedTarball ?
    npm(['pack', '--ignore-scripts', '--offline', '--dry-run', '--json', requestedTarball], temp) :
    npm(['pack', '--ignore-scripts', '--json', '--pack-destination', temp], repo));
  assert.equal(packs.length, 1);
  const [pack] = packs;
  const tarball = requestedTarball ?? resolve(temp, pack.filename);
  const packedBytes = readFileSync(tarball);
  const sha256 = createHash('sha256').update(packedBytes).digest('hex');
  if (expectedRepack !== undefined) assert.equal(sha256, expectedRepack, 'Packed SHA-256 mismatch.');
  assert.equal('sha512-' + createHash('sha512').update(packedBytes).digest('base64'), pack.integrity);
  assert.equal(pack.name, manifest.name);
  assert.equal(pack.version, manifest.version);
  assert.match(pack.integrity, /^sha512-/u);

  const entries = pack.files.map(({path}) => path);
  assert.equal(new Set(entries).size, entries.length, 'Duplicate paths in tarball inventory.');
  for (const entry of entries) {
    assert(
      entry==='examples/build-lock.yaml' || /^(?:package\.json|README\.md|LICENSE|dist\/[\w./-]+\.(?:js(?:\.map)?|d\.ts(?:\.map)?)|schemas\/[\w./-]+\.json|examples\/(?:(?:local|calibration)-suite|direct-overlap|controller-loopback)\.mjs)$/u.test(entry),
      `Unexpected packed file: ${entry}`,
    );
    assert(!entry.split('/').includes('..'), `Unsafe packed path: ${entry}`);
  }
  for (const path of ['README.md', 'LICENSE', 'package.json', 'dist/index.js', 'dist/index.d.ts',
    'dist/node-http.js', 'dist/node-http.d.ts']) assert(entries.includes(path), `Missing packed file: ${path}`);

  writeFileSync(join(temp, 'package.json'), JSON.stringify({name: 'tenant-roulette-smoke-consumer', private: true, version: '0.0.0'}));
  npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock',
    tarball], temp);

  const spec = JSON.stringify(manifest.name);
  const http = JSON.stringify(`${manifest.name}/node-http`);
  const fixtures = JSON.stringify(`${manifest.name}/fixtures`);
  const apiFunctions = ['defineIsolationSuite', 'runIsolationSuite', 'replayIsolationSuite', 'createFunctionFixture', 'TenantRouletteError'];
  const runtimeCheck = `
    assert.deepEqual(${JSON.stringify(apiFunctions)}.map(key => typeof api[key]), ${JSON.stringify(apiFunctions.map(() => 'function'))});
    assert.equal(typeof http.createLoopbackHttpFixture, 'function');
    assert.equal(typeof fixtures.createControlledMemoryFixtureState, 'function');
    assert.equal(typeof fixtures.createControlledHttpFixtureState, 'function');
  `;
  writeFileSync(join(temp, 'consumer.mjs'), `
    import assert from 'node:assert/strict';
    import * as api from ${spec};
    import * as http from ${http};
    import * as fixtures from ${fixtures};
    ${runtimeCheck}
  `);
  writeFileSync(join(temp, 'consumer.cjs'), `
    const assert = require('node:assert/strict');
    (async () => {
      const [api, http, fixtures] = await Promise.all([import(${spec}), import(${http}), import(${fixtures})]);
      ${runtimeCheck}
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `);
  node(['consumer.mjs'], temp, env);
  node(['consumer.cjs'], temp, env);

  // Resolve only the installed artifact's declarations. The type runtime dependency
  // for Node types is supplied explicitly, as it would be in a TypeScript consumer.
  writeFileSync(join(temp, 'consumer.mts'), `
    import { type IsolationSuite, type IsolationReport, type ControlledSinkState,
      type StateSnapshot, type World, defineIsolationSuite, runIsolationSuite } from ${spec};
    import { createLoopbackHttpFixture, type LoopbackHttpFixtureOptions } from ${http};
    export const run = (suite: IsolationSuite): Promise<IsolationReport> => runIsolationSuite(defineIsolationSuite(suite));
    export const makeHttp = (options: LoopbackHttpFixtureOptions) => createLoopbackHttpFixture(options);
    const state: ControlledSinkState = {
      records: [{key: 'note-1', owner: {kind: 'actor', actorId: 'writer'}, data: {text: 'owned record'}}],
      committedEffectIds: [],
      pendingWork: 0
    };
    export const world: World = {
      id: 'baseline', publicData: null, privateData: {writer: null}, initialSinkState: {notes: state}
    };
    export const snapshot: StateSnapshot = {
      publicData: world.publicData, privateData: world.privateData, sinkState: world.initialSinkState,
      receiptWatermarks: {notes: 0},
      provenance: [{source: 'state-inspector', adapterId: 'example', surface: 'notes'}]
    };
  `);
  writeFileSync(join(temp, 'consumer.cts'), `
    export async function load() {
      const api = await import(${spec});
      const http = await import(${http});
      return { run: api.runIsolationSuite, makeHttp: http.createLoopbackHttpFixture };
    }
  `);
  const compilers = [join(repo, 'node_modules/typescript/lib/tsc.js')];
  // The release reviewer can supply an independently installed, pinned current
  // compiler. Its dependencies remain outside the package and this consumer.
  if (process.env.TENANT_ROULETTE_EXTRA_TSC) {
    compilers.push(resolve(process.env.TENANT_ROULETTE_EXTRA_TSC));
  }
  const testedTypeScript = compilers.map(compiler => {
    const version = node([compiler, '--version'], temp, env).trim();
    assert.match(version, /^Version \d+\.\d+\.\d+$/u);
    node([compiler, '--noEmit', '--strict', '--noUncheckedIndexedAccess', '--exactOptionalPropertyTypes',
      '--module', 'NodeNext', '--target', 'ES2022', '--types', 'node',
      '--typeRoots', join(repo, 'node_modules/@types'), 'consumer.mts', 'consumer.cts'], temp, env);
    return version.slice('Version '.length);
  });

  const schemas = Object.entries(manifest.exports).filter(([name]) => name.startsWith('./schemas/'));
  for (const name of ['witness', 'report', 'manifest', 'controlled-sink-state']) {
    assert(schemas.some(([key]) => key === './schemas/' + name), `Missing schema export: ${name}`);
  }
  for (const [subpath, target] of schemas) {
    assert(typeof target === 'string' && entries.includes(target.slice(2)), `Schema export missing: ${subpath}`);
    const specifier = JSON.stringify(`${manifest.name}/${subpath.slice(2)}`);
    const source = `import value from ${specifier} with { type: "json" }; if (!value || typeof value !== "object") process.exitCode = 1;`;
    node(['--input-type=module', '--eval', source], temp, env);
  }
  const installDir = join(temp, 'node_modules');
  const installed = join(installDir, manifest.name);
  const maps = entries.filter(path => path.endsWith('.js.map'));
  assert(maps.length > 0, 'No shipped JS source maps');
  for (const path of maps) {
    const map = JSON.parse(readFileSync(join(installed, path), 'utf8'));
    assert.equal(map.version, 3);
    assert.equal(map.file, path.split('/').at(-1).slice(0, -4));
    assert.equal(map.sourceRoot, '');
    assert(map.sources.every(source => /^\.\.\/src\/[\w-]+\.ts$/u.test(source)));
    assert.equal(map.sources.length, map.sourcesContent.length);
    assert(map.sourcesContent.every(source => typeof source === 'string' && source.length > 0));
  }

  const bin = manifest.bin?.['tenant-roulette'];
  assert.equal(typeof bin, 'string', 'CLI bin entry missing.');
  assert(entries.includes(bin.replace(/^\.\//u, '')), 'CLI target not in tarball.');
  {
    const shim = join(installDir, '.bin', process.platform === 'win32' ? 'tenant-roulette.cmd' : 'tenant-roulette');
    assert(existsSync(shim), 'npm did not install the CLI command.');
    assert.match(readFileSync(join(installed, bin), 'utf8'), /^#!\/usr\/bin\/env node\r?\n/u);
    const version = npm(['exec', '--offline', '--', 'tenant-roulette', '--version'], temp).trim();
    assert.equal(version, manifest.version, 'Installed npm bin reported another version');
    const help = node([join(installDir, manifest.name, bin), '--help'], temp, env);
    assert.match(help, /tenant-roulette/i, 'CLI help must identify the tool.');
    const fixture = join(installDir, manifest.name, 'examples', 'local-suite.mjs');
    const actual = spawnSync(process.execPath,[join(installDir,manifest.name,bin),
      'check',fixture,'--max-schedules','1','--json'],{cwd:temp,env,encoding:'utf8',timeout:15000});
    assert.equal(actual.status,4,actual.stdout+actual.stderr);
    const report=JSON.parse(actual.stdout);
    assert.equal(report.verdict,'inconclusive');
    assert.equal(report.summary.observedOperations,12);
    assert.equal(report.summary.observedReceipts,24);
    assert.equal(report.summary.completedSchedules,2);

    const calibrated=spawnSync(process.execPath,[join(installed,bin),'check',
      join(installed,'examples','calibration-suite.mjs'),'--seed','1','--max-schedules','1','--json'],
      {cwd:temp,env,encoding:'utf8',timeout:30000});
    assert.equal(calibrated.status,4,calibrated.stderr+calibrated.stdout);
    const result=JSON.parse(calibrated.stdout);
    assert.equal(result.verdict,'inconclusive');
    assert.equal(result.completed,false);
    assert.equal(result.summary.calibrationPassed,false);
    assert.equal(result.summary.completedSchedules,4);
    assert.equal(result.details.calibration.length,32);
    for(const scenario of ['first','second','http-first','http-second']){
      const controls=result.details.calibration.filter(c=>c.scenarioId===scenario);
      assert.deepEqual(controls.map(c=>[c.kind,c.status,c.actualVerdict]),[
        ['healthy','passed','no-violation-observed'],['missing-ticket','passed','inconclusive'],
        ['ticket-swap','passed','inconclusive'],['sink-bypass','passed','inconclusive'],
        ['unauthorized-effect','passed','violation'],['wrong-authority','passed','violation'],
        ['late-effect','passed','violation'],['foreign-data','passed','violation'],
      ]);
      assert.ok(controls[1].actualCodes.includes('UNATTRIBUTED_EFFECT'));
      for(const control of controls){
        assert.ok(control.requiredCodes.every(code=>control.actualCodes.includes(code)));
        assert.equal(control.trialIds.length,control.kind==='foreign-data'?3:1);
        for(const id of control.trialIds){
          const trial=result.details.trials.find(t=>t.id===id);
          assert.equal(trial.role,'control');
          assert.equal(trial.operationsSettled,2);
        }
      }
      const coverage=result.details.coverage.find(c=>c.scenarioId===scenario);
      const bypass=controls.find(c=>c.kind==='sink-bypass');
      assert.ok(bypass.actualCodes.includes('OBSERVER_GAP'));
      assert.deepEqual(coverage.effectCoverage,[{surfaceId:'effect:store',status:'incomplete'}]);
      for(const surface of [...coverage.authorityCoverage,...coverage.responseCoverage]){
        const exercised=surface.surfaceId==='response:'+coverage.directedActorPair.protectedActorId;
        assert.equal(surface.status,exercised?'complete':'incomplete');
      }
    }
    const owned=spawnSync(process.execPath,[join(installed,bin),'check',
      join(installed,'examples','controller-loopback.mjs'),'--seed','3','--max-schedules','1','--json'],
      {cwd:temp,env,encoding:'utf8',timeout:125_000});
    assert.ifError(owned.error);
    assert.equal(owned.status,4);
    const ownedReport=JSON.parse(owned.stdout);
    assert.equal(ownedReport.verdict,'inconclusive');
    assert.equal(ownedReport.details.identity.sourceCoverage,'declared-files-and-lockfile');
    for(const scope of ownedReport.details.coverage){
      assert.deepEqual(scope.authorityCoverage,[
        {surfaceId:'ingress:loopback',status:'incomplete'},
        {surfaceId:'correlation:loopback',status:scope.scenarioId==='http-paired'?'complete':'incomplete'}
      ]);
    }
    assert.deepEqual(ownedReport.details.calibration.map(c=>[c.kind,c.status]),[['healthy','passed'],['missing-ticket','passed'],['foreign-data','passed'],['unauthorized-effect','passed'],['sink-bypass','passed'],['late-effect','passed'],['ticket-swap','passed'],['healthy','passed'],['missing-ticket','passed'],['foreign-data','passed'],['ticket-swap','passed'],['healthy','passed'],['missing-ticket','passed'],['ticket-swap','passed'],['ticket-swap','failed'],['foreign-data','passed'],['foreign-data','passed']]);
    assert.equal(ownedReport.details.trials.filter(t=>t.listenerObservation==='two-own-writes').length,6);
    assert.equal(ownedReport.details.trials.filter(t=>t.listenerObservation==='two-overlapping-own-writes').length,8);
    assert.equal(ownedReport.summary.trials,34);
    assert.equal(ownedReport.summary.observedOperations,81);
    const protectedSurfaces={
      'http-first':['response:alpha'],'http-second':['response:beta'],
      'http-paired':['response:first-save','response:second-save']
    };
    const controls=ownedReport.details.calibration.filter(c=>c.kind==='foreign-data');
    assert.equal(controls.length,4);
    for(const response of controls){
      assert.deepEqual(response.actualCodes,['PRIVATE_DATA_INFLUENCE']);
      assert.equal(response.actualVerdict,'violation');
      const triple=response.trialIds.map(id=>ownedReport.details.trials.find(t=>t.id===id));
      const count=response.scenarioId==='http-paired'?3:2;
      assert.equal(triple.length,3);
      assert.ok(triple.every(t=>t.verdict==='no-violation-observed' && t.operationsSettled===count &&
        t.receiptsObserved===2*count && t.initialStateStatus==='verified' && t.disposeStatus==='verified' && t.drainStatus==='verified'));
      for(const t of triple)assert.deepEqual(t.decisionTape,triple[0].decisionTape);
    }
    for(const scope of ownedReport.details.coverage){
      assert.deepEqual(scope.responseCoverage,protectedSurfaces[scope.scenarioId].map(surfaceId=>({surfaceId,status:'complete'})));
      assert.ok(scope.effectCoverage.every(e=>e.status==='incomplete'));
    }
    assert.doesNotMatch(owned.stdout,/sample-[AB]/);
    const affected=ownedReport.details.calibration.filter(c=>c.kind==='missing-ticket'||c.kind==='ticket-swap').map(c=>{
      assert.equal(c.actualVerdict,'inconclusive');
      assert.ok(c.actualCodes.includes(c.kind==='missing-ticket'?'UNATTRIBUTED_EFFECT':'RECEIVER_BINDING_MISMATCH'));
      return ownedReport.details.trials.find(t=>t.id===c.trialIds[0]);
    });
    assert.ok(affected.every(t=>t.verdict==='inconclusive' && !Object.hasOwn(t,'listenerObservation') &&
      t.operationsSettled===(t.scenarioId==='http-paired'?3:2) && t.disposeStatus==='verified' && t.drainStatus==='failed'));
    assert.equal(ownedReport.summary.observedReceipts,127+affected.reduce((n,t)=>n+t.receiptsObserved,0));
    assert.equal(ownedReport.summary.incompleteTrials,8);
    const omission=ownedReport.details.calibration.find(c=>c.caseId==='http-first-store-omit');
    assert.deepEqual([...omission.actualCodes].sort(),['CONTROL_FAILED','DRAIN_INCOMPLETE','OBSERVER_GAP']);
    const omitted=ownedReport.details.trials.find(t=>omission.trialIds.includes(t.id));
    assert.deepEqual([omitted.verdict,omitted.drainStatus,omitted.disposeStatus,omitted.receiptsObserved],
      ['inconclusive','failed','verified',3]);
    assert.ok(ownedReport.details.trials.filter(t=>t!==omitted && !affected.includes(t)).every(t=>t.drainStatus==='verified' && t.disposeStatus==='verified'));
    assert.ok(Buffer.byteLength(owned.stdout)<40960);
    assert.doesNotMatch(owned.stdout,/Synthetic [AB]|x-owned-attempt|127\.0\.0\.1|\/own-record|"(?:authorization|ports|ticket|receiverBinding)"/i);
    const examples=join(installed,'examples');
    const original=join(examples,'controller-loopback.mjs');
    const checkExample=path=>spawnSync(process.execPath,[join(installed,bin),'check',path,
      '--seed','3','--max-schedules','1','--json'],{cwd:temp,env,encoding:'utf8',timeout:125_000});
    const archivedLock=join(examples,'build-lock.yaml');
    const lockBytes=readFileSync(archivedLock);
    assert.deepEqual(lockBytes,readFileSync(join(repo,'pnpm-lock.yaml')));
    // Same-length changes must be detected by the content pin.
    const altered=Buffer.from(lockBytes);
    altered[0]^=1;
    writeFileSync(archivedLock,altered);
    const declined=checkExample(original);
    assert.equal(declined.status,2);
    assert.match(declined.stdout,/REPLAY_MISMATCH/);
    const copy=join(examples,'copied-suite.mjs');
    copyFileSync(original,copy);
    const ordinary=checkExample(copy);
    assert.equal(ordinary.status,4);
    const copiedReport=JSON.parse(ordinary.stdout);
    assert.ok(copiedReport.details.trials.every(t=>!Object.hasOwn(t,'listenerObservation')));
    assert.equal(copiedReport.summary.observedOperations,36);
    assert.ok(copiedReport.details.coverage.every(c=>c.missingEvidence.includes('Declared source identity could not be verified.')));
    writeFileSync(archivedLock,lockBytes);
    // A directory junction also works on ordinary unprivileged Windows accounts.
    const alias=join(temp,'example-alias');
    symlinkSync(examples,alias,'junction');
    assert.equal(checkExample(join(alias,'controller-loopback.mjs')).status,2);
    // Reject a symlink inside the allowlisted package path, too.
    const moved=join(installed,'moved-examples');
    renameSync(examples,moved);
    symlinkSync(moved,examples,'junction');
    assert.equal(checkExample(original).status,2);
    rmSync(examples);
    renameSync(moved,examples);
    const overlap=spawnSync(process.execPath,[join(installed,bin),'check',
      join(installed,'examples','direct-overlap.mjs'),'--seed','3','--max-schedules','3','--json'],
      {cwd:temp,env,encoding:'utf8',timeout:125_000});
    assert.ifError(overlap.error);
    assert.equal(overlap.status,4,overlap.stderr+overlap.stdout);
    const overlapReport=JSON.parse(overlap.stdout);
    assert.equal(overlapReport.verdict,'inconclusive');
    assert.equal(overlapReport.summary.trials,19);
    const [healthy]=overlapReport.details.calibration;
    assert.equal(healthy.status,'passed');
    const overlapTrial=overlapReport.details.trials.find(t=>t.id===healthy.trialIds[0]);
    const rendezvous=overlapTrial.decisionTape.find(d=>d.release.label==='before-own-save');
    assert.deepEqual(rendezvous.enabled.filter(gate=>gate.label==='before-own-save')
      .map(gate=>gate.operationId).sort(),['first-save','second-save']);
  }

  console.log(JSON.stringify({
    gate: 'packed-consumer', package: `${pack.name}@${pack.version}`, integrity: pack.integrity,
    sha256, exactArtifact: Boolean(exact), node: process.version, platform: process.platform, arch: process.arch, packedFiles: entries.length,
    checks: {offlineInstall: true, esm: true, commonJsDynamicImport: true, projectCompilerTypes: true,
      testedTypeScript, controlledSinkStateTypes: true, fixtureExports: true,
      schemaExports: schemas.length, relativeSourceMaps: maps.length, cliBinVersion: true,
      cliHelp: true, installedExample: true, installedCalibrationExample: true, installedOverlapExample: true, installedOwnedListener: true},
  }));
} finally {
  rmSync(temp, {recursive: true, force: true, maxRetries: 4, retryDelay: 150});
}
