import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync,readdirSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {runIsolationSuite,replayIsolationSuite,validateIsolationReport} from '../dist/index.js';
import projectionControl from '../fixtures/projection-control.mjs';

test('generates and reduces a data-only witness, then replays the same signature through SDK and CLI',async t=>{
  const run=await runIsolationSuite(projectionControl(),{shrink:true,limits:{maxSchedules:1,lateObservationMs:0}});
  assert.equal(run.verdict,'violation');
  assert.equal(run.completed,false);
  assert.equal(run.details.identity.sourceCoverage,'declared-files-and-lockfile');
  validateIsolationReport(run);
  assert.equal(run.witnesses.length,2);
  const w=run.witnesses[0];
  assert.notEqual(w.planDigest,w.reducedPlanDigest);
  assert.equal(w.targetFindingCode,'PRIVATE_DATA_INFLUENCE');
  assert.equal(w.minimality,'one-operation-minimal-tested');
  assert.deepEqual(w.operationIds,['alpha','beta']);
  assert.equal(run.details.reduction[0].acceptedCandidates,1);
  const repeated=await replayIsolationSuite(projectionControl(),w);
  assert.equal(repeated.verdict,'violation');
  assert.ok(repeated.findings.some(f=>JSON.stringify(f.signature)===JSON.stringify(w.targetSignature)));
  assert.doesNotMatch(JSON.stringify(repeated),/other-a|other-b/);
  const bad={...w,sourceDigest:'a'.repeat(64)};
  await assert.rejects(replayIsolationSuite(projectionControl(),bad),{code:'REPLAY_MISMATCH'});
  const dir=mkdtempSync(join(tmpdir(),'tenant-positive-replay-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const saved=join(dir,'witness.json');
  writeFileSync(saved,JSON.stringify(w));
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const suite=fileURLToPath(new URL('../fixtures/projection-control.mjs',import.meta.url));
  const proj=fileURLToPath(new URL('..',import.meta.url));
  const result=spawnSync(process.execPath,[cli,'replay',saved,'--suite',suite,'--json'],
    {encoding:'utf8',cwd:proj,timeout:20000});
  assert.equal(result.status,1,result.stderr+result.stdout);
  const report=validateIsolationReport(JSON.parse(result.stdout));
  assert.equal(report.details.identity.executor,'subprocess');
});

test('ordinary CLI reports, witness artifacts and explanations omit synthetic private values',t=>{
  const dir=mkdtempSync(join(tmpdir(),'tenant-artifact-sentinel-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const suite=fileURLToPath(new URL('../fixtures/projection-control.mjs',import.meta.url));
  const proj=fileURLToPath(new URL('..',import.meta.url));
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',cwd:proj,timeout:20_000});
  const assertPrivate=text=>assert.doesNotMatch(text,/other-a|other-b|tenant-artifact-sentinel-/u);
  const result=run('check',suite,'--json','--max-schedules','1','--out-dir',dir);
  assert.equal(result.status,1,result.stderr+result.stdout);
  const report=validateIsolationReport(JSON.parse(result.stdout));
  assert.ok(report.witnesses.length>0,'a report with witnesses must be written');
  assertPrivate(result.stderr+result.stdout);
  const entries=readdirSync(dir);
  assert.ok(entries.some(name=>/^report-.+\.json$/u.test(name)));
  for(const entry of entries){
    assertPrivate(entry);
    assertPrivate(readFileSync(join(dir,entry),'utf8'));
  }
  const explain=run('explain',join(dir,entries.find(name=>/^report-.+\.json$/u.test(name))),'--professional');
  assert.equal(explain.status,0,explain.stderr);
  assertPrivate(explain.stderr+explain.stdout);
});
