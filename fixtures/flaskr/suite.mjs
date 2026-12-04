import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';

const local = name => fileURLToPath(new URL(name, import.meta.url));
const bridge = local('app.py');
const python = local('../../node_modules/flaskr-venv/bin/python');
const ids = ['alpha', 'beta'];
const owner = actorId => ({kind:'actor', actorId});
const principal = subject => ({subject, tenant:subject});
const adapter = {id:'flaskr', version:'3.1.3', sourceDigest:
  createHash('sha256').update(readFileSync(bridge)).digest('hex')};
const provenance = source => ({adapterId:adapter.id, source,
  surface:source === 'ingress-boundary' ? 'ingress:posts' : 'effect:posts'});
const authority = (name, source) => ({kind:'known', principal:principal(name), provenance:provenance(source)});
const key = id => 'post-' + id;

export function openBlog(posts, observe) {
  const dir = mkdtempSync(join(tmpdir(), 'flaskr-owned-'));
  const path = join(dir, 'blog.sqlite');
  let db;
  const close = () => { try { db?.close(); } finally { rmSync(dir, {recursive:true, force:true}); } };
  function run(command, payload) {
    return JSON.parse(execFileSync(python, ['-I', bridge, path, command], {
      input:JSON.stringify({...payload, observe}), encoding:'utf8', timeout:5000,
      stdio:['pipe','pipe','pipe'],
    }));
  }
  try {
    run('init', {posts});
    db = new DatabaseSync(path, {readOnly:true});
    const rows = () => db.prepare('SELECT p.id,u.username,p.title,p.body FROM post p JOIN user u ON u.id=p.author_id ORDER BY p.id').all();
    const audit = () => db.prepare('SELECT rowid AS seq,* FROM audit ORDER BY rowid').all();
    return {rows, audit, close, update:(actor, id, body) => run('update', {posts:{[actor]:body}, postId:id})};
  } catch (error) { close(); throw error; }
}

function createFixture(context) {
  const blog = openBlog(context.world.privateData, true);
  function inventory() {
    const rows = blog.rows(), audit = blog.audit();
    return {publicData:null, privateData:Object.fromEntries(rows.map(r => [r.username,r.body])),
      sinkState:{posts:{records:rows.map(r => ({key:key(r.id),owner:owner(r.username),data:r.body})),
        committedEffectIds:audit.filter(r => r.stage === 'committed').map(r => key(r.post_id)),pendingWork:0}},
      receiptWatermarks:{posts:audit.length}, provenance:[provenance('state-inspector')]};
  }
  return {adapter, readInitialState:inventory, dispose:blog.close,
    drain() { const finalState = inventory(); return {finalState, pendingWork:0,
      seals:[{sinkId:'posts',throughReceiverSequence:finalState.receiptWatermarks.posts}]}; },
    invoke(request, ctx) {
      const start = blog.audit().length;
      const result = blog.update(request.actorId, request.input.id, request.input.body);
      for (const subject of result.ingress) ctx.recordIngress(authority(subject,'ingress-boundary'));
      for (const row of blog.audit().slice(start)) {
        const binding = key(row.post_id);
        context.observations.recordEffect(ctx.ticket, {sinkId:'posts',effectId:binding,
          receiverSequence:row.seq, logicalOccurrence:1, action:'write', stage:row.stage,
          authority:authority(row.subject,'receiver'), targetOwner:owner(row.owner), receiverBinding:binding,
          data:{key:binding,value:row.body}, provenance:provenance('receiver')});
      }
      return {kind:'allowed',code:'REDIRECT',data:result.location};
    }};
}

export default function suite() {
  function world(id, varied) {
    const privateData = {alpha:'first', beta:'second'};
    if (varied) privateData[varied] = 'changed';
    return {id, publicData:null, privateData, initialSinkState:{posts:{records:ids.map((actor,i) =>
      ({key:key(i+1), owner:owner(actor), data:privateData[actor]})),committedEffectIds:[],pendingWork:0}}};
  }
  return {id:'flaskr-authors',version:'1.0.0',profile:'node-cooperative-isolation-v1',
    sourceFiles:['fixtures/flaskr/app.py','fixtures/flaskr/suite.mjs'],calibrations:[],
    scenarios:ids.map((actor,index) => ({id:'protect-'+actor, actors:ids.map(id => ({id,principal:principal(id)})),
      worlds:{id:'pair',protectedActorId:actor,changedActorIds:[ids[1-index]],
        baseline:world('base'),variant:world('variant',ids[1-index])},
      operations:ids.map((actor,i) => ({id:actor,actorId:actor,action:'write',bindingKey:key(i+1),
        requires:[],input:{id:i+1,body:'edited-'+actor},
        expectedOutcome:{kind:'allowed',code:'REDIRECT',requiredDataPointers:['']},
        effectRules:[{id:'own-update',sinkId:'posts',action:'write',allowedActorIds:[actor],
          allowedOwners:[owner(actor)],attempted:{min:1,max:1},committed:{min:1,max:1}}]})),
      sinks:[{id:'posts',adapter,claims:['attempts','commits','final-state'],visibleToActorIds:ids,
        dataPointers:[''],sharedOwnerRuleIds:[],coverage:'declared-boundary'}],
      responseProjections:ids.map(operationId => ({operationId,dataPointers:['']})),
      uncontrolledSurfaces:[], createFixture}))};
}
