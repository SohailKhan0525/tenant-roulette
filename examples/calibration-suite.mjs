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
    ];
  });
  return {...suite,id:'owned-calibration',scenarios,calibrations,
    sourceFiles:[...suite.sourceFiles,'examples/calibration-suite.mjs']};
}
