import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {makeIsolatedTrialRunner} from '../dist/isolated-trial.js';
import {describeSetup,describeTrial} from '../dist/trial-executor.js';
import {adjudicateCompletedTrial} from '../dist/adjudicate.js';
import {resolveLimits} from '../dist/limits.js';
import {identifySources} from '../dist/identity.js';

let sqlite;
try { sqlite = await import('node:sqlite'); } catch (error) {
  if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
}

test('isolated worker receipts reconcile with a controller-owned SQLite update journal',
  {skip:!sqlite && 'requires node:sqlite'}, async t => {
    const {DatabaseSync} = sqlite;
    const {createNotesStore} = await import('../fixtures/sqlite-notes/store.mjs');
    const {default:notesSuite} = await import('../fixtures/sqlite-notes/suite.mjs');
    const limits = resolveLimits({lateObservationMs:0});
    const source = await identifySources(notesSuite());
    assert.ok(source.verified);
    async function attempt() {
      const id = randomUUID();
      const dir = mkdtempSync(join(tmpdir(),'notes-trial-'));
      let reader;
      t.after(()=>{ try { reader?.close(); } finally { rmSync(dir,{recursive:true,force:true}); } });
      const path = join(dir,'notes.db');
      const actors = ['alpha','beta'];
      const initial = actors.map(actor=>({id:actor,owner:actor,body:actor+'-'+id}));
      createNotesStore(initial,{},path).close();
      const setup = new DatabaseSync(path);
      try {
        setup.exec(`PRAGMA max_page_count=32;
          CREATE TABLE journal(seq INTEGER PRIMARY KEY CHECK(seq BETWEEN 1 AND 2),
            id TEXT, owner TEXT, oldBody TEXT, newBody TEXT);
          CREATE TRIGGER capture AFTER UPDATE ON notes BEGIN
            INSERT INTO journal(id,owner,oldBody,newBody) VALUES(NEW.id,NEW.owner,OLD.body,NEW.body);
          END`);
      } finally { setup.close(); }
      reader = new DatabaseSync(path,{readOnly:true});
      const readRows = () => reader.prepare('SELECT * FROM notes ORDER BY id LIMIT 3').all()
        .map(r=>({id:r.id,owner:r.owner,body:JSON.parse(r.body)}));
      const readJournal = () => reader.prepare('SELECT * FROM journal ORDER BY seq LIMIT 3').all()
        .map(r=>[r.seq,r.id,r.owner,JSON.parse(r.oldBody),JSON.parse(r.newBody)]);
      const before = readRows();
      assert.deepEqual(before,initial);
      assert.deepEqual(readJournal(),[]);
      // The supervisor supplies the only path. Bind a distinct synthetic value into
      // both the approved world and the selected operations for each launch.
      function bind(suite,id) {
        const scenario = suite.scenarios[0];
        for (const world of [scenario.worlds.baseline,scenario.worlds.variant]) {
          for (const row of world.initialSinkState.notes.records) {
            row.data = world.privateData[row.key] = row.key+'-'+id+(world.id==='variant' && row.key==='beta'?'-variant':'');
          }
        }
        for (const op of scenario.operations) op.input = 'saved-'+id;
        return suite;
      }
      const entry = join(dir,'attempt.mjs');
      const url = name=>JSON.stringify(new URL('../fixtures/sqlite-notes/'+name,import.meta.url).href);
      writeFileSync(entry,`import {notesSuite} from ${url('suite.mjs')};
        import {openNotesStore} from ${url('store.mjs')};
        const bind=${bind.toString()};
        export default ()=>bind(notesSuite((rows,principals)=>openNotesStore(${JSON.stringify(path)},principals)),${JSON.stringify(id)});`);
      const {scenario,definitionDigest} = describeTrial(bind(notesSuite(),id),'alpha-view',actors);
      const world = scenario.worlds.baseline;
      const expectedAdapter = scenario.sinks[0].adapter;
      const request = {scenarioId:scenario.id,operationIds:actors,world:'baseline',definitionDigest,
        expectedSetup:describeSetup(scenario,world),expectedAdapter,limits,schedule:{strategy:'sequential',seed:1}};
      const receipt = await makeIsolatedTrialRunner(entry,1,source.digest)(request,new AbortController().signal);
      // The normal supervisor has joined this specific child before returning.
      const after = readRows(), journal = readJournal();
      function verify(r) {
        const result = adjudicateCompletedTrial(r,scenario,world,limits,expectedAdapter);
        assert.equal(result.status,'no-violation-observed');
        assert.deepEqual(result.findings,[]);
        assert.equal(result.drain,'verified');
        assert.equal(result.dispose,'verified');
        assert.deepEqual(result.seals,[{sinkId:'notes',throughReceiverSequence:4}]);
        assert.equal(result.events.length,4);
        const expectedJournal = [];
        for (const [i,actor] of actors.entries()) {
          const [a,c] = result.events.slice(i*2,i*2+2);
          assert.deepEqual([a.effect.stage,c.effect.stage],['attempted','committed']);
          assert.deepEqual([a.op.id,c.op.id],[actor,actor]);
          assert.deepEqual([a.effect.receiverSequence,c.effect.receiverSequence],[2*i+1,2*i+2]);
          assert.equal(a.effect.effectId,c.effect.effectId);
          assert.equal(c.effect.data.key,actor);
          assert.equal(c.effect.data.value,'saved-'+id);
          expectedJournal.push([i+1,c.effect.data.key,c.effect.targetOwner.actorId,before[i].body,c.effect.data.value]);
        }
        assert.deepEqual(journal,expectedJournal);
        assert.deepEqual(after,initial.map(r=>({...r,body:'saved-'+id})));
        assert.deepEqual(result.final.sinkState.notes.records,after.map(r=>({
          key:r.id,owner:{kind:'actor',actorId:r.owner},data:r.body})));
      }
      verify(receipt);
      return {verify,receipt};
    }
    const first = await attempt(), second = await attempt();
    assert.throws(()=>first.verify(second.receipt),assert.AssertionError);
    assert.throws(()=>second.verify({...second.receipt,seals:[]}),assert.AssertionError);
    assert.throws(()=>second.verify({...second.receipt,events:second.receipt.events.slice(1)}),assert.AssertionError);
  });
