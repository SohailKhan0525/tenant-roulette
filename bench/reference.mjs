import {performance} from 'node:perf_hooks';
import {cpus, platform, arch} from 'node:os';
import {runIsolationSuite} from '../dist/index.js';
import {fixtureSuite} from '../fixtures/memory-suite.mjs';

const samples=[];
const expected={trials:6,observedOperations:12,observedReceipts:24,completedSchedules:2};
for(let index=0; index<40; index++) {
  const suite=fixtureSuite();
  const t=performance.now();
  const run=await runIsolationSuite(suite,{limits:{maxSchedules:1,lateObservationMs:0}});
  const ms=performance.now()-t;
  if(Object.entries(expected).some(([name,n])=>run.summary[name]!==n)) throw Error('Incomplete workload');
  if(index>=10) samples.push(ms);
}
const sorted=[...samples].sort((a,b)=>a-b);
const qt=p=>sorted[Math.ceil(sorted.length*p)-1];
console.log(JSON.stringify({node:process.versions.node,os:platform(),arch:arch(),cpu:cpus()[0]?.model,
  scenario:'local-memory fixture, two directions; no full-release performance claim',
  expected,warmup:10,samples:30,medianMs:qt(.5),p95Ms:qt(.95),samplesMs:samples},null,2));
