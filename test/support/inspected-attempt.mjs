// This private acceptance harness runs only the two owned writes in memory-suite's plan.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createFunctionFixture} from '../../dist/index.js';
import {runTrial} from '../../dist/trial.js';
import {resolveLimits} from '../../dist/limits.js';
import {fixtureSuite} from '../../fixtures/memory-suite.mjs';
import {createNotesStore} from '../../fixtures/sqlite-notes/store.mjs';
import {unexplainedReferenceRowChange} from './readback-delta.mjs';

async function attempt(challenge) {
  const scenario = fixtureSuite().scenarios[0];
  const world = scenario.worlds.baseline;
  const adapter = {id:'inspected-notes', version:'1.0.0', sourceDigest:createHash('sha256')
    .update(readFileSync(new URL('../../fixtures/sqlite-notes/store.mjs',import.meta.url))).digest('hex')};
  scenario.sinks[0].adapter = adapter;
  const provenance = (source, surface) => ({adapterId:adapter.id, source, surface});
  const receiver = provenance('receiver', 'effect:store');
  const principals = Object.fromEntries(scenario.actors.map(a => [a.id, a.principal]));
  world.initialSinkState.store.records.push({key:'sentinel', owner:{kind:'actor', actorId:'alpha'}, data:'before'});
  const rows = world.initialSinkState.store.records.map(r => ({id:r.key, owner:r.owner.actorId, body:r.data}));
  const dir = mkdtempSync(join(tmpdir(), 'inspected-attempt-'));
  const path = join(dir, 'store.db');
  const id = randomUUID();
  let store, writer, inspector;
  try {
    store = createNotesStore(rows, principals, path);
    writer = new DatabaseSync(path);
    writer.exec(`PRAGMA max_page_count=32;
      CREATE TABLE attempt(id TEXT PRIMARY KEY);
      CREATE TABLE journal(seq INTEGER PRIMARY KEY CHECK(seq BETWEEN 1 AND 4),
        effect TEXT NOT NULL, stage TEXT NOT NULL);`);
    writer.prepare('INSERT INTO attempt VALUES (?)').run(id);
    inspector = new DatabaseSync(path, {readOnly:true});
    function snapshot(db) {
      assert.deepEqual(db.prepare('SELECT id FROM attempt LIMIT 2').all().map(row => row.id), [id]);
      const records = db.prepare('SELECT * FROM notes ORDER BY id LIMIT 4').all().map(row => ({
        key:row.id, owner:{kind:'actor', actorId:row.owner}, data:JSON.parse(row.body)
      }));
      assert.deepEqual(records.map(r => r.key), ['a','b','sentinel']);
      const journal = db.prepare('SELECT * FROM journal ORDER BY seq LIMIT 5').all();
      assert.ok(journal.length <= 4);
      const committedEffectIds = journal.filter(r => r.stage === 'committed').map(r => r.effect);
      return {publicData:null, privateData:{alpha:records[0].data,beta:records[1].data},
        sinkState:{store:{records,committedEffectIds,pendingWork:0}}, receiptWatermarks:{store:journal.length},
        provenance:[provenance('state-inspector','effect:store')]};
    }
    const before = snapshot(inspector);
    scenario.createFixture = context => {
      let sequence = 0;
      return createFunctionFixture({adapter, state:{readInitialState:() => snapshot(writer),
        drain:() => ({finalState:snapshot(writer),pendingWork:0,seals:[{sinkId:'store',throughReceiverSequence:sequence}]}),
        dispose:() => store.close()},
        ingress(inv) {
          const account = store.authenticate(store.credentialFor(inv.actorId));
          return {kind:'known',principal:account.principal,provenance:provenance('ingress-boundary','ingress:inspected-notes')};
        },
        handlers:{write(inv, ctx) {
          const key = {alpha:'a',beta:'b'}[inv.actorId];
          const effectId = 'write-' + inv.operationId;
          return store.write({credential:store.credentialFor(inv.actorId),id:key,body:inv.input}, fact => {
            writer.prepare('INSERT INTO journal VALUES (?, ?, ?)').run(++sequence,effectId,fact.stage);
            context.observations.recordEffect(ctx.ticket,{sinkId:'store',effectId,receiverSequence:sequence,
              logicalOccurrence:1,action:'write',stage:fact.stage,
              authority:{kind:'known',principal:fact.principal,provenance:receiver},
              targetOwner:{kind:'actor',actorId:fact.owner},receiverBinding:inv.bindingKey,
              data:fact.stage === 'attempted' ? {key:fact.data.id} : fact.data,provenance:receiver});
          });
        }}});
    };
    const limits = resolveLimits({lateObservationMs:0});
    // This is the healthy acceptance path, not a cancellation test. Use the
    // trial's own bounded lifecycle and the parent process watchdog rather
    // than racing an unrelated three-second abort on busy CI runners.
    const receipt = await runTrial(scenario,world,limits,new AbortController().signal,{strategy:'sequential'});
    assert.equal(receipt.status,'no-violation-observed',JSON.stringify(receipt.findings));
    assert.deepEqual(inspector.prepare('SELECT seq,effect,stage FROM journal ORDER BY seq').all().map(Object.values),
      receipt.events.map(({effect:e}) => [e.receiverSequence,e.effectId,e.stage]));
    // A known controller action after drain challenges the comparison only.
    if (challenge) assert.equal(writer.prepare("UPDATE notes SET body=? WHERE id='sentinel' AND owner='alpha'")
      .run(JSON.stringify('controller marker')).changes,1);
    const after = snapshot(inspector);
    if (challenge) {
      for (const damaged of [{seals:[]},{events:receipt.events.slice(1)},
        {decisions:receipt.decisions.slice(1)},{dispose:'unknown'}]) {
        assert.equal(unexplainedReferenceRowChange(scenario,world,limits,adapter,
          {...receipt,...damaged},'store','sentinel',before,after),false);
      }
    }
    const token = Object.freeze({id});
    let consumed = false;
    return {token, compare(candidate) {
      if (consumed || candidate !== token) return undefined;
      consumed = true;
      return unexplainedReferenceRowChange(scenario,world,limits,adapter,receipt,'store','sentinel',before,after);
    }};
  } finally {
    inspector?.close();
    writer?.close();
    store?.close();
    rmSync(dir,{recursive:true,force:true});
  }
}
const intact = await attempt(false);
const marked = await attempt(true);
assert.equal(marked.compare(intact.token),undefined);
assert.equal(marked.compare({...marked.token}),undefined);
assert.equal(intact.compare(intact.token),false);
assert.equal(marked.compare(marked.token),true);
assert.equal(marked.compare(marked.token),undefined);
