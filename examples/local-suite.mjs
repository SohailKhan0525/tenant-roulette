import {createFunctionFixture, runIsolationSuite} from '@unhinged-labs/tenant-roulette';
import {createControlledMemoryFixtureState} from '@unhinged-labs/tenant-roulette/fixtures';
const ownership = (actorId) => ({kind:'actor',actorId});
const adapter={id:'memory',version:'1.0.0',sourceDigest:'a'.repeat(64)};
const principals={alpha:{subject:'a',tenant:'one'},beta:{subject:'b',tenant:'two'}};
const keys={alpha:'a',beta:'b'};
export default function fixtureSuite() {
  const world=(id,a,b)=>({id,publicData:null,privateData:{alpha:a,beta:b},initialSinkState:{store:{
    records:[{key:'a',owner:ownership('alpha'),data:a},{key:'b',owner:ownership('beta'),data:b}],
    committedEffectIds:[],pendingWork:0}}});
  const operation=actorId=>({id:actorId,actorId,bindingKey:actorId,action:'write',requires:[],input:'fixed',
    expectedOutcome:{kind:'allowed',code:'OK',requiredDataPointers:['']},effectRules:[{
      id:'write',sinkId:'store',action:'write',allowedActorIds:[actorId],allowedOwners:[ownership(actorId)],
      attempted:{min:1,max:1},committed:{min:1,max:1}}]});
  const scenario=(id,protect,change)=>{
    return {id,actors:Object.entries(principals).map(([id,principal])=>({id,principal})),
      worlds:{id:'pair',protectedActorId:protect,changedActorIds:[change],baseline:world('base','aa','bb'),
        variant:change==='alpha'?world('variation','other-a','bb'):world('variation','aa','other-b')},
      operations:[operation('alpha'),operation('beta')],
      sinks:[{id:'store',adapter,claims:['attempts','commits','final-state'],visibleToActorIds:['alpha','beta'],
        dataPointers:[''],sharedOwnerRuleIds:[],coverage:'declared-boundary'}],
      responseProjections:[{operationId:'alpha',dataPointers:['']},{operationId:'beta',dataPointers:['']}],
      uncontrolledSurfaces:[],
      createFixture(context){
        const mem=createControlledMemoryFixtureState({context,sinkId:'store',adapter,actorRecordKeys:keys,principals});
        return createFunctionFixture({adapter,state:mem.state,ingress(inv){
          return {kind:'known',principal:principals[inv.actorId],
            provenance:{adapterId:'memory',source:'ingress-boundary',surface:'ingress:memory'}};
        },handlers:{write(inv,ctx) {
          return mem.access({action:'write',recordKey:keys[inv.actorId],principal:principals[inv.actorId],
            receiverBinding:inv.bindingKey,ticket:ctx.ticket,data:inv.input});
        }}});
      }};
  };
  return {id:'defensive-demo',version:'1.0.0',profile:'node-cooperative-isolation-v1',
    scenarios:[scenario('first','alpha','beta'),scenario('second','beta','alpha')],
    calibrations:[],sourceFiles:['examples/local-suite.mjs']};
}
