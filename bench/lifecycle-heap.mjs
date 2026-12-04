import assert from 'node:assert/strict';
import {arch,cpus,platform} from 'node:os';
import {performance} from 'node:perf_hooks';
import {setImmediate,setTimeout as wait} from 'node:timers/promises';
import {runIsolationSuite} from '../dist/index.js';
import calibrationSuite from '../examples/calibration-suite.mjs';
import localSuite from '../examples/local-suite.mjs';

assert.equal(typeof globalThis.gc,'function','Run Node with --expose-gc');
const transport=process.argv[2];
assert(['direct','loopback'].includes(transport),'Choose direct or loopback');
const limits={maxSchedules:1,lateObservationMs:0};
const warmups=10, cycles=Number(process.argv[3]??100);
assert([100,300,1000].includes(cycles),'Choose 100, 300, or 1000 measured cycles');
const idleMs=process.argv[4]==='--idle-check'?1500:0;
const expected={trials:6, completedSchedules:2, observedOperations:12, observedReceipts:24,
  incompleteTrials:0, invalidTrials:0};
const resourceTypes=['TCPServerWrap','TCPSocketWrap','Timeout'];
function verify(summary){
  for(const [key,value] of Object.entries(expected))assert.equal(summary[key],value,key);
}
assert.throws(()=>verify({trials:0,completedSchedules:0,observedOperations:0,observedReceipts:0}));

function fixture(){
  if(transport==='direct')return localSuite();
  const suite=calibrationSuite();
  return {...suite,scenarios:suite.scenarios.filter(x=>x.id.startsWith('http-')),calibrations:[]};
}
async function runCycle(){
  const start=performance.now();
  const report=await runIsolationSuite(fixture(),{limits,seed:1});
  verify(report.summary);
  assert.equal(report.verdict,'inconclusive');
  return performance.now()-start;
}
async function sample(cycle){
  await setImmediate();
  globalThis.gc();
  await setImmediate();
  globalThis.gc();
  const reported=process.getActiveResourcesInfo();
  return {cycle,...process.memoryUsage(),observedResources:Object.fromEntries(
    resourceTypes.map(t=>[t,reported.filter(x=>x===t).length]))};
}
// Allocate numeric storage before the baseline. Keeping one JS object per
// sample and growing the duration array makes the sampler part of heap growth.
const fields=['cycle','rss','heapTotal','heapUsed','external','arrayBuffers'];
const stride=fields.length+resourceTypes.length;
const samples=new Float64Array((cycles/5+1)*stride);
const durations=new Float64Array(cycles);
function save(index,row){
  fields.forEach((key,i)=>{samples[index*stride+i]=row[key];});
  resourceTypes.forEach((key,i)=>{samples[index*stride+fields.length+i]=row.observedResources[key];});
}
for(let i=0;i<warmups;i++)await runCycle();
save(0,await sample(0));
const settled=[];
if(idleMs){await wait(idleMs);settled.push(await sample(0));}
for(let i=1;i<=cycles;i++){
  durations[i-1]=await runCycle();
  if(i%5===0)save(i/5,await sample(i));
}
if(idleMs){await wait(idleMs);settled.push(await sample(cycles));}
// Reconstruct the original output shape only after all heap readings.
const times=Array.from(durations);
const memory=Array.from({length:cycles/5+1},(_,index)=>({
  ...Object.fromEntries(fields.map((key,i)=>[key,samples[index*stride+i]])),
  observedResources:Object.fromEntries(resourceTypes.map((key,i)=>[key,samples[index*stride+fields.length+i]])),
}));
function median(values){
  const s=[...values].sort((a,b)=>a-b);
  return (s[Math.floor(s.length/2)]+s[Math.floor((s.length-1)/2)])/2;
}
const first=memory.slice(1,6), last=memory.slice(-5);
console.log(JSON.stringify({node:process.version,os:platform(),arch:arch(),cpu:cpus()[0]?.model,
  transport,warmups,cycles,limits,verifiedPerCycle:expected,
  heapFirstFiveMedian:median(first.map(x=>x.heapUsed)),heapLastFiveMedian:median(last.map(x=>x.heapUsed)),
  rssFirstFiveMedian:median(first.map(x=>x.rss)),rssLastFiveMedian:median(last.map(x=>x.rss)),
  medianCycleMs:median(times),p95CycleMs:[...times].sort((a,b)=>a-b)[Math.ceil(.95*times.length)-1],
  memory,cycleMs:times,idleMs,settled},null,2));
