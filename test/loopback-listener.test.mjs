import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import {AsyncLocalStorage} from 'node:async_hooks';
import {channel} from 'node:diagnostics_channel';
import test from 'node:test';
import suite from '../examples/calibration-suite.mjs';

// Acceptance-only readback from Node's client and server request events.
// The client socket belongs to this invocation. Match its reverse tuple on the
// listener before examining the synthetic header; never retain the header.
test('owned loopback listener and copied ingress agree per ordinary write',async()=>{
  const s=suite().scenarios.find(s=>s.id==='http-first');
  const world=s.worlds.baseline;
  const signal=AbortSignal.timeout(10000);
  async function exercise(mode){
    const current=new AsyncLocalStorage(), peers=new Map();
    const wire=[],copies=[],effects=[];
    const client=channel('http.client.request.start'),server=channel('http.server.request.start');
    const key=(local,remote)=>local+':'+remote;
    const sent=({request})=>{
      const ordinal=current.getStore();
      if(ordinal===undefined)return;
      const socket=request.socket;
      const register=()=>{
        if(socket.localAddress==='127.0.0.1' && socket.remoteAddress==='127.0.0.1')
          peers.set(key(socket.localPort,socket.remotePort),ordinal);
      };
      if(socket.connecting)socket.once('connect',register);else register();
    };
    const received=({request})=>{
      const socket=request.socket,k=key(socket.remotePort,socket.localPort);
      if(!peers.has(k)||socket.localAddress!=='127.0.0.1'||socket.remoteAddress!=='127.0.0.1')return;
      const ordinal=peers.get(k);
      peers.delete(k);
      const actor=['Synthetic A','Synthetic B'].indexOf(request.headers.authorization);
      wire.push([ordinal,actor]);
    };
    const f=await s.createFixture({world,signal,observations:{
      recordEffect(ticket,r){effects.push([ticket.ordinal,r.stage,r.targetOwner.actorId]);}
    }});
    try{
      assert.deepEqual(f.adapter,s.sinks[0].adapter);
      if(mode!=='off'){client.subscribe(sent);server.subscribe(received);}
      const initial=await f.readInitialState(),outcomes=[];
      for(const [ordinal,op] of s.operations.entries()){
        outcomes.push(await current.run(ordinal,()=>f.invoke({...op,operationId:op.id},{
          signal,ticket:{ordinal},checkpoint:async()=>{},recordIngress(a){
            if(mode==='off'||(mode==='missing'&&ordinal===1))return;
            const p=mode==='mismatch'&&ordinal===1?s.actors[0].principal:a.principal;
            if(a.kind==='known'&&a.provenance.adapterId===f.adapter.id&&a.provenance.surface==='ingress:loopback'&&
               a.provenance.source==='ingress-boundary')
              copies.push([ordinal,s.actors.findIndex(v=>v.principal.subject===p.subject&&v.principal.tenant===p.tenant)]);
          }})));
      }
      const drain=await f.drain(signal);
      return {business:{initial,outcomes,effects,drain},wire,copies};
    }finally{
      if(mode!=='off'){client.unsubscribe(sent);server.unsubscribe(received);}
      current.disable();
      await f.dispose();
    }
  }
  const baseline=await exercise('off');
  const {outcomes,effects,drain}=baseline.business;
  assert.deepEqual(outcomes.map(o=>[o.kind,o.code]),[['allowed','200'],['allowed','200']]);
  assert.deepEqual(effects,[[0,'attempted','alpha'],[0,'committed','alpha'],[1,'attempted','beta'],[1,'committed','beta']]);
  assert.deepEqual(drain.finalState.sinkState.store.records.map(r=>r.data),['fixed','fixed']);
  for(const mode of ['on','missing','mismatch']){
    const {business,wire,copies}=await exercise(mode);
    assert.ok(isDeepStrictEqual(business,baseline.business),'ordinary write results changed');
    assert.deepEqual(wire,[[0,0],[1,1]]);
    assert.equal(JSON.stringify(wire)===JSON.stringify(copies),mode==='on');
    assert.equal(Buffer.byteLength(JSON.stringify(wire)),13);
  }
});
