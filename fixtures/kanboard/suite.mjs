import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {actors,openApp} from './app.mjs';

const adapter = {id:'kanboard',version:'1.2.58',sourceDigest:
  createHash('sha256').update(readFileSync(new URL('./app.mjs',import.meta.url))).digest('hex')};
const owner=actorId=>({kind:'actor',actorId});
const key=actorId=>'project-'+actorId;
const principal=(subject,tenant)=>({subject,tenant});
const provenance=source=>({adapterId:adapter.id,source,
  surface:source==='ingress-boundary'?'ingress:projects':'effect:projects'});
const observed=(row,source)=>({kind:'known',principal:principal(row.username,row.project),provenance:provenance(source)});

async function createFixture(context){
  const app=await openApp(context.world.privateData,true);
  function inventory(){
    const rows=app.rows(),audit=app.audits();
    const records=rows.map(row=>({key:row.project,owner:owner(row.username),data:row.title}));
    return {publicData:null,privateData:Object.fromEntries(rows.map(row=>[row.username,row.title])),
      sinkState:{projects:{records,pendingWork:0,committedEffectIds:audit.filter(x=>x.stage==='committed')
        .map(x=>rows.find(row=>row.id===x.task_id)?.project).filter(Boolean)}},
      receiptWatermarks:{projects:audit.length},provenance:[provenance('state-inspector')]};
  }
  return {adapter,readInitialState:inventory,dispose:app.dispose,
    drain(){const finalState=inventory();return {finalState,pendingWork:0,
      seals:[{sinkId:'projects',throughReceiverSequence:finalState.receiptWatermarks.projects}]};},
    async invoke(req,ctx){
      const ingress=await app.actualIngress(req.actorId);
      ctx.recordIngress(observed(ingress,'ingress-boundary'));
      const prior=app.audits().length;
      const result=await app.update(req.actorId,req.input);
      assert.equal(result,true);
      // One sequential authorized call. Attribution comes from the authenticated
      // API user plus persisted ownership and the rows in the committed journal.
      try{
        const rows=app.rows();
        for(const receipt of app.audits().slice(prior)){
          const target=rows.find(row=>row.id===receipt.task_id&&row.project_id===receipt.project_id);
          if(!target||receipt.project_id!==ingress.project_id) {
            context.observations.recordUnattributed('fixture readback could not correlate write','projects');
            continue;
          }
          context.observations.recordEffect(ctx.ticket,{sinkId:'projects',effectId:target.project,
            receiverBinding:target.project,logicalOccurrence:1,receiverSequence:receipt.seq,action:'write',
            stage:receipt.stage,authority:observed(ingress,'receiver'),targetOwner:owner(target.username),
            data:{key:target.project,value:receipt.title},provenance:provenance('receiver')});
        }
      }catch{context.observations.recordUnattributed('fixture readback could not record effects','projects');}
      return {kind:'allowed',code:'OK',data:true};
    }};
}

export default function suite(){
  function world(id,varied){
    const privateData={alpha:'first task',beta:'second task'};
    if(varied)privateData[varied]='alternate title';
    return {id,publicData:null,privateData,initialSinkState:{projects:{records:actors.map(a=>
      ({key:key(a),owner:owner(a),data:privateData[a]})),committedEffectIds:[],pendingWork:0}}};
  }
  return {id:'kanboard-projects',version:'1.2.58',profile:'node-cooperative-isolation-v1',
    sourceFiles:['fixtures/kanboard/app.mjs','fixtures/kanboard/suite.mjs'],calibrations:[],
    scenarios:actors.map((a,i)=>({id:'protect-'+a,actors:actors.map(id=>({id,principal:principal(id,key(id))})),
      worlds:{id:'pair',protectedActorId:a,changedActorIds:[actors[1-i]],
        baseline:world('baseline'),variant:world('variant',actors[1-i])},
      operations:actors.map((id,j)=>({id,actorId:id,action:'write',input:'updated-'+id,bindingKey:key(id),
        requires:j?['alpha']:[],expectedOutcome:{kind:'allowed',code:'OK',requiredDataPointers:['']},
        effectRules:[{id:'own-title',sinkId:'projects',action:'write',allowedActorIds:[id],
          allowedOwners:[owner(id)],attempted:{min:1,max:1},committed:{min:1,max:1}}]})),
      sinks:[{id:'projects',adapter,claims:['attempts','commits','final-state'],visibleToActorIds:actors,
        dataPointers:[''],coverage:'declared-boundary',sharedOwnerRuleIds:[]}],
      responseProjections:actors.map(operationId=>({operationId,dataPointers:['']})),
      uncontrolledSurfaces:[],createFixture}))};
}
