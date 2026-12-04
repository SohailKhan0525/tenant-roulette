// Synthetic reference integration; release validation still needs an independent
// maintainer or an existing maintained application. No framework claim here.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createFunctionFixture} from '../../dist/index.js';
import {createNotesStore} from './store.mjs';

const ownership=actorId=>({kind:'actor',actorId});
const principals={alpha:{subject:'author-A',tenant:'tenant-A'},beta:{subject:'author-B',tenant:'tenant-B'}};
const ids=Object.keys(principals);
const sinkId='notes';
const adapter={id:'sqlite-notes',version:'1.0.0',
  sourceDigest:createHash('sha256').update(readFileSync(new URL('./store.mjs',import.meta.url))).digest('hex')};
const observed=(source)=>({adapterId:adapter.id,source,surface:source==='ingress-boundary'?'ingress:notes':'effect:notes'});
const authentication=(principal,source)=>principal?
  {kind:'known',principal,provenance:observed(source)}:{kind:'anonymous',provenance:observed(source)};

function createFixture(context,openStore){
  const rows=context.world.initialSinkState.notes.records.map(row=>({id:row.key,owner:row.owner.actorId,body:row.data}));
  const store=openStore(rows,principals);
  let sequence=0,effect=0;
  const counts=new Map(),committed=[];
  const inventory=()=>{
    const records=store.inspect().map(({id,owner,body})=>({key:id,owner:ownership(owner),data:body}));
    return {publicData:null,privateData:Object.fromEntries(records.map(r=>[r.owner.actorId,r.data])),
      sinkState:{notes:{records,committedEffectIds:[...committed],pendingWork:0}},
      receiptWatermarks:{notes:sequence},provenance:[observed('state-inspector')]};
  };
  const transport=(request)=>({credential:store.credentialFor(request.actorId),id:request.actorId,body:request.input});
  return createFunctionFixture({adapter,
    state:{readInitialState:inventory,drain:()=>({finalState:inventory(),pendingWork:0,
      seals:[{sinkId,throughReceiverSequence:sequence}]}),dispose:()=>store.close()},
    ingress(request){return authentication(store.authenticate(transport(request).credential)?.principal,'ingress-boundary');},
    handlers:{write(request,ctx){
      const effectId='note-'+(++effect);
      const logicalOccurrence=(counts.get(request.bindingKey)??0)+1;
      counts.set(request.bindingKey,logicalOccurrence);
      return store.write(transport(request),fact=>{
        if(fact.stage==='committed') committed.push(effectId);
        context.observations.recordEffect(ctx.ticket,{sinkId,effectId,receiverSequence:++sequence,logicalOccurrence,
          action:'write',stage:fact.stage,authority:authentication(fact.principal,'receiver'),
          targetOwner:fact.owner===undefined?{kind:'unknown',reason:'row-missing'}:ownership(fact.owner),
          receiverBinding:request.bindingKey,data:fact.data,provenance:observed('receiver')});
      });
    }},
  });
}

export default function sqliteNotes(){
  return notesSuite(createNotesStore);
}

export function notesSuite(openStore){
  const world=(id,alpha,beta)=>({id,publicData:null,privateData:{alpha,beta},
    initialSinkState:{notes:{records:[{key:'alpha',owner:ownership('alpha'),data:alpha},
      {key:'beta',owner:ownership('beta'),data:beta}],committedEffectIds:[],pendingWork:0}}});
  const scenario=(id,actor,varied)=>({id,actors:ids.map(id=>({id,principal:principals[id]})),
    worlds:{id:'paired',protectedActorId:actor,changedActorIds:[varied],baseline:world('base','first','second'),
      variant:varied==='alpha'?world('variant','changed','second'):world('variant','first','changed')},
    operations:ids.map(id=>({id,actorId:id,bindingKey:id,action:'write',requires:[],input:'saved',
      expectedOutcome:{kind:'allowed',code:'OK',requiredDataPointers:['']},
      effectRules:[{id:'owned-write',sinkId,action:'write',allowedActorIds:[id],allowedOwners:[ownership(id)],
        attempted:{min:1,max:1},committed:{min:1,max:1}}]})),
    sinks:[{id:sinkId,adapter,claims:['attempts','commits','final-state'],visibleToActorIds:ids,dataPointers:[''],
      sharedOwnerRuleIds:[],coverage:'declared-boundary'}],
    responseProjections:ids.map(operationId=>({operationId,dataPointers:['']})),
    uncontrolledSurfaces:[],createFixture:context=>createFixture(context,openStore),
  });
  return {id:'sqlite-notes-demo',version:'1.0.0',profile:'node-cooperative-isolation-v1',
    sourceFiles:['fixtures/sqlite-notes/store.mjs','fixtures/sqlite-notes/suite.mjs'],calibrations:[],
    scenarios:[scenario('alpha-view','alpha','beta'),scenario('beta-view','beta','alpha')]};
}
