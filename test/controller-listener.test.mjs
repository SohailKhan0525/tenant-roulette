import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {promisify,isDeepStrictEqual} from 'node:util';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import suite from '../examples/calibration-suite.mjs';
import {createControlledMemoryFixtureState} from '../dist/function-fixture.js';

const client=fileURLToPath(new URL('./support/own-write-client.mjs',import.meta.url));
const run=promisify(execFile);

async function attempt(observe){
  const s=suite().scenarios.find(s=>s.id==='http-first'),world=s.worlds.baseline;
  const principals=Object.fromEntries(s.actors.map(a=>[a.id,a.principal]));
  const keys={alpha:'a',beta:'b'};
  const effects=[],receipts=[],listeners=[];
  const minted=new WeakSet(); // Only this attempt's listener can mint a receipt.
  let overflow=false;
  const signal=AbortSignal.timeout(15000);
  const store=createControlledMemoryFixtureState({context:{world,signal,observations:{
    recordEffect(_ticket,r){effects.push([r.stage,r.targetOwner.actorId]);}
  }},sinkId:'store',adapter:s.sinks[0].adapter,actorRecordKeys:keys,principals});
  try{
    const initial=await store.state.readInitialState();
    // Two live, distinct allocations bind each receiver-side slot before launch.
    for(const ordinal of [0,1]){
      const server=createServer(async(req,res)=>{
        try{
          const credential=req.headers.authorization;
          const actor=credential==='Synthetic A'?'alpha':credential==='Synthetic B'?'beta':undefined;
          if(!actor||req.url!=='/own-record'||req.method!=='PUT'){res.writeHead(403).end();return;}
          if(observe){
            const fact=Object.freeze([ordinal,actor==='alpha'?0:1]);
            if(receipts.length===2)overflow=true;
            else{minted.add(fact);receipts.push(fact);}
          }
          let body='';
          for await(const chunk of req){
            body+=chunk;
            if(body.length>32)throw Error('Body limit');
          }
          const result=store.access({action:'write',recordKey:keys[actor],receiverBinding:actor,
            ticket:{},principal:principals[actor],data:JSON.parse(body)});
          res.writeHead(result.kind==='allowed'?200:403).end(JSON.stringify(result.data));
        }catch{res.destroy();}
      });
      listeners.push(server);
      server.listen(0,'127.0.0.1');
      await once(server,'listening');
    }
    const ports=listeners.map(server=>String(server.address().port));
    const {stdout}=await run(process.execPath,[client,...ports],{signal,timeout:12000,maxBuffer:128});
    const drain=await store.state.drain(signal);
    function consistent(rows){
      return !overflow && rows.length===2 && rows.every((r,i)=>minted.has(r)&&r[0]===i&&r[1]===i);
    }
    return {business:{initial,ok:JSON.parse(stdout),drain,effects},receipts,consistent};
  }finally{
    await Promise.all(listeners.filter(s=>s.listening).map(s=>new Promise(resolve=>{
      s.close(resolve);s.closeAllConnections();
    })));
    await store.state.dispose();
  }
}

test('controller-owned listeners bind two ordinary worker writes to this attempt only',async()=>{
  const off=await attempt(false),on=await attempt(true),fresh=await attempt(true);
  assert.ok(isDeepStrictEqual(on.business,off.business));
  assert.ok(isDeepStrictEqual(fresh.business,off.business));
  assert.deepEqual(on.business.ok,[true,true]);
  assert.deepEqual(on.business.effects,[['attempted','alpha'],['committed','alpha'],['attempted','beta'],['committed','beta']]);
  assert.deepEqual(on.business.drain.finalState.sinkState.store.records.map(r=>r.data),['fixed','fixed']);
  assert.deepEqual(on.business.drain.seals,[{sinkId:'store',throughReceiverSequence:4}]);
  const rows=on.receipts;
  assert.equal(JSON.stringify(rows),'[[0,0],[1,1]]');
  assert.equal(on.consistent(rows),true);
  assert.equal(fresh.consistent(fresh.receipts),true);
  for(const invalid of [off.receipts,rows.slice(1),[rows[0],rows[0]],fresh.receipts,structuredClone(rows)])
    assert.equal(on.consistent(invalid),false);
});
