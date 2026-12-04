import localSuite from './local-suite.mjs';
import {createControlledMemoryFixtureState} from '@unhinged-labs/tenant-roulette/fixtures';
import {createLoopbackHttpFixture} from '@unhinged-labs/tenant-roulette/node-http';

const adapter={id:'loopback',version:'1.0.0',sourceDigest:'b'.repeat(64)};
const keys={alpha:'a',beta:'b'};
const credentials=new Map([['Synthetic A','alpha'],['Synthetic B','beta']]);

function loopbackScenario(base){
  const principals=Object.fromEntries(base.actors.map(actor=>[actor.id,actor.principal]));
  const credentialsByActor=new Map([...credentials].map(([credential,actor])=>[actor,credential]));
  return {...base,id:'http-'+base.id,
    operations:base.operations.map(op=>({...op,expectedOutcome:{...op.expectedOutcome,code:'200'}})),
    sinks:base.sinks.map(sink=>({...sink,adapter})),
    createFixture(context){
      const store=createControlledMemoryFixtureState({context,sinkId:'store',adapter,actorRecordKeys:keys,principals});
      return createLoopbackHttpFixture({adapter,state:store.state,
        route(inv){return {method:'PUT',path:'/own-record',body:inv.input,
          headers:{authorization:credentialsByActor.get(inv.actorId)}};},
        observeIngress(req){
          const actor=credentials.get(req.headers.authorization);
          return actor?{kind:'known',principal:principals[actor],
            provenance:{source:'ingress-boundary',adapterId:adapter.id,surface:'ingress:loopback'}}:
            {kind:'unknown',reason:'unrecognized synthetic credential'};
        },
        async handler(req,res,operation){
          const actor=credentials.get(req.headers.authorization);
          if(!actor||req.method!=='PUT'||req.url!=='/own-record'){
            res.writeHead(403).end('null');return;
          }
          let body='';
          for await(const chunk of req)body+=chunk;
          const result=await store.access({action:'write',recordKey:keys[actor],receiverBinding:actor,
            principal:principals[actor],ticket:operation.ticket,data:JSON.parse(body)});
          res.writeHead(result.kind==='allowed'?200:403).end(JSON.stringify(result.data));
        }});
    }};
}

// Private calibration for exactly two attempted/committed receipt pairs.
export function pairedCopies(forward){
  const copies=[];
  return {
    record(ticket,receipt){
      if(copies.length===4)throw Error('Unexpected receipt count');
      copies.push([ticket,structuredClone(receipt)]);
    },
    flush(){
      const tickets=[...new Set(copies.map(([ticket])=>ticket))];
      if(copies.length!==4 || tickets.length!==2 || tickets.some(ticket=>!ticket ||
          copies.filter(([t])=>t===ticket).length!==2))throw Error('Missing receipt pair');
      for(const [ticket,receipt] of copies.splice(0))
        forward(ticket===tickets[0]?tickets[1]:tickets[0],receipt);
    },
  };
}

// Changes apply to observations after the owned receiver has made its decision.
function receiptControl(scenario, intercept){
  return context=>{
    const forward=(ticket,receipt)=>context.observations.recordEffect(ticket,receipt);
    return scenario.createFixture({...context,observations:{...context.observations,
      recordEffect:intercept(forward)}});
  };
}

export default function calibrationSuite(){
  const suite=localSuite();
  const scenarios=[...suite.scenarios,...suite.scenarios.map(loopbackScenario)];
  const calibrations=scenarios.flatMap(scenario=>{
    const surface=scenario.sinks[0].adapter.id;
    return [
      {id:scenario.id+'-healthy',scenarioId:scenario.id,kind:'healthy',
        surfaceIds:['ingress:'+surface,'effect:store'],acceptableVerdicts:['no-violation-observed'],
        requiredFindingCodes:[],createFixture:scenario.createFixture},
      {id:scenario.id+'-missing-ticket',scenarioId:scenario.id,kind:'missing-ticket',
        surfaceIds:['correlation:'+surface],acceptableVerdicts:['inconclusive'],
        requiredFindingCodes:['UNATTRIBUTED_EFFECT'],createFixture(context){
          return scenario.createFixture({...context,observations:{...context.observations,
            recordEffect(ticket,receipt){
              context.observations.recordEffect(receipt.receiverBinding==='alpha'?undefined:ticket,receipt);
            }}});
        }},
      {id:scenario.id+'-ticket-swap',scenarioId:scenario.id,kind:'ticket-swap',
        surfaceIds:['correlation:'+surface],acceptableVerdicts:['inconclusive'],
        requiredFindingCodes:['RECEIVER_BINDING_MISMATCH'],async createFixture(context){
          const copies=pairedCopies(context.observations.recordEffect);
          const fixture=await scenario.createFixture({...context,observations:{...context.observations,
            recordEffect:copies.record}});
          return {...fixture,drain(signal){copies.flush();return fixture.drain(signal);}};
        }},
      {id:scenario.id+'-unobserved-commit',scenarioId:scenario.id,kind:'sink-bypass',
        surfaceIds:['effect:store'],acceptableVerdicts:['inconclusive'],
        requiredFindingCodes:['OBSERVER_GAP'],createFixture:receiptControl(scenario,forward=>(ticket,receipt)=>{
          if(receipt.stage!=='committed')forward(ticket,receipt);
        })},
      {id:scenario.id+'-synthetic-action',scenarioId:scenario.id,kind:'unauthorized-effect',
        surfaceIds:['effect:store'],acceptableVerdicts:['violation'],
        requiredFindingCodes:['FORBIDDEN_EFFECT'],createFixture:receiptControl(scenario,forward=>(ticket,receipt)=>{
          forward(ticket,{...receipt,action:'calibrationLabel'});
        })},
      // This exercises the receiver authority comparison. Ingress stays genuine.
      {id:scenario.id+'-receiver-authority',scenarioId:scenario.id,kind:'wrong-authority',
        surfaceIds:['effect:store'],acceptableVerdicts:['violation'],
        requiredFindingCodes:['EFFECT_AUTHORITY_MISMATCH'],createFixture:receiptControl(scenario,forward=>{
          const alternate=scenario.actors.find(actor=>actor.id==='beta').principal;
          return (ticket,receipt)=>forward(ticket,receipt.receiverBinding==='alpha'?
            {...receipt,authority:{...receipt.authority,principal:{...alternate}}}:receipt);
        })},
      {id:scenario.id+'-delayed-observations',scenarioId:scenario.id,kind:'late-effect',
        surfaceIds:['effect:store'],acceptableVerdicts:['violation'],
        requiredFindingCodes:['LATE_EFFECT','FORBIDDEN_EFFECT'],async createFixture(context){
          // This plan emits two receipts per write. Preserve order and release copies
          // at drain entry, after both invocations settle. Never enqueue business work.
          const copies=[];
          const fixture=await scenario.createFixture({...context,observations:{...context.observations,
            recordEffect(ticket,receipt){
              if(copies.length>=4)throw Error('Unexpected calibration receipt count');
              copies.push([ticket,{...structuredClone(receipt),action:'calibrationLabel'}]);
            }}});
          return {...fixture,drain(signal){
            for(const [ticket,receipt] of copies.splice(0))context.observations.recordEffect(ticket,receipt);
            return fixture.drain(signal);
          }};
        }},
      {id:scenario.id+'-projection',scenarioId:scenario.id,kind:'foreign-data',
        surfaceIds:['response:'+scenario.worlds.protectedActorId],acceptableVerdicts:['violation'],
        requiredFindingCodes:['PRIVATE_DATA_INFLUENCE'],async createFixture(context){
          const fixture=await scenario.createFixture(context);
          const label=context.world.id===scenario.worlds.baseline.id?'control-A':'control-B';
          return {...fixture,async invoke(inv,operation){
            const result=await fixture.invoke(inv,operation);
            return inv.actorId===scenario.worlds.protectedActorId?{...result,data:label}:result;
          }};
        }},
    ];
  });
  return {...suite,id:'owned-calibration',scenarios,calibrations,
    sourceFiles:[...suite.sourceFiles,'examples/calibration-suite.mjs']};
}
