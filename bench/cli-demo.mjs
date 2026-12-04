import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {arch,cpus,platform} from 'node:os';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';

const args=process.argv.slice(2);
assert(args.length===0 || args.length===1 && args[0]==='--default');
const defaultBudget=args.length===1;
const cwd=fileURLToPath(new URL('..',import.meta.url));
const warmups=defaultBudget?0:2;
const repetitions=defaultBudget?1:10;
const samples=[];

function verifySmall(summary) {
  assert.equal(summary.trials,6);
  assert.equal(summary.observedOperations,12);
  assert.equal(summary.observedReceipts,24);
  assert.equal(summary.completedSchedules,2);
  assert.equal(summary.incompleteTrials,0);
}
assert.throws(()=>verifySmall({trials:0,observedOperations:0,observedReceipts:0,
  completedSchedules:0,incompleteTrials:0}));

for(let i=0;i<warmups+repetitions;i++){
  const started=performance.now();
  const run=spawnSync(process.execPath,['dist/cli.js','check','examples/local-suite.mjs',
    '--seed','1','--json',...(defaultBudget?[]:['--max-schedules','1'])],
    {cwd,encoding:'utf8',timeout:130_000,maxBuffer:4*1024*1024});
  const elapsedMs=performance.now()-started;
  if(run.error) throw run.error;
  assert.equal(run.status,4,run.stderr);
  const parsed=JSON.parse(run.stdout);
  assert.equal(parsed.verdict,'inconclusive');
  const {summary,type}=parsed;
  if(!defaultBudget) verifySmall(summary);
  if(i>=warmups) samples.push({elapsedMs,exitCode:run.status,type,verdict:parsed.verdict,
    ...(summary?{summary}:{code:parsed.code})});
}
const sorted=samples.map(s=>s.elapsedMs).sort((a,b)=>a-b);
console.log(JSON.stringify({node:process.version,os:platform(),arch:arch(),cpu:cpus()[0]?.model,
  seed:1,variant:defaultBudget?'shipped default':'one schedule per direction',
  includes:['CLI startup','suite imports','worker processes','late observation windows','JSON report'],
  warmups,repetitions,negativeControl:'zero work rejected',samples,
  ...(repetitions>1?{medianMs:sorted[Math.ceil(.5*sorted.length)-1],
    p95Ms:sorted[Math.ceil(.95*sorted.length)-1]}:{})},null,2));
