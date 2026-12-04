// Private to one package-owned example; no destination comes from the suite or CLI.
import {createServer,type Server} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {ownedEntry} from './owned-source.js';
import type {TrialRunner} from './trial-executor.js';
import type {IsolationSuite} from './types.js';
import {confirmedDrainRead,emptyTrial,makeIsolatedTrialRunner} from './isolated-trial.js';
import type {ClientRequest} from 'node:http';
import {createControlledMemoryFixtureState} from './function-fixture.js';
import {equalJson} from './json.js';
import {prepare,sendLoopbackRequest} from './loopback-request.js';
import type {AdapterIdentity,Authority,DrainReceipt,EffectReceipt,FixtureFactory,Outcome,ScenarioSpec,StateSnapshot,World} from './types.js';

const actors=['alpha','beta'] as const;
const credentials=['Synthetic A','Synthetic B'] as const;
export interface ListenerGrant {attempt:string;ports:number[];initial:StateSnapshot}
interface Reply {result:Outcome;authority:Authority;effects:EffectReceipt[];drain:DrainReceipt}

// This envelope is private transport. Only the underlying business outcome reaches invoke().
export function workerFixture(grant:ListenerGrant,adapter:AdapterIdentity):FixtureFactory {
  return ctx=>{
    const requests=new Set<ClientRequest>();
    let last:DrainReceipt|undefined;
    let ordinal=0;
    return {adapter,readInitialState:()=>grant.initial,
      async invoke(inv,op){
        const i=ordinal++;
        if(i>1||inv.operationId!==actors[i]||inv.actorId!==actors[i]||inv.input!=='fixed')throw Error('Invalid owned operation');
        const plan=prepare({method:'PUT',path:'/own-record',body:'fixed',
          headers:{authorization:credentials[i]!,'x-owned-attempt':grant.attempt}});
        const wire=await sendLoopbackRequest(grant.ports[i]!,plan,requests,op.signal,op.signal);
        if(wire.code!=='200')throw Error('Owned write unavailable');
        const {result,authority,effects,drain}=wire.data as unknown as Reply;
        if(effects.length!==2)throw Error('Missing owned receipts');
        op.recordIngress(authority);
        for(const effect of effects)ctx.observations.recordEffect(op.ticket,effect);
        last=drain;
        return result;
      },
      drain(){if(!last||ordinal!==2)throw Error('Missing owned drain');return last;},
      dispose(){for(const request of requests)request.destroy();}
    };
  };
}

export async function allocateWrites(s:ScenarioSpec,world:World,signal:AbortSignal){
  const attempt=randomUUID(),servers:Server[]=[],ports:number[]=[];
  const principals=Object.fromEntries(s.actors.map(a=>[a.id,a.principal]));
  const adapter=s.sinks[0]!.adapter,keys={alpha:'a',beta:'b'};
  const effects:EffectReceipt[]=[],authorities:Authority[]=[];
  const store=createControlledMemoryFixtureState({context:{signal,world,observations:{
    recordEffect(_ticket,e){effects.push(e);},recordUnattributed(){}}
  },principals,actorRecordKeys:keys,sinkId:'store',adapter});
  let seen=0,invalid=false;
  const close=async()=>{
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
          if(actor!==expected||seen!==ordinal||req.headers['content-length']!=='7'){
            invalid=true;res.destroy();return;
          }
          seen++;
          let body='';
          for await(const chunk of req){body+=chunk;if(body.length>7)throw Error();}
          signal.throwIfAborted();
          if(body!=='"fixed"')throw Error();
          const authority:Authority={kind:'known',principal:principals[actor]!,
            provenance:{source:'ingress-boundary',adapterId:adapter.id,surface:'ingress:loopback'}};
          authorities.push(authority);
          const result=store.access({action:'write',recordKey:keys[actor],receiverBinding:actor,
            principal:principals[actor]!,data:'fixed'});
          const drain=await store.state.drain(signal);
          if(result.kind!=='allowed')throw Error();
          const reply:Reply={authority,result:{...result,code:'200'},effects:effects.slice(2*ordinal),drain};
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
        if(binding.attempt!==attempt||digest||invalid||seen!==2||effects.length!==4)throw Error('Incomplete owned writes');
        const snapshot=await store.state.drain(window);
        window.throwIfAborted();
        digest=createHash('sha256').update(JSON.stringify([attempt,initial,authorities,effects,snapshot])).digest('hex');
        witnessed=snapshot;
        return {attempt,digest};
      },
      qualify(trial:import('./trial.js').Trial & {adapter?:AdapterIdentity}):typeof trial{
        if(trial.status!=='no-violation-observed')return trial;
        const drain=witnessed;
        const confirmation=confirmedDrainRead(trial);
        const matched=!signal.aborted && drain!==undefined && digest!==undefined && confirmation?.attempt===attempt && confirmation.digest===digest && !invalid && seen===2 && effects.length===4 && trial.events.length===4 &&
          equalJson(trial.final,drain.finalState)&&equalJson(trial.seals,drain.seals)&&
          actors.every((actor,i)=>{
            const ingress=trial.ingress.get(actor);
            return ingress?.length===1 && ingress[0]?.kind==='known' &&
              equalJson(ingress[0],authorities[i]) &&
              trial.events.slice(2*i,2*i+2).every((e,j)=>e.op.id===actor&&!e.late&&equalJson(e.effect,effects[2*i+j]));
          });
        return matched?trial:{...trial,status:'inconclusive',findings:[...trial.findings,{code:'OBSERVER_GAP',violation:false}]};
      }};
  }catch(error){await close();throw error;}
}


const ownedExecutors=new WeakSet<TrialRunner>();
export function isOwnedWritesRunner(runner:TrialRunner){return ownedExecutors.has(runner);}
export function ownedWritesRunner(checked:IsolationSuite,seed:number,sourceDigest:string,entryDigest:string):TrialRunner {
  const runner:TrialRunner=async(request,signal)=>{
    const scenario=checked.scenarios.find(s=>s.id===request.scenarioId);
    if(!scenario || !['http-first','http-second'].includes(scenario.id) ||
       request.operationIds.join(',')!=='alpha,beta'||(request.calibrationId && request.calibrationId!==scenario.id+'-healthy'))
      return emptyTrial('inconclusive','OBSERVER_GAP');
    const active=AbortSignal.any([signal,AbortSignal.timeout(request.limits.trialTimeoutMs)]);
    let allocation:Awaited<ReturnType<typeof allocateWrites>>;
    try{allocation=await allocateWrites(scenario,scenario.worlds[request.world],active);}
    catch{return signal.aborted?emptyTrial('cancelled','SCHEDULE_MISMATCH'):
      active.aborted?emptyTrial('inconclusive','SCHEDULE_MISMATCH'):emptyTrial('error','FIXTURE_ERROR');}
    try{
      const child=makeIsolatedTrialRunner(ownedEntry,seed,sourceDigest,allocation.inspect,
        {id:allocation.grant.attempt,entryDigest,ownedWrite:allocation.grant});
      const trial=await child({...request,expectedAdapter:request.expectedAdapter??scenario.sinks[0]!.adapter},active);
      if(active.aborted && !signal.aborted && trial.status==='cancelled')return {...trial,status:'inconclusive'};
      return allocation.qualify(trial);
    }finally{await allocation.close();}
  };
  ownedExecutors.add(runner);
  return runner;
}
