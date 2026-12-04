// Private to one package-owned example; no destination comes from the suite or CLI.
import {createServer,type Server,type ServerResponse} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
import {ownedEntry} from './owned-source.js';
import type {Trial} from './trial.js';
import type {TrialRunner} from './trial-executor.js';
import type {IsolationSuite,ListenerObservation} from './types.js';
import {confirmedDrainRead,emptyTrial,isCopyControlFinal,makeIsolatedTrialRunner} from './isolated-trial.js';
import type {ClientRequest} from 'node:http';
import {createControlledMemoryFixtureState} from './function-fixture.js';
import {equalJson} from './json.js';
import {prepare,sendLoopbackRequest} from './loopback-request.js';
import type {AdapterIdentity,Authority,DrainReceipt,EffectReceipt,FixtureFactory,Outcome,ScenarioSpec,StateSnapshot,World} from './types.js';

// Supervisor-only association. No worker frame or serialized report can populate this map.
const confirmedWrites=new WeakMap<Trial,ListenerObservation>();
export function takeListenerObservation(trial:Trial){
  const observation=confirmedWrites.get(trial);
  confirmedWrites.delete(trial);
  return observation;
}

// A terminal negative comparison is separate from a confirmed healthy window.
const negativeCopies=new WeakMap<Trial,string>();
export function consumeCopyControlCheck(trial:Trial,caseId:string){
  const matched=negativeCopies.get(trial)===caseId;
  negativeCopies.delete(trial);
  return matched;
}

const actors=['alpha','beta'] as const;
const credentials=['Synthetic A','Synthetic B'] as const;
export interface ListenerGrant {attempt:string;ports:number[];initial:StateSnapshot}
interface Reply {result:Outcome;authority:Authority;effects:EffectReceipt[];drain:DrainReceipt}

// This envelope is private transport. Only the underlying business outcome reaches invoke().
export function workerFixture(grant:ListenerGrant,adapter:AdapterIdentity,omitCopiedTicket=false):FixtureFactory {
  return ctx=>{
    const requests=new Set<ClientRequest>();
    let last:DrainReceipt|undefined;
    const invoked=new Set<string>();
    const delivery=new EventEmitter();
    let delivered=0;
    return {adapter,readInitialState:()=>grant.initial,
      async invoke(inv,op){
        const i=actors.findIndex(actor=>actor===inv.operationId);
        if(i<0||inv.actorId!==actors[i]||inv.input!=='fixed'||invoked.has(inv.operationId))throw Error('Invalid owned operation');
        invoked.add(inv.operationId);
        const plan=prepare({method:'PUT',path:'/own-record',body:'fixed',
          headers:{authorization:credentials[i]!,'x-owned-attempt':grant.attempt}});
        const wire=await sendLoopbackRequest(grant.ports[i]!,plan,requests,op.signal,op.signal);
        if(wire.code!=='200')throw Error('Owned write unavailable');
        const {result,authority,effects,drain}=wire.data as unknown as Reply;
        if(effects.length!==2)throw Error('Missing owned receipts');
        // Two separate HTTP responses can arrive out of receiver order.
        const first=effects[0]!.receiverSequence;
        if(first===3 && delivered===0)await once(delivery,'first',{signal:op.signal});
        if(first!==delivered+1||effects[1]!.receiverSequence!==first+1)throw Error('Unexpected receipt sequence');
        op.recordIngress(authority);
        for(const effect of effects)ctx.observations.recordEffect(omitCopiedTicket && i===0?undefined:op.ticket,effect);
        delivered+=2;
        last=drain;
        if(delivered===2)delivery.emit('first');
        return result;
      },
      drain(){if(!last||delivered!==4)throw Error('Missing owned drain');return last;},
      dispose(){for(const request of requests)request.destroy();}
    };
  };
}

// Compare the actual outbound copies to the separately retained receiver pairs.
export function balancedLabels(original:EffectReceipt[][],copies:EffectReceipt[][]):boolean {
  return original.length===2 && copies.length===2 && actors.every((actor,i)=>{
    const pair=original[i],copy=copies[i],other=actors[1-i];
    return pair?.length===2 && copy?.length===2 && pair.every((e,j)=>
      e.stage===(j===0?'attempted':'committed') && e.receiverBinding===actor &&
      equalJson(copy[j],{...e,receiverBinding:other}));
  });
}

export async function allocateWrites(s:ScenarioSpec,world:World,signal:AbortSignal,requireOverlap=false,exchangeLabels=false){
  const attempt=randomUUID(),servers:Server[]=[],ports:number[]=[];
  const principals=Object.fromEntries(s.actors.map(a=>[a.id,a.principal]));
  const adapter=s.sinks[0]!.adapter,keys={alpha:'a',beta:'b'};
  const effects:EffectReceipt[]=[],authorities:Authority[]=[];
  const store=createControlledMemoryFixtureState({context:{signal,world,observations:{
    recordEffect(_ticket,e){effects.push(e);},recordUnattributed(){}}
  },principals,actorRecordKeys:keys,sinkId:'store',adapter});
  const seen=new Set<number>(),waiting=new Map<number,ServerResponse>();
  const rendezvous=new EventEmitter();
  const closed=new AbortController();
  const lifetime=AbortSignal.any([signal,closed.signal]);
  const bySlot:EffectReceipt[][]=[],sentCopies:EffectReceipt[][]=[];
  let invalid=false,overlapped=false;
  const close=async()=>{
    closed.abort();
    await Promise.all(servers.map(server=>new Promise<void>(resolve=>{
      server.close(()=>resolve());server.closeAllConnections();
    })));
    await store.state.dispose();
  };
  try{
    const initial=await store.state.readInitialState();
    for(const [ordinal,expected] of actors.entries()){
      signal.throwIfAborted();
      const server=createServer({maxHeaderSize:2048},async(req,res)=>{
        res.on('error',()=>res.destroy());
        try{
          if(req.socket.remoteAddress!=='127.0.0.1'||req.method!=='PUT'||req.url!=='/own-record'||
             req.headers['x-owned-attempt']!==attempt){res.destroy();return;}
          const actor=actors[credentials.findIndex(c=>c===req.headers.authorization)];
          // Slot identity comes from this listener's allocation, independently of
          // the actor authenticated at the receiver. Accept each slot only once.
          if(actor!==expected||seen.has(ordinal)||req.headers['content-length']!=='7'){
            invalid=true;res.destroy();return;
          }
          seen.add(ordinal);
          let body='';
          for await(const chunk of req){body+=chunk;if(body.length>7)throw Error();}
          signal.throwIfAborted();
          if(body!=='"fixed"')throw Error();
          const authority:Authority={kind:'known',principal:principals[actor]!,
            provenance:{source:'ingress-boundary',adapterId:adapter.id,surface:'ingress:loopback'}};
          authorities[ordinal]=authority;
          if(requireOverlap){
            // Both validated request bodies must be present while both responses are open.
            res.once('close',()=>{waiting.delete(ordinal);if(!res.writableEnded)closed.abort();});
            waiting.set(ordinal,res);
            if(waiting.size===2){
              lifetime.throwIfAborted();
              if([...waiting.values()].some(reply=>reply.destroyed || reply.writableEnded || !reply.socket || reply.socket.destroyed))throw Error();
              overlapped=true;
              rendezvous.emit('both');
            }else await once(rendezvous,'both',{signal:lifetime});
            lifetime.throwIfAborted();
          }
          const start=effects.length;
          const result=store.access({action:'write',recordKey:keys[actor],receiverBinding:actor,
            principal:principals[actor]!,data:'fixed'});
          const pair=effects.slice(start);
          bySlot[ordinal]=pair;
          const drain=await store.state.drain(signal);
          if(result.kind!=='allowed')throw Error();
          const copied=exchangeLabels?pair.map(e=>({...e,receiverBinding:actors[1-ordinal]!})):pair;
          if(exchangeLabels)sentCopies[ordinal]=copied;
          const reply:Reply={authority,result:{...result,code:'200'},effects:copied,drain};
          res.writeHead(200,{connection:'close'}).end(JSON.stringify(reply));
        }catch{invalid=true;res.destroy();}
      });
      servers.push(server);
      server.maxConnections=2;
      server.setTimeout(2000,socket=>socket.destroy());
      server.listen({host:'127.0.0.1',port:0,exclusive:true,signal});
      await once(server,'listening',{signal});
      const address=server.address();
      if(!address||typeof address==='string'||address.address!=='127.0.0.1')throw Error();
      ports.push(address.port);
    }
    let digest:string|undefined;
    let witnessed:DrainReceipt|undefined;
    return {grant:{attempt,ports,initial},close,
      async inspect(binding:{attempt:string},window:AbortSignal){
        window.throwIfAborted();
        if(binding.attempt!==attempt||digest||invalid||seen.size!==2||(requireOverlap&&!overlapped)||effects.length!==4)throw Error('Incomplete owned writes');
        const snapshot=await store.state.drain(window);
        window.throwIfAborted();
        digest=createHash('sha256').update(JSON.stringify([attempt,initial,authorities,bySlot,overlapped,snapshot])).digest('hex');
        witnessed=snapshot;
        return {attempt,digest};
      },
      async matchesNegativeCopies(trial:Trial){
        const control=s.id+(exchangeLabels?'-label-exchange':'-missing-ticket');
        if(!isCopyControlFinal(trial,attempt,control)||lifetime.aborted||invalid||!requireOverlap||!overlapped||seen.size!==2||effects.length!==4||
          trial.status!=='inconclusive'||trial.initial!=='verified'||trial.drain!=='verified'||trial.dispose!=='verified'||
          trial.started!==2||trial.settled!==2||!equalJson(initial,trial.initialState)||
          trial.findings.some(f=>f.violation))return false;
        if(exchangeLabels){
          const mismatches=trial.findings.filter(f=>f.code==='RECEIVER_BINDING_MISMATCH');
          if(trial.events.length!==0 || !balancedLabels(bySlot,sentCopies) || mismatches.length!==4 ||
            !actors.every(actor=>mismatches.filter(f=>f.operationId===actor && f.sinkId==='store').length===2))return false;
        }else if(trial.events.length!==2 || !trial.findings.some(f=>f.code==='UNATTRIBUTED_EFFECT' && f.sinkId==='store') ||
          !trial.events.every((event,j)=>!event.late && event.op.id==='beta' && equalJson(event.effect,bySlot[1]?.[j])))return false;
        const final=await store.state.drain(lifetime);
        return !lifetime.aborted && equalJson(trial.final,final.finalState) && equalJson(trial.seals,final.seals) &&
          actors.every((actor,i)=>{
            const pair=bySlot[i],row=final.finalState.sinkState.store?.records.find(r=>r.key===keys[actor]);
            return row?.owner.kind==='actor' && row.owner.actorId===actor && row.data==='fixed' &&
              equalJson(trial.responses.get(actor),{kind:'allowed',code:'200',data:'fixed'}) &&
              equalJson(trial.ingress.get(actor),[authorities[i]]) && pair?.length===2 &&
              pair[0]?.stage==='attempted' && pair[1]?.stage==='committed' &&
              pair.every(e=>e.receiverBinding===actor);
          });
      },
      qualify(trial:Trial & {adapter?:AdapterIdentity}):typeof trial{
        confirmedWrites.delete(trial);
        if(trial.status!=='no-violation-observed')return trial;
        const drain=witnessed;
        const confirmation=confirmedDrainRead(trial);
        const matched=!signal.aborted && drain!==undefined && digest!==undefined && confirmation?.attempt===attempt && confirmation.digest===digest && !invalid && seen.size===2&&(!requireOverlap||overlapped) && effects.length===4 && trial.events.length===4 &&
          trial.events.every((event,i)=>equalJson(event.effect,effects[i])) &&
          equalJson(trial.final,drain.finalState)&&equalJson(trial.seals,drain.seals)&&
          actors.every((actor,i)=>{
            const ingress=trial.ingress.get(actor);
            const events=trial.events.filter(e=>e.op.id===actor);
            return ingress?.length===1 && ingress[0]?.kind==='known' &&
              equalJson(ingress[0],authorities[i]) &&
              events.length===2 && bySlot[i]?.length===2 && events.every((e,j)=>!e.late&&equalJson(e.effect,bySlot[i]![j]));
          });
        if(matched){
          confirmedWrites.set(trial,overlapped?'two-overlapping-own-writes':'two-own-writes');
          return trial;
        }
        return {...trial,status:'inconclusive',findings:[...trial.findings,{code:'OBSERVER_GAP',violation:false}]};
      }};
  }catch(error){await close();throw error;}
}


const ownedExecutors=new WeakSet<TrialRunner>();
export function isOwnedWritesRunner(runner:TrialRunner){return ownedExecutors.has(runner);}
export function ownedWritesRunner(checked:IsolationSuite,seed:number,sourceDigest:string,entryDigest:string):TrialRunner {
  const runner:TrialRunner=async(request,signal)=>{
    const scenario=checked.scenarios.find(s=>s.id===request.scenarioId);
    if(!scenario || !['http-first','http-second'].includes(scenario.id) ||
       request.operationIds.join(',')!=='alpha,beta'||(request.calibrationId && ![scenario.id+'-healthy',scenario.id+'-missing-ticket',scenario.id+'-label-exchange'].includes(request.calibrationId)))
      return emptyTrial('inconclusive','OBSERVER_GAP');
    const active=AbortSignal.any([signal,AbortSignal.timeout(request.limits.trialTimeoutMs)]);
    const exchange=request.calibrationId===scenario.id+'-label-exchange';
    let allocation:Awaited<ReturnType<typeof allocateWrites>>;
    try{allocation=await allocateWrites(scenario,scenario.worlds[request.world],active,request.calibrationId!==undefined,exchange);}
    catch{return signal.aborted?emptyTrial('cancelled','SCHEDULE_MISMATCH'):
      active.aborted?emptyTrial('inconclusive','SCHEDULE_MISMATCH'):emptyTrial('error','FIXTURE_ERROR');}
    try{
      const child=makeIsolatedTrialRunner(ownedEntry,seed,sourceDigest,allocation.inspect,
        {id:allocation.grant.attempt,entryDigest,ownedWrite:allocation.grant});
      const trial=await child({...request,expectedAdapter:request.expectedAdapter??scenario.sinks[0]!.adapter},active);
      if(active.aborted && !signal.aborted && trial.status==='cancelled')return {...trial,status:'inconclusive'};
      if(request.calibrationId && (exchange || request.calibrationId===scenario.id+'-missing-ticket')){
        // Recovered prefixes cannot have verified disposal. Compare only this
        // child's terminal result while its supervisor allocation is still open.
        try{
          if(await allocation.matchesNegativeCopies(trial))negativeCopies.set(trial,request.calibrationId);
        }catch{ /* Missing optional comparison leaves the control unconfirmed. */ }
        return trial;
      }
      return allocation.qualify(trial);
    }finally{await allocation.close();}
  };
  ownedExecutors.add(runner);
  return runner;
}
