import test from 'node:test';
import assert from 'node:assert/strict';
import reportSchema from '../schemas/report.schema.json' with {type:'json'};
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {confirmedDrainRead,makeIsolatedTrialRunner,verifyEntry} from '../dist/isolated-trial.js';
import {describeSetup,describeTrial} from '../dist/trial-executor.js';
import {resolveLimits} from '../dist/limits.js';
import {identifySources} from '../dist/identity.js';
import {digestJson} from '../dist/witness.js';
import {adjudicateCompletedTrial} from '../dist/adjudicate.js';
let sqlite=true;
try{await import('node:sqlite');}catch(e){if(e.code!=='ERR_UNKNOWN_BUILTIN_MODULE')throw e;sqlite=false;}

test('confirmed control-only notes cell discrepancy survives independent receipt reconciliation',{skip:!sqlite},async()=>{
  const {default:factory,inspectedNotes,caseId}=await import('./support/sqlite-marker.mjs');
  const suite=factory({}),entry=await verifyEntry(fileURLToPath(new URL('./support/sqlite-marker.mjs',import.meta.url)));
  const identity=await identifySources(suite);
  assert.ok(identity.verified);
  const ids=['alpha','beta'],limits=resolveLimits({lateObservationMs:0});
  let previous;
  for(const mode of ['marked','unchanged','premature','omitted','corrupt','replay','subject']){
    const control=mode!=='subject'?caseId:undefined;
    const {scenario,definitionDigest}=describeTrial(suite,'alpha-view',ids,control);
    const world=scenario.worlds.baseline,adapter=scenario.sinks[0].adapter;
    const request={scenarioId:scenario.id,operationIds:ids,world:'baseline',definitionDigest,
      expectedSetup:describeSetup(scenario,world),expectedAdapter:adapter,limits,
      ...(control?{calibrationId:control}:{}),schedule:{strategy:'sequential',seed:1}};
    const attempt=randomUUID(),reader=inspectedNotes(attempt,world.initialSinkState.notes.records,control);
    try{
      const read=reader.inspect??reader.read,initial=read();
      if(mode==='subject')assert.equal(reader.mark,undefined);
      let pair,entered,finished;
      const started=performance.now();
      const runner=makeIsolatedTrialRunner(entry.path,1,identity.digest,async binding=>{
        entered=performance.now();
        const before=read();
        if(['marked','omitted','corrupt'].includes(mode))reader.mark();
        pair=mode==='replay'?previous:{before,after:read()};
        if(mode==='premature')pair={before:initial,after:before};
        if(mode==='omitted')pair.after.changes.pop();
        if(mode==='corrupt')pair.after.records[1].data='corrupted copy';
        const digest=digestJson(pair);
        finished=performance.now();
        return {attempt:binding.attempt,digest};
      },{id:attempt,entryDigest:entry.entryDigest});
      const trial=await runner(request,new AbortController().signal);
      const diagnostic=JSON.stringify({mode,status:trial.status,codes:trial.findings.map(f=>f.code),
        initial:trial.initial,drain:trial.drain,dispose:trial.dispose,started:trial.started,settled:trial.settled,
        readerEnteredMs:entered===undefined?null:Math.round(entered-started),
        readerDurationMs:finished===undefined?null:Math.round(finished-entered),totalMs:Math.round(performance.now()-started)});
      assert.equal(trial.status,'no-violation-observed',diagnostic);
      const attestation=confirmedDrainRead(trial);
      assert.ok(attestation,diagnostic);
      function verify(raw,observations) {
        assert.equal(confirmedDrainRead(raw),attestation);
        assert.equal(attestation.role,'calibration');
        assert.equal(attestation.attempt,attempt);
        assert.equal(attestation.definitionDigest,definitionDigest);
        assert.equal(attestation.digest,digestJson(observations));
        const checked=adjudicateCompletedTrial(raw,scenario,world,limits,adapter);
        assert.deepEqual(checked.findings,[]);
        assert.equal(checked.dispose,'verified');
        assert.equal(checked.drain,'verified');
        assert.deepEqual(checked.seals,[{sinkId:'notes',throughReceiverSequence:4}]);
        const initialRows=world.initialSinkState.notes.records;
        assert.deepEqual(initial,{attempt,records:initialRows,changes:[]});
        const commits=checked.events.filter(e=>e.effect.stage==='committed');
        assert.equal(commits.length,2);
        const changes=commits.map(({op,effect})=>{
          const row=initialRows.find(r=>r.key===effect.data.key);
          assert.equal(row.owner.actorId,op.actorId);
          return [row.key,row.owner.actorId,row.data,effect.data.value];
        });
        const records=checked.final.sinkState.notes.records;
        assert.deepEqual(observations.before,{attempt,records,changes});
        assert.deepEqual(observations.after,{attempt,records:records.map(r=>r.key==='alpha'?{...r,data:'controller-marker'}:r),
          changes:[...changes,['alpha','alpha','saved','controller-marker']]});
      }
      if(mode==='marked'){
        verify(trial,pair);
        previous=pair;
        for(const bad of [{before:initial,after:pair.after},{before:pair.before,after:pair.before},
          {before:pair.before,after:{...pair.after,changes:pair.before.changes}}])
          assert.throws(()=>verify(trial,bad),assert.AssertionError);
        assert.throws(()=>verify({...trial,seals:[]},pair),assert.AssertionError);
        assert.throws(()=>verify({...trial,events:[]},pair),assert.AssertionError);
        for(const damaged of [{...trial,seals:[]},{...trial,events:trial.events.slice(1)}]){
          assert.notEqual(adjudicateCompletedTrial(damaged,scenario,world,limits,adapter).status,'no-violation-observed');
        }
        assert.throws(()=>reader.mark());
      }else assert.throws(()=>verify(trial,pair),assert.AssertionError);
    }finally{reader.close();}
  }

  const cli=spawnSync(process.execPath,['dist/cli.js','check',entry.path,'--max-schedules','1','--json'],
    {encoding:'utf8',timeout:125_000,maxBuffer:2*1024*1024});
  assert.ifError(cli.error);
  assert.equal(cli.status,4,cli.stderr);
  const report=JSON.parse(cli.stdout),[calibration]=report.details.calibration;
  assert.equal(report.verdict,'inconclusive');
  assert.equal(report.summary.calibrationPassed,false);
  assert.equal(calibration.caseId,caseId);
  assert.equal(calibration.status,'passed');
  assert.ok(report.details.coverage.every(c=>c.effectCoverage.every(e=>e.status==='incomplete')));
  assert.equal(calibration.actualVerdict,'inconclusive');
  assert.ok(calibration.actualCodes.includes('OBSERVER_GAP'));
  assert.ok(report.details.trials.filter(t=>t.role!=='control').every(t=>t.verdict==='no-violation-observed'));
  assert.doesNotMatch(cli.stdout,/controller-marker|owned-notes-/);
});


function assertHealthySubjects(report,mode){
  const defs=reportSchema.$defs;
  const known=(values,value)=>values.includes(value)?value:'unknown';
  const trials=report.details.trials;
  for(const [index,trial] of trials.entries()){
    if(trial.role==='control' || trial.verdict==='no-violation-observed')continue;
    const linked=new Set(trial.findingIds);
    const codes=report.findings.filter(f=>linked.has(f.id)).map(f=>f.code);
    const lifecycle=value=>known(defs.verificationStatus.enum,value);
    assert.fail('Marker subject '+JSON.stringify({
      mode:known(['missing','stale','unchanged','corrupt'],mode),trial:index+1,
      role:known(defs.trial.properties.role.enum,trial.role),verdict:known(defs.verdict.enum,trial.verdict),
      initial:lifecycle(trial.initialStateStatus),drain:lifecycle(trial.drainStatus),dispose:lifecycle(trial.disposeStatus),
      codes:defs.findingCode.enum.filter(code=>codes.includes(code)),
      durationMs:Number.isSafeInteger(trial.durationMs) && trial.durationMs>=0?trial.durationMs:null
    }));
  }
}

test('marker subject failure describes only the first affected trial and its linked codes',()=>{
  const trial={role:'variant',verdict:'inconclusive',initialStateStatus:'verified',drainStatus:'failed',
    disposeStatus:'verified',durationMs:317,findingIds:['a','b','c']};
  const findings=[{id:'a',code:'DRAIN_INCOMPLETE'},{id:'b',code:'DRAIN_INCOMPLETE'},
    {id:'c',code:'unlisted diagnostic'},{id:'d',code:'FIXTURE_ERROR'}];
  const report={details:{trials:[{role:'control'},trial]},findings};
  assert.throws(()=>assertHealthySubjects(report,'missing'),error=>{
    assert.deepEqual(JSON.parse(error.message.slice('Marker subject '.length)),{
      mode:'missing',trial:2,role:'variant',verdict:'inconclusive',initial:'verified',drain:'failed',
      dispose:'verified',codes:['DRAIN_INCOMPLETE'],durationMs:317});
    return true;
  });
});

test('a declared marker with the same gap diagnosis fails without its confirmed transition',{skip:!sqlite},async t=>{
  const {mkdtempSync,rmSync,writeFileSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=mkdtempSync(join(tmpdir(),'notes-marker-grade-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const original=new URL('./support/sqlite-marker.mjs',import.meta.url).href;
  for(const mode of ['missing','stale','unchanged','corrupt']){
    const entry=join(dir,mode+'.mjs');
    writeFileSync(entry,`export {default,notesMarkerControl} from ${JSON.stringify(original)};
      import {inspectedNotes as allocate,caseId} from ${JSON.stringify(original)};
      export function inspectedNotes(id,rows,control){
        const r=allocate(id,rows,control);
        if(control!==caseId)return r;
        return {...r,mark(){if(${JSON.stringify(mode)}!=='unchanged')r.mark();},
          inspect(){
            if(${JSON.stringify(mode)}==='missing')throw Error('missing');
            const value=r.inspect();
            if(${JSON.stringify(mode)}==='stale')value.attempt='stale';
            if(${JSON.stringify(mode)}==='corrupt' && value.changes.length===3)value.changes.pop();
            return value;
          }};
      }`);
    const run=spawnSync(process.execPath,['dist/cli.js','check',entry,'--max-schedules','1','--json'],
      {encoding:'utf8',timeout:125_000,maxBuffer:2*1024*1024});
    assert.ifError(run.error);
    assert.equal(run.status,4,run.stderr);
    const r=JSON.parse(run.stdout),[control]=r.details.calibration;
    assert.equal(control.status,'failed',mode);
    assert.deepEqual(control.actualCodes,['OBSERVER_GAP'],mode);
    assert.equal(r.summary.calibrationPassed,false);
    assertHealthySubjects(r,mode);
  }
});

test('an expired marker transaction can overlap the disposal update',{skip:!sqlite},async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {mkdtempSync,rmSync,writeFileSync,watch,readFileSync,existsSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {setTimeout:delay}=await import('node:timers/promises');
  const source=new URL('./support/sqlite-marker.mjs',import.meta.url);
  const {default:factory,caseId,inspectedNotes}=await import(source.href);
  const dir=mkdtempSync(join(tmpdir(),'marker-disposal-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const entryPath=join(dir,'suite.mjs'),stage=join(dir,'stage');
  writeFileSync(entryPath,`import factory,{caseId} from ${JSON.stringify(source.href)};
    import {writeFileSync} from 'node:fs';
    export default function(ctx){
      const suite=factory(ctx),control=suite.calibrations.find(c=>c.id===caseId),make=control.createFixture;
      control.createFixture=async args=>{
        const f=await make(args);
        return {...f,async dispose(){
          writeFileSync(${JSON.stringify(stage)},'enter');
          try{await f.dispose();}catch(e){writeFileSync(${JSON.stringify(stage)},String(e.errcode));throw e;}
        }};
      };
      return suite;
    }`);
  const suite=factory({}),ids=['alpha','beta'],attempt=randomUUID();
  const {scenario,definitionDigest}=describeTrial(suite,'alpha-view',ids,caseId);
  const world=scenario.worlds.baseline,reader=inspectedNotes(attempt,world.initialSinkState.notes.records,caseId);
  const db=new DatabaseSync(join(tmpdir(),'owned-notes-'+attempt,'notes.db'));
  t.after(()=>{try{db.close();}finally{reader.close();}});
  const entry=await verifyEntry(entryPath),identity=await identifySources(suite);
  let transaction;
  const runner=makeIsolatedTrialRunner(entry.path,1,identity.digest,async binding=>{
    db.exec('BEGIN IMMEDIATE');
    transaction=(async()=>{
      try{
        const changed=db.prepare("UPDATE notes SET body=? WHERE id='alpha' AND owner='alpha' AND body=?")
          .run(JSON.stringify('controller-marker'),JSON.stringify('saved'));
        assert.equal(changed.changes,1);
        // Set the listener before yielding to the worker. Release shortly after disposal starts.
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>{watcher.close();reject(Error('Missing disposal entry'));},2000);
          const entered=()=>{clearTimeout(timer);watcher.close();resolve();};
          const watcher=watch(dir,()=>{if(existsSync(stage))entered();});
          if(existsSync(stage))entered();
        });
        await delay(25);
      }finally{db.exec('ROLLBACK');}
    })();
    await transaction;
    return {attempt:binding.attempt,digest:'0'.repeat(64)};
  },{id:attempt,entryDigest:entry.entryDigest});
  const trial=await runner({scenarioId:scenario.id,operationIds:ids,world:'baseline',definitionDigest,
    expectedSetup:describeSetup(scenario,world),expectedAdapter:scenario.sinks[0].adapter,
    limits:resolveLimits({lateObservationMs:0}),calibrationId:caseId,schedule:{strategy:'sequential',seed:1}},
    new AbortController().signal);
  assert.ok(transaction);
  await transaction;
  assert.equal(trial.dispose,'verified','disposal stage or SQLite code: '+readFileSync(stage,'utf8'));
  assert.equal(trial.initial,'verified');
  assert.equal(trial.drain,'verified');
  assert.equal(trial.settled,2);
  assert.equal(trial.status,'no-violation-observed');
  assert.equal(confirmedDrainRead(trial),undefined);
  assert.throws(()=>reader.read(),/Outside observation interval/);
});
