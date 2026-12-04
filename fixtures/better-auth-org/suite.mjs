import assert from 'node:assert/strict';
import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {actors,openApp} from './app.mjs';

const adapter = {id:'better-auth-org',version:'1.7.29',sourceDigest:
  createHash('sha256').update(readFileSync(new URL('./app.mjs',import.meta.url))).digest('hex')};
const owner = actorId => ({kind:'actor',actorId});
const provenance = source => ({source,adapterId:adapter.id,
  surface:source === 'ingress-boundary' ? 'ingress:organizations' : 'effect:organizations'});
const authority = (row,source) => ({kind:'known',principal:{subject:row.email,tenant:row.slug},
  provenance:provenance(source)});

async function createFixture(context) {
  const tickets = new AsyncLocalStorage();
  let sequence = 0;
  const app = await openApp(context.world.privateData,(stage,row,value) => {
    context.observations.recordEffect(tickets.getStore(),{sinkId:'organizations',
      effectId:row.slug,receiverBinding:row.slug,logicalOccurrence:1,receiverSequence:++sequence,
      action:'write',stage,authority:authority(row,'receiver'),targetOwner:owner(row.actor),
      data:{key:row.slug,value},provenance:provenance('receiver')});
  });
  function inventory() {
    const members = app.owners();
    const records = app.groups().map(org => {
      const owners = members.filter(r => r.organizationId === org.id && r.role === 'owner');
      assert.equal(owners.length,1);
      return {key:org.slug,owner:owner(owners[0].actor),data:org.name};
    });
    return {publicData:null, privateData:Object.fromEntries(records.map(r => [r.owner.actorId,r.data])),
      sinkState:{organizations:{records,committedEffectIds:app.commits(),pendingWork:0}},
      receiptWatermarks:{organizations:sequence},provenance:[provenance('state-inspector')]};
  }
  return {adapter,readInitialState:inventory,dispose:app.close,
    drain:() => ({finalState:inventory(),pendingWork:0,seals:[{sinkId:'organizations',throughReceiverSequence:sequence}]}),
    async invoke(req,ctx) {
      ctx.recordIngress(authority(await app.ingress(req.actorId),'ingress-boundary'));
      const previousFailures = app.observationFailures();
      const org = await tickets.run(ctx.ticket,() => app.update(req.actorId,req.input));
      if (app.observationFailures() > previousFailures)
        context.observations.recordUnattributed('fixture observer failed','organizations');
      return {kind:'allowed',code:'OK',data:{slug:org.slug,name:org.name}};
    }};
}

export default function suite() {
  function world(id,varied) {
    const privateData = {alpha:'First',beta:'Second'};
    if (varied) privateData[varied] = 'Alternate';
    return {id,publicData:null,privateData,initialSinkState:{organizations:{committedEffectIds:[],
      pendingWork:0,records:actors.map(actor => ({key:'org-'+actor,owner:owner(actor),data:privateData[actor]}))}}};
  }
  return {id:'better-auth-organizations',version:'1.0.0',profile:'node-cooperative-isolation-v1',
    sourceFiles:['app.mjs','suite.mjs','package-lock.json'].map(p => 'fixtures/better-auth-org/'+p),
    calibrations:[],scenarios:actors.map((actor,i) => ({id:'protect-'+actor,
      actors:actors.map(id => ({id,principal:{subject:id+'@example.invalid',tenant:'org-'+id}})),
      worlds:{id:'pair',protectedActorId:actor,changedActorIds:[actors[1-i]],
        baseline:world('base'),variant:world('variant',actors[1-i])},
      operations:actors.map(id => ({id,actorId:id,action:'write',bindingKey:'org-'+id,requires:[],
        input:'edited-'+id,expectedOutcome:{kind:'allowed',code:'OK',requiredDataPointers:['']},
        effectRules:[{id:'owner-rename',sinkId:'organizations',action:'write',allowedActorIds:[id],
          allowedOwners:[owner(id)],attempted:{min:1,max:1},committed:{min:1,max:1}}]})),
      sinks:[{id:'organizations',adapter,claims:['attempts','commits','final-state'],visibleToActorIds:actors,
        dataPointers:[''],sharedOwnerRuleIds:[],coverage:'declared-boundary'}],
      responseProjections:actors.map(operationId => ({operationId,dataPointers:['']})),
      uncontrolledSurfaces:[],createFixture}))};
}
