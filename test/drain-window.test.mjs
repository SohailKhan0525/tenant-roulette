import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,openSync,closeSync,readSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';
import {Socket} from 'node:net';
import {fixtureSuite} from '../fixtures/memory-suite.mjs';
import {identifySources} from '../dist/identity.js';
import {resolveLimits} from '../dist/limits.js';
import {confirmedDrainRead,makeIsolatedTrialRunner} from '../dist/isolated-trial.js';
import {describeTrial,describeSetup} from '../dist/trial-executor.js';

test('supervisor observes a settled, drained worker before its disposal',async t=>{
  const suite=fixtureSuite(), ids=['alpha','beta'];
  const {scenario,definitionDigest}=describeTrial(suite,'first',ids);
  const source=await identifySources(suite);
  assert.ok(source.verified);
  const request={scenarioId:'first',operationIds:ids,world:'baseline',definitionDigest,
    expectedSetup:describeSetup(scenario,scenario.worlds.baseline),expectedAdapter:scenario.sinks[0].adapter,
    limits:resolveLimits({lateObservationMs:0}),schedule:{strategy:'sequential',seed:1}};
  let previous;
  for(const mode of ['intact','slow-valid','slow-expired','foreign','malformed','expired','terminal-epipe','cancelled','disabled']){
    const dir=mkdtempSync(join(tmpdir(),'owned-drain-')), log=join(dir,'order'), entry=join(dir,'suite.mjs');
    writeFileSync(log,'');
    const fd=openSync(log,'r');
    try{
      const imported=new URL('../fixtures/memory-suite.mjs',import.meta.url).href;
      writeFileSync(entry,`import {fixtureSuite} from ${JSON.stringify(imported)};
        import {appendFileSync} from 'node:fs';
        const mark=s=>appendFileSync(${JSON.stringify(log)},s);
        export default function(){
          const s=fixtureSuite(),sc=s.scenarios[0],make=sc.createFixture;
          sc.createFixture=ctx=>{
            const f=make(ctx);
            return {...f,async invoke(...args){const v=await f.invoke(...args); mark(args[0].operationId+' ');return v;},
              async drain(...args){const v=await f.drain(...args);mark('drained ');return v;},
              async dispose(){mark('disposed');await f.dispose();}};
          };
          return s;
        }`);
      const controller=new AbortController();
      let calls=0, seen, digest;
      let brokenWrites=0;
      const read=async(binding,signal)=>{
        calls++;
        const buffer=Buffer.alloc(64);
        seen=buffer.subarray(0,readSync(fd,buffer,0,64,0)).toString();
        digest=createHash('sha256').update(seen).digest('hex');
        if(mode==='terminal-epipe'){
          // Fail the actual Writable write. Node delivers its callback and stream error.
          const original=Socket.prototype._write;
          t.mock.method(Socket.prototype,'_write',function(chunk,encoding,callback){
            if(Buffer.isBuffer(chunk) && chunk.length===1 && chunk[0]>0 && brokenWrites===0){
              brokenWrites++;
              callback(Object.assign(new Error('closed acknowledgment pipe'),{code:'EPIPE'}));
            }else original.call(this,chunk,encoding,callback);
          });
        }
        if(mode==='cancelled') controller.abort();
        if(mode==='slow-valid'||mode==='slow-expired'){
          const duration=mode==='slow-valid'?464:800;
          const start=performance.now();
          // Model a synchronous database call during which the parent timer cannot fire.
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,duration);
          assert.ok(performance.now()-start>=duration-1);
        }
        if(mode==='expired') await delay(1100,undefined,{signal});
        return {attempt:mode==='foreign'?previous:binding.attempt,digest:mode==='malformed'?'bad':digest};
      };
      const trial=await makeIsolatedTrialRunner(entry,1,source.digest,mode==='disabled'?undefined:read)(request,controller.signal);
      if(mode==='terminal-epipe'){t.mock.restoreAll();assert.equal(brokenWrites,1);}
      assert.equal(calls,mode==='disabled'?0:1,mode);
      if(calls) assert.equal(seen,'alpha beta drained ',mode);
      assert.equal(readFileSync(log,'utf8'),'alpha beta drained disposed',mode);
      assert.equal(trial.status,mode==='cancelled'?'cancelled':'no-violation-observed',mode);
      const result=confirmedDrainRead(trial);
      if(mode==='intact'||mode==='slow-valid'){
        assert.equal(result.digest,digest);
        assert.equal(result.definitionDigest,definitionDigest);
        assert.equal(result.sourceDigest,source.digest);
        assert.equal(result.role,'subject');
        previous=result.attempt;
        assert.equal(confirmedDrainRead({...trial}),undefined);
      }else assert.equal(result,undefined,mode);
    }finally{closeSync(fd);rmSync(dir,{recursive:true,force:true});}
  }
});
