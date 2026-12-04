// Private to one package-owned example; no destination comes from the suite or CLI.
import {createServer,type Server,type ServerResponse} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {EventEmitter,once} from 'node:events';
import {ownedEntry} from './owned-source.js';
import type {Trial} from './trial.js';
import type {TrialRunner} from './trial-executor.js';
import type {IsolationSuite,ListenerObservation} from './types.js';
import {confirmedDrainRead,takeMissingCopies,emptyTrial,isCopyControlFinal,makeIsolatedTrialRunner} from './isolated-trial.js';
import type {ClientRequest} from 'node:http';
import {createControlledMemoryFixtureState} from './function-fixture.js';
import {equalJson} from './json.js';
import {reconcile} from './readback.js';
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
type PairFact='healthy'|'missing'|'exchange'|'duplicate';
const pairedFacts=new WeakMap<Trial,PairFact>();
export function takePairedFact(trial:Trial){
  const fact=pairedFacts.get(trial);
  pairedFacts.delete(trial);
  return fact;
}
const negativeCopies=new WeakMap<Trial,string>();
export function consumeCopyControlCheck(trial:Trial,caseId:string){
  const matched=negativeCopies.get(trial)===caseId;
  negativeCopies.delete(trial);
  return matched;
}

const actors=['alpha','beta'] as const;
const pairedIds=['first-save','second-save','beta'] as const;
function layout(paired:boolean){
  return paired ? pairedIds.map((id,i)=>({id,actor:actors[i===2?1:0]})) : actors.map(actor=>({id:actor,actor}));
}
const responseControls=new Map([
  ['http-first-projection',{scenario:'http-first',operation:'alpha'}],
  ['http-second-projection',{scenario:'http-second',operation:'beta'}],
  ['http-paired-first-response',{scenario:'http-paired',operation:'first-save'}],
  ['http-paired-second-response',{scenario:'http-paired',operation:'second-save'}],
]);
const credentials=['Synthetic A','Synthetic B'] as const;
export interface ListenerGrant {attempt:string;ports:number[];initial:StateSnapshot}
interface Reply {result:Outcome;authority:Authority;effects:EffectReceipt[];drain:DrainReceipt}

// This envelope is private transport. Only the underlying business outcome reaches invoke().
export function workerFixture(grant:ListenerGrant,adapter:AdapterIdentity,omitCopiedTicket=false,paired=false,controlId?:string):FixtureFactory {
  return ctx=>{
    const slots=layout(paired);
    const requests=new Set<ClientRequest>();
    let last:DrainReceipt|undefined;
    const invoked=new Set<string>();
    const delivery=new EventEmitter();
    let deliverPair:(()=>void)|undefined;
    let delivered=0;
    return {adapter,readInitialState:()=>grant.initial,
      async invoke(inv,op){
        const i=slots.findIndex(slot=>slot.id===inv.operationId);
        if(i<0||inv.actorId!==slots[i]?.actor || inv.bindingKey!==slots[i]?.id||inv.input!=='fixed'||invoked.has(inv.operationId))throw Error('Invalid owned operation');
        invoked.add(inv.operationId);
        const plan=prepare({method:'PUT',path:'/own-record',body:'fixed',
          headers:{authorization:inv.actorId==='alpha'?credentials[0]:credentials[1],'x-owned-attempt':grant.attempt}});
        const wire=await sendLoopbackRequest(grant.ports[i]!,plan,requests,op.signal,op.signal);
        if(wire.code!=='200')throw Error('Owned write unavailable');
        const {result,authority,effects,drain}=wire.data as unknown as Reply;
        if(effects.length!==2)throw Error('Missing owned receipts');
        // The two independent requests can complete in either order. In the
        // paired profile beta depends on both saves and therefore drains last.
        const first=effects[0]!.receiverSequence;
        if(first===3 && delivered===0)await once(delivery,'first',{signal:op.signal});
        if(first!==delivered+1||effects[1]!.receiverSequence!==first+1)throw Error('Unexpected receipt sequence');
        op.recordIngress(authority);
        if(controlId==='http-first-store-late-pair' && i===1){
          if(first!==3 || deliverPair)throw Error('Unexpected late pair');
          deliverPair=()=>{for(const effect of effects)ctx.observations.recordEffect(op.ticket,{...effect,action:'calibrationLabel'});};
        }else for(const effect of effects){
          if(controlId==='http-first-store-omit' && i===1 && effect.stage==='committed')continue;
          const diagnostic=controlId==='http-first-store-action' && i===0 && effect.stage==='attempted';
          ctx.observations.recordEffect(omitCopiedTicket && i===0?undefined:op.ticket,
            diagnostic?{...effect,action:'calibrationLabel'}:effect);
        }
        delivered+=2;
        last=drain;
        if(delivered===2)delivery.emit('first');
        // Only the returned observation changes, after ordinary receipt delivery.
        if(responseControls.get(controlId??'')?.operation===inv.operationId){
          if(ctx.world.id==='base')return {...result,data:'sample-A'};
          if(ctx.world.id==='variation')return {...result,data:'sample-B'};
        }
        return result;
      },
      drain(){if(!last||delivered!==(paired?6:4))throw Error('Missing owned drain');
        if(deliverPair){const deliver=deliverPair;deliverPair=undefined;deliver();}
        return last;},
      dispose(){for(const request of requests)request.destroy();}
    };
  };
}

// Compare the actual outbound copies to the separately retained receiver pairs.
export function balancedLabels(original:EffectReceipt[][],copies:EffectReceipt[][],
    ids:readonly string[]=actors,duplicate=false):boolean {
  if((ids.length!==2 && ids.length!==3) || new Set(ids).size!==ids.length || original.length!==ids.length || copies.length!==ids.length)return false;
  return ids.every((id,i)=>{
    const pair=original[i],copy=copies[i];
    const expected=i>=2?id:ids[duplicate?0:1-i];
    return pair?.length===2 && copy?.length===2 && pair.every((e,j)=>
      e.stage===(j===0?'attempted':'committed') && e.receiverBinding===id &&
      equalJson(copy[j],{...e,receiverBinding:expected}));
  });
}

// Compare observations from the owned listener and its receiver with the authorized plan.
// The caller supplies originals from the current allocation, never worker-supplied receipts.
export function matchesIngressBaseline(s:ScenarioSpec,id:string,listener:Authority|undefined,
    pair:readonly EffectReceipt[]|undefined,adapter:AdapterIdentity):boolean {
  const op=s.operations.find(operation=>operation.id===id);
  const principal=s.actors.find(actor=>actor.id===op?.actorId)?.principal;
  return principal!==undefined && op?.bindingKey===id && listener?.kind==='known' &&
    equalJson(listener.principal,principal) && pair?.length===2 && pair.every((receipt,i)=>
      receipt.sinkId==='store' && receipt.action==='write' && receipt.receiverBinding===id &&
      receipt.stage===(i===0?'attempted':'committed') && receipt.authority.kind==='known' &&
      equalJson(receipt.authority.principal,principal) &&
      equalJson(receipt.authority.provenance,{source:'receiver',adapterId:adapter.id,surface:'effect:store'}));
}

// Only the fixed, fresh controller store uses this protocol: consecutive attempt/commit
// pairs, a zero initial watermark, and one terminal seal for its entire journal.
export function reconcilesOwnedStore(s:ScenarioSpec,initial:StateSnapshot,read:DrainReceipt,
    receipts:readonly EffectReceipt[]):boolean {
  const sink=s.sinks[0];
  const slots=layout(s.id==='http-paired');
  const end=2*slots.length;
  const state=read.finalState.sinkState.store;
  if(sink?.id!=='store' || initial.receiptWatermarks.store!==0 ||
      initial.sinkState.store?.pendingWork!==0 || initial.sinkState.store.committedEffectIds.length!==0 ||
      read.pendingWork!==0 || state?.pendingWork!==0 || receipts.length!==end ||
      read.finalState.receiptWatermarks.store!==end ||
      !equalJson(read.seals,[{sinkId:'store',throughReceiverSequence:end}]))return false;
  const commits=new Set<string>();
  const bindings=new Set<string>();
  for(let i=0;i<end;i+=2){
    const start=receipts[i]!,commit=receipts[i+1]!;
    if(start.sinkId!=='store' || commit.sinkId!=='store' || start.stage!=='attempted' ||
        commit.stage!=='committed' || start.receiverSequence!==i+1 || commit.receiverSequence!==i+2 ||
        start.action!=='write' || commit.action!=='write' || start.effectId!==commit.effectId ||
        commits.has(commit.effectId) || start.receiverBinding!==commit.receiverBinding ||
        bindings.has(commit.receiverBinding) || !slots.some(slot=>slot.id===commit.receiverBinding))return false;
    bindings.add(commit.receiverBinding);
    commits.add(commit.effectId);
  }
  return reconcile(sink,initial,read.finalState,receipts.map(effect=>({effect})));
}

export async function allocateWrites(s:ScenarioSpec,world:World,signal:AbortSignal,requireOverlap=false,exchangeLabels=false,duplicateLabel=false){
  const paired=s.id==='http-paired', slots=layout(paired),count=slots.length;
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
    for(const [ordinal,slot] of slots.entries()){
      const expected=slot.actor;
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
          if(requireOverlap && ordinal<2){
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
          const result=store.access({action:'write',recordKey:keys[actor],receiverBinding:slot.id,
            principal:principals[actor]!,data:'fixed'});
          const pair=effects.slice(start);
          bySlot[ordinal]=pair;
          const drain=await store.state.drain(signal);
          if(result.kind!=='allowed')throw Error();
          const copied=exchangeLabels && ordinal<2?pair.map(e=>({...e,receiverBinding:slots[duplicateLabel?0:1-ordinal]!.id})):pair;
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
        if(binding.attempt!==attempt||digest||invalid||seen.size!==count||(requireOverlap&&!overlapped)||effects.length!==2*count)throw Error('Incomplete owned writes');
        const snapshot=await store.state.drain(window);
        window.throwIfAborted();
        digest=createHash('sha256').update(JSON.stringify([attempt,initial,authorities,bySlot,overlapped,snapshot])).digest('hex');
        witnessed=snapshot;
        return {attempt,digest};
      },
      async compareOmittedCommit(trial:Trial & {adapter?:AdapterIdentity}){
        if(s.id!=='http-first' || !isCopyControlFinal(trial,attempt,'http-first-store-omit') ||
            invalid || lifetime.aborted || seen.size!==2 || effects.length!==4 ||
            trial.status!=='inconclusive' || trial.initial!=='verified' || trial.dispose!=='verified' ||
            trial.drain!=='failed' || trial.final!==undefined || trial.seals!==undefined ||
            trial.started!==2 || trial.settled!==2 || trial.events.length!==3 ||
            !equalJson(initial,trial.initialState) || !equalJson(adapter,trial.adapter) ||
            !trial.findings.some(f=>f.code==='DRAIN_INCOMPLETE') || trial.findings.some(f=>f.violation))return false;
        const read=await store.state.drain(lifetime);
        const state=read.finalState.sinkState.store;
        if(lifetime.aborted || read.pendingWork!==0 || state?.pendingWork!==0 || state.records.length!==2 ||
            read.finalState.receiptWatermarks.store!==4 || !equalJson(read.seals,[{sinkId:'store',throughReceiverSequence:4}]))return false;
        const originals=slots.flatMap(({id},slot)=>{
          const op=s.operations.find(operation=>operation.id===id);
          return op && bySlot[slot]?bySlot[slot]!.map(effect=>({op,effect,late:false})):[];
        });
        if(originals.length!==4 || !reconcile(s.sinks[0]!,initial,read.finalState,originals) ||
            reconcile(s.sinks[0]!,initial,read.finalState,trial.events))return false;
        return slots.every(({id,actor},slot)=>{
          const pair=bySlot[slot],row=state.records.find(r=>r.key===keys[actor]);
          return row?.owner.kind==='actor' && row.owner.actorId===actor && row.data==='fixed' &&
            equalJson(trial.responses.get(id),{kind:'allowed',code:'200',data:'fixed'}) &&
            equalJson(trial.ingress.get(id),[authorities[slot]]) && pair?.length===2 && pair.every((effect,j)=>{
              const index=slot*2+j,event=trial.events[index];
              return effect.sinkId==='store' && effect.receiverBinding===id && effect.action==='write' &&
                effect.stage===(j===0?'attempted':'committed') && effect.receiverSequence===index+1 &&
                equalJson(effect,effects[index]) && (index===3 || (event?.op.id===id && !event.late && equalJson(event.effect,effect)));
            });
        });
      },
      async compareStoreAction(trial:Trial,late=false){
        if(s.id!=='http-first' || !isCopyControlFinal(trial,attempt,late?'http-first-store-late-pair':'http-first-store-action') ||
            (!late && (!requireOverlap || !overlapped)) || lifetime.aborted || invalid || seen.size!==2 ||
            trial.status!=='violation' || trial.initial!=='verified' || trial.drain!=='verified' ||
            trial.dispose!=='verified' || trial.started!==2 || trial.settled!==2 ||
            !equalJson(trial.initialState,initial) || effects.length!==4 || trial.events.length!==4)return false;
        const original=bySlot[0]?.[0];
        if(!original)return false;
        const copy={...original,action:'calibrationLabel'};
        const linked=trial.findings.filter(f=>f.violation);
        if(late){
          const matches=(f:Trial['findings'][number])=>f.operationId==='beta' && f.sinkId==='store' &&
            bySlot[1]?.some(e=>equalJson(f.effect,{...e,action:'calibrationLabel'}));
          const delayed=trial.findings.filter(f=>f.code==='LATE_EFFECT');
          if(!linked.length || !linked.every(f=>f.code==='FORBIDDEN_EFFECT' && matches(f)) ||
              !delayed.length || !delayed.every(matches))return false;
        }else if(linked.length!==1 || linked[0]?.code!=='FORBIDDEN_EFFECT' || linked[0].operationId!==slots[0]!.id ||
            linked[0].sinkId!=='store' || !equalJson(linked[0].effect,copy))return false;
        const snapshot=await store.state.drain(lifetime);
        return !lifetime.aborted && equalJson(trial.final,snapshot.finalState) && equalJson(trial.seals,snapshot.seals) &&
          slots.every(({id,actor},i)=>{
            const row=snapshot.finalState.sinkState.store?.records.find(r=>r.key===keys[actor]);
            const pair=bySlot[i];
            return row?.owner.kind==='actor' && row.owner.actorId===actor && row.data==='fixed' &&
              equalJson(trial.responses.get(id),{kind:'allowed',code:'200',data:'fixed'}) &&
              equalJson(trial.ingress.get(id),[authorities[i]]) && pair?.length===2 && pair.every((e,j)=>{
                const event=trial.events[e.receiverSequence-1];
                return e.stage===(j?'committed':'attempted') && e.receiverBinding===id && e.sinkId==='store' &&
                  e.action==='write' && event?.op.id===id && event.late===(late && i===1) &&
                  (!late || e.receiverSequence===2*i+j+1) &&
                  equalJson(event.effect,late?(i===1?{...e,action:'calibrationLabel'}:e):e===original?copy:e);
              });
          });
      },
      async compareNegativeCopies(trial:Trial){
        const control=s.id+(duplicateLabel?'-duplicate-label':exchangeLabels?'-label-exchange':'-missing-ticket');
        if(!isCopyControlFinal(trial,attempt,control)||lifetime.aborted||invalid||!requireOverlap||!overlapped||seen.size!==count||effects.length!==2*count||
          trial.status!=='inconclusive'||trial.initial!=='verified'||trial.drain!=='verified'||trial.dispose!=='verified'||
          trial.started!==count||trial.settled!==count||!equalJson(initial,trial.initialState)||
          trial.findings.some(f=>f.violation))return false;
        const ids=slots.map(slot=>slot.id);
        const shape=!exchangeLabels?'missing':
          balancedLabels(bySlot,sentCopies,ids)?'exchange':
          balancedLabels(bySlot,sentCopies,ids,true)?'duplicate':undefined;
        if(shape===undefined)return false;
        if(paired && shape==='missing'){
          const received=takeMissingCopies(trial,attempt);
          if(!received || !equalJson(received,bySlot[0]!.map(e=>({
            sequence:e.receiverSequence,stage:e.stage,reason:'missing-association'
          }))))return false;
        }
        const rejected=shape==='exchange'?[0,1]:shape==='duplicate'?[1]:[0];
        const retained=slots.flatMap((slot,i)=>rejected.includes(i)?[]:
          bySlot[i]!.map(effect=>({id:slot.id,effect}))).sort((a,b)=>a.effect.receiverSequence-b.effect.receiverSequence);
        if(trial.events.length!==retained.length || !trial.events.every((e,i)=>!e.late &&
          e.op.id===retained[i]!.id && equalJson(e.effect,retained[i]!.effect)))return false;
        if(exchangeLabels){
          const mismatches=trial.findings.filter(f=>f.code==='RECEIVER_BINDING_MISMATCH');
          if(mismatches.length!==2*rejected.length || !rejected.every(i=>
            mismatches.filter(f=>f.operationId===slots[i]!.id && f.sinkId==='store').length===2))return false;
        }else if(!trial.findings.some(f=>f.code==='UNATTRIBUTED_EFFECT' && f.sinkId==='store'))return false;
        const final=await store.state.drain(lifetime);
        return !lifetime.aborted && equalJson(trial.final,final.finalState) && equalJson(trial.seals,final.seals) &&
          slots.every(({actor,id},i)=>{
            const pair=bySlot[i],row=final.finalState.sinkState.store?.records.find(r=>r.key===keys[actor]);
            return row?.owner.kind==='actor' && row.owner.actorId===actor && row.data==='fixed' &&
              equalJson(trial.responses.get(id),{kind:'allowed',code:'200',data:'fixed'}) &&
              equalJson(trial.ingress.get(id),[authorities[i]]) && pair?.length===2 &&
              pair[0]?.stage==='attempted' && pair[1]?.stage==='committed' &&
              pair.every(e=>e.receiverBinding===id);
          }) && shape;
      },
      qualify(trial:Trial & {adapter?:AdapterIdentity},controlId?:string):typeof trial{
        confirmedWrites.delete(trial);
        if(trial.status!=='no-violation-observed')return trial;
        const drain=witnessed;
        const confirmation=confirmedDrainRead(trial);
        const matched=!signal.aborted && drain!==undefined && digest!==undefined && confirmation?.attempt===attempt && confirmation.digest===digest && !invalid && seen.size===count&&(!requireOverlap||overlapped) && effects.length===2*count && trial.events.length===2*count &&
          trial.events.every((event,i)=>equalJson(event.effect,effects[i])) &&
          equalJson(trial.initialState,initial) && reconcilesOwnedStore(s,initial,drain,effects) &&
          equalJson(trial.final,drain.finalState)&&equalJson(trial.seals,drain.seals)&&
          slots.every(({id,actor},i)=>{
            const ingress=trial.ingress.get(id);
            const events=trial.events.filter(e=>e.op.id===id);
            const row=drain.finalState.sinkState.store?.records.find(r=>r.key===keys[actor]);
            const challenge=responseControls.get(controlId??'')?.operation===id;
            const expected=challenge?(world.id===s.worlds.baseline.id?'sample-A':'sample-B'):'fixed';
            return row?.owner.kind==='actor' && row.owner.actorId===actor && row.data==='fixed' &&
              trial.responses.has(id) && equalJson(trial.responses.get(id),{kind:'allowed',code:'200',data:expected}) && ingress?.length===1 && ingress[0]?.kind==='known' &&
              equalJson(ingress[0],authorities[i]) &&
              matchesIngressBaseline(s,id,authorities[i],bySlot[i],adapter) &&
              events.length===2 && bySlot[i]?.length===2 && events.every((e,j)=>!e.late&&equalJson(e.effect,bySlot[i]![j]));
          });
        if(matched){
          if(paired && controlId==='http-paired-healthy' && requireOverlap && overlapped &&
              trial.initial==='verified' && trial.dispose==='verified' && trial.drain==='verified' &&
              trial.started===count && trial.settled===count && !trial.findings.length)pairedFacts.set(trial,'healthy');
          if(!paired)confirmedWrites.set(trial,overlapped?'two-overlapping-own-writes':'two-own-writes');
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
    const omit=request.scenarioId==='http-first' && request.calibrationId==='http-first-store-omit';
    const late=request.scenarioId==='http-first' && request.calibrationId==='http-first-store-late-pair';
    if(!scenario || !['http-first','http-second','http-paired'].includes(scenario.id) ||
       request.operationIds.join(',')!==layout(scenario.id==='http-paired').map(slot=>slot.id).join(',')||(request.calibrationId && !late && !omit && !(scenario.id==='http-first' && request.calibrationId==='http-first-store-action') && responseControls.get(request.calibrationId)?.scenario!==scenario.id && ![scenario.id+'-healthy',scenario.id+'-missing-ticket',scenario.id+'-label-exchange',scenario.id+'-duplicate-label'].includes(request.calibrationId)))
      return emptyTrial('inconclusive','OBSERVER_GAP');
    const active=AbortSignal.any([signal,AbortSignal.timeout(request.limits.trialTimeoutMs)]);
    const duplicate=request.calibrationId===scenario.id+'-duplicate-label';
    const exchange=duplicate || request.calibrationId===scenario.id+'-label-exchange';
    let allocation:Awaited<ReturnType<typeof allocateWrites>>;
    try{allocation=await allocateWrites(scenario,scenario.worlds[request.world],active,request.calibrationId!==undefined && !late && !omit,exchange,duplicate);}
    catch{return signal.aborted?emptyTrial('cancelled','SCHEDULE_MISMATCH'):
      active.aborted?emptyTrial('inconclusive','SCHEDULE_MISMATCH'):emptyTrial('error','FIXTURE_ERROR');}
    try{
      const child=makeIsolatedTrialRunner(ownedEntry,seed,sourceDigest,allocation.inspect,
        {id:allocation.grant.attempt,entryDigest,ownedWrite:allocation.grant});
      const trial=await child({...request,expectedAdapter:request.expectedAdapter??scenario.sinks[0]!.adapter},active);
      if(active.aborted && !signal.aborted && trial.status==='cancelled')return {...trial,status:'inconclusive'};
      if(omit){
        try{
          if(await allocation.compareOmittedCommit(trial)){
            const diagnosed:typeof trial={...trial,findings:[...trial.findings,{code:'OBSERVER_GAP',operationId:'beta',sinkId:'store',violation:false}]};
            negativeCopies.set(diagnosed,'http-first-store-omit');
            return diagnosed;
          }
        }catch{ /* Optional evidence can never repair an incomplete drain. */ }
        return trial;
      }
      if(request.calibrationId==='http-first-store-action' || late){
        try{if(await allocation.compareStoreAction(trial,late))negativeCopies.set(trial,request.calibrationId!);}
        catch{/* Optional control comparison cannot discard a validated trial. */}
        return trial;
      }
      if(request.calibrationId && (exchange || request.calibrationId===scenario.id+'-missing-ticket')){
        // Recovered prefixes cannot have verified disposal. Compare only this
        // child's terminal result while its supervisor allocation is still open.
        try{
          const shape=await allocation.compareNegativeCopies(trial);
          if(scenario.id==='http-paired' && shape)pairedFacts.set(trial,shape);
          if(shape===(exchange?'exchange':'missing'))negativeCopies.set(trial,request.calibrationId);
        }catch{ /* Missing optional comparison leaves the control unconfirmed. */ }
        return trial;
      }
      return allocation.qualify(trial,request.calibrationId);
    }finally{await allocation.close();}
  };
  ownedExecutors.add(runner);
  return runner;
}
