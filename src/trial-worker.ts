// Internal worker entry point for one explicitly selected, trusted defensive test fixture.
import {ownedEntry,verifyOwnedSource} from './owned-source.js';
import type {MissingCopyCapture} from './observations.js';
import {workerFixture} from './owned-loopback.js';
import {createWriteStream} from 'node:fs';
import {Socket} from 'node:net';
import {pathToFileURL} from 'node:url';
import {flushWorkerLogs} from './flush-worker-logs.js';
import {identifySources} from './identity.js';
import {requestCap,trialOutputCap,verifyEntry,type TrialWorkerInput} from './isolated-trial.js';
import {resolveLimits,profileCaps} from './limits.js';
import {describeTrial} from './trial-executor.js';
import {runTrial,type Trial} from './trial.js';
import type {SuiteModuleFactory} from './types.js';
import {defineIsolationSuite} from './validation.js';

const abort=new AbortController();
process.once('SIGTERM',()=>abort.abort());
process.once('SIGINT',()=>abort.abort());
const channel=createWriteStream('',{fd:3,autoClose:true});
// Use event-loop pipe reads so an unanswered checkpoint cannot block worker exit.
const acknowledgments=new Socket({fd:4,readable:true,writable:false});
async function* acknowledgmentBytes(){
  for await(const chunk of acknowledgments) {
    for(const byte of chunk as Buffer) yield byte;
  }
}
const bytes=acknowledgmentBytes();
async function awaitAcknowledgment(expected:number){
  const next=await bytes.next();
  if(next.done||next.value!==expected) throw new Error('Invalid checkpoint acknowledgment');
}
channel.once('error',()=>process.exit(1));
channel.once('close',()=>process.exit(0));
const portable=(trial:Trial)=>({...trial,responses:[...trial.responses],ingress:[...trial.ingress]});
let identity:{version:1;attempt:string;role:'calibration'|'subject'}|undefined;
let seq=0;
const encode=(body:Record<string,unknown>)=>JSON.stringify({...identity,seq:seq+1,...body})+'\n';
let setupBytes=0;
async function checkpoint(body:Record<string,unknown>){
  const frame=encode(body);
  const size=Buffer.byteLength(frame);
  if(size>profileCaps.workerFrameBytes||
      body.kind==='operation'&&(!setupBytes||setupBytes+size>profileCaps.workerFrameBytes))return;
  if(body.kind==='setup')setupBytes=size;
  const sent=++seq;
  await new Promise<void>((resolve,reject)=>{
    channel.write(frame,error=>error?reject(error):resolve());
  });
  await awaitAcknowledgment(sent);
}

async function run():Promise<Record<string,unknown>>{
  const chunks:Buffer[]=[];
  let size=0;
  for await(const newData of process.stdin){
    const chunk=Buffer.isBuffer(newData)?newData:Buffer.from(newData);
    size+=chunk.length;
    if(size>requestCap) return {kind:'limit'};
    chunks.push(chunk);
  }
  try{
    const input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))) as TrialWorkerInput;
    const {request}=input;
    if(typeof input.attempt!=='string'||!/^[a-f0-9-]{36}$/u.test(input.attempt)||!request)
      return {kind:'mismatch'};
    identity={version:1,attempt:input.attempt,role:request.calibrationId?'calibration':'subject'};
    if(!Number.isSafeInteger(input.seed)||input.seed<0||input.seed>0xffffffff||
        (request.world!=='baseline'&&request.world!=='variant')) return {kind:'mismatch'};
    if(abort.signal.aborted) return {kind:'cancelled'};
    const limits=resolveLimits(request.limits);
    const current=await verifyEntry(input.path);
    if(current.path!==input.path||current.entryDigest!==input.entryDigest) return {kind:'mismatch'};
    if(abort.signal.aborted) return {kind:'cancelled'};
    if(current.path===ownedEntry && (!input.ownedWrite || (await verifyOwnedSource()).digest!==input.sourceDigest))return {kind:'mismatch'};
    const {default:maker}=await import(pathToFileURL(current.path).href) as {default?:unknown};
    if(typeof maker!=='function') return {kind:'mismatch'};
    const suite=defineIsolationSuite(await (maker as SuiteModuleFactory)({
      profile:'node-cooperative-isolation-v1',seed:input.seed,
      ...(input.observeDrain===true?{inspectionAttempt:input.attempt}:{}),
    }));
    const manifest=describeTrial(suite,request.scenarioId,request.operationIds,request.calibrationId);
    if(manifest.definitionDigest!==request.definitionDigest) return {kind:'mismatch'};
    if(input.sourceDigest!==undefined){
      const actual=current.path===ownedEntry?await verifyOwnedSource():await identifySources(suite);
      if(!actual.verified||input.sourceDigest!==actual.digest) return {kind:'mismatch'};
    }
    if(abort.signal.aborted) return {kind:'cancelled'};
    let confirmedWindow:number|undefined;
    let selected=manifest.scenario;
    if(input.ownedWrite){
      const g=input.ownedWrite;
      if(current.path!==ownedEntry || input.attempt!==g.attempt || !Array.isArray(g.ports) || g.ports.length!==(selected.id==='http-paired'?3:2) ||
         new Set(g.ports).size!==g.ports.length || !g.ports.every(p=>Number.isInteger(p)&&p>0&&p<=65535))return {kind:'mismatch'};
      selected={...selected,createFixture:workerFixture(g,selected.sinks[0]!.adapter,request.calibrationId===selected.id+'-missing-ticket',selected.id==='http-paired',request.calibrationId)};
    }
    const capture:MissingCopyCapture|undefined=input.ownedWrite && selected.id==='http-paired' &&
      request.calibrationId==='http-paired-missing-ticket'?{records:[],invalid:false}:undefined;
    const result=await runTrial(selected,manifest.scenario.worlds[request.world],limits,abort.signal,
      request.schedule,request.expectedAdapter,request.expectedDigests,
      (stage,trial)=>checkpoint({kind:'checkpoint',stage,trial:portable(trial),
        definitionDigest:manifest.definitionDigest}),
      request.expectedSetup?(snapshot,adapter)=>checkpoint({kind:'setup',snapshot,adapter}):undefined,
      request.expectedSetup&&!request.calibrationId?(id,trial)=>checkpoint({kind:'operation',settledIds:[id],
        definitionDigest:manifest.definitionDigest,trial:portable(trial)}):undefined,
      input.observeDrain===true?{
        open:()=>checkpoint({kind:'window',definitionDigest:manifest.definitionDigest}),
        confirm:()=>{confirmedWindow=seq;},
      }:undefined,capture);
    const response={kind:'trial',trial:portable(result),...(confirmedWindow===undefined?{}:{confirmedWindow})};
    if(capture && !capture.invalid && capture.records.length===2){
      const enriched={...response,missingCopies:capture.records};
      if(Buffer.byteLength(encode(enriched))<=trialOutputCap(limits)+256)return enriched;
    }
    return Buffer.byteLength(encode(response))>trialOutputCap(limits)+256?{kind:'limit'}:response;
  } catch {
    return {kind:abort.signal.aborted?'cancelled':'mismatch'};
  }
}

void run().then(async body=>{
  acknowledgments.destroy();
  await flushWorkerLogs();
  channel.end(encode(body),'utf8');
}).catch(()=>process.exit(1));
