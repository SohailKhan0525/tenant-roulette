import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
let sqlite=true;
try{await import('node:sqlite');}catch(e){if(e.code!=='ERR_UNKNOWN_BUILTIN_MODULE')throw e;sqlite=false;}

test('only the independently calibrated notes scenario earns effect coverage',{skip:!sqlite},t=>{
  const dir=mkdtempSync(join(tmpdir(),'notes-effect-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const source=new URL('./support/sqlite-effect-controls.mjs',import.meta.url).href;
  for(const mode of ['complete','healthy','unauthorized-effect','late-effect','gap-only','stale','duplicate','late-as-early']){
    const entry=join(dir,mode+'.mjs');
    writeFileSync(entry,`import suite,{inspectedNotes as allocate,notesMarkerControl as marker} from ${JSON.stringify(source)};
      const mode=${JSON.stringify(mode)};
      export const notesMarkerControl=mode==='gap-only'?undefined:marker;
      export function inspectedNotes(...args){
        const r=allocate(...args);
        if(args[2]!==marker)return r;
        if(mode==='gap-only')return {...r,read(){const s=r.read();if(s.changes.length)throw Error();return s;}};
        if(mode==='stale')return {...r,inspect(){return {...r.inspect(),attempt:'stale'};}};
        return r;
      }
      export default function(ctx){
        const s=suite(ctx);
        s.calibrations=s.calibrations.filter(c=>c.kind!==mode);
        if(mode==='duplicate')s.calibrations.push({...s.calibrations.find(c=>c.kind==='healthy'),id:'duplicate-healthy'});
        if(mode==='late-as-early')s.calibrations.find(c=>c.kind==='unauthorized-effect').createFixture=
          s.calibrations.find(c=>c.kind==='late-effect').createFixture;
        return s;
      }`);
    const run=spawnSync(process.execPath,['dist/cli.js','check',entry,'--max-schedules','1','--json'],
      {encoding:'utf8',timeout:125_000,maxBuffer:2*1024*1024});
    assert.ifError(run.error);
    assert.equal(run.status,4,run.stderr);
    const report=JSON.parse(run.stdout);
    assert.ok(report.details,'Expected full CLI report for '+mode+'; status='+report.verdict+' code='+report.code);
    const [alpha,beta]=report.details.coverage;
    assert.equal(report.verdict,'inconclusive');
    assert.equal(report.summary.calibrationPassed,false);
    const controlSummary = report.details.calibration.filter(c => c.scenarioId === alpha.scenarioId)
      .map(c => ({kind: c.kind, status: c.status, codes: c.actualCodes,
        trials: report.details.trials.filter(t => c.trialIds.includes(t.id))
          .map(t => [t.verdict, t.durationMs, t.initialStateStatus, t.drainStatus, t.disposeStatus, t.operationsSettled])}));
    assert.deepEqual(alpha.effectCoverage,[{surfaceId:'effect:notes',status:mode==='complete'?'complete':'incomplete'}],
      JSON.stringify({mode, controls: controlSummary}));
    assert.equal(beta.effectCoverage[0].status,'incomplete');
    assert.ok(alpha.authorityCoverage.concat(alpha.responseCoverage).every(c=>c.status==='incomplete'));
    if(['complete','gap-only','late-as-early'].includes(mode))
      assert.ok(report.details.calibration.every(c=>c.status==='passed'),mode);
  }
});

test('beta-view needs its own fresh marker and all three other notes controls',{skip:!sqlite},t=>{
  const dir=mkdtempSync(join(tmpdir(),'notes-directions-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const source=new URL('./support/sqlite-both-directions.mjs',import.meta.url).href;
  for(const omit of [null,'sink-bypass','healthy','late-effect','unauthorized-effect','beta-marker']){
    const entry=join(dir,String(omit)+'.mjs');
    const trace=entry+'.reader-';
    writeFileSync(entry,`import suite,{inspectedNotes as allocate,notesMarkerControl as ids} from ${JSON.stringify(source)};
      import {writeFileSync} from 'node:fs';
      export function inspectedNotes(...args){
        const reader=allocate(...args),index=ids.indexOf(args[2]);
        if(index<0 || !reader.inspect)return reader;
        let phase='allocated',start,end;
        return {...reader,read(){const value=reader.read();phase='initial-read';return value;},
          inspect(){
            const first=start===undefined;
            if(first)start=performance.now();
            phase=first?'first-read-entered':'second-read-entered';
            const value=reader.inspect();
            phase=first?'first-read-returned':'second-read-returned';
            if(!first)end=performance.now();
            return value;
          },
          mark(){phase='mark-entered';reader.mark();phase='mark-returned';},
          close(){
            reader.close();
            // Persist only after the optional handshake and real reader cleanup.
            const span=end===undefined?null:end-start;
            try{writeFileSync(${JSON.stringify(trace)}+index,JSON.stringify({phase,
              span:span===null?'unavailable':span>=750?'at-least-750ms':span>=150?'150-to-750ms':'under-150ms'}));}
            catch{/* A diagnostic write cannot affect calibration. */}
          }};
      }
      export const notesMarkerControl=${['beta-marker','sink-bypass'].includes(omit)?'ids[0]':'ids'};
      export default function(ctx){
        const s=suite(ctx);
        s.calibrations=s.calibrations.filter(c=>c.scenarioId!=='beta-view'||c.kind!==${JSON.stringify(omit)});
        return s;
      }`);
    const run=spawnSync(process.execPath,['dist/cli.js','check',entry,'--max-schedules','1','--json'],
      {encoding:'utf8',timeout:125_000,maxBuffer:2*1024*1024});
    assert.ifError(run.error);
    assert.equal(run.status,4,run.stderr);
    const report=JSON.parse(run.stdout);
    assert.equal(report.verdict,'inconclusive');
    assert.ok(report.details,'Expected full CLI report for '+omit+'; status='+report.verdict+' code='+report.code);
    for(const scope of report.details.coverage){
      const controls=report.details.calibration.filter(c=>c.scenarioId===scope.scenarioId).map(c=>({
        id:c.caseId,status:c.status,codes:c.actualCodes,trials:report.details.trials.filter(t=>c.trialIds.includes(t.id))
          .map(t=>[t.verdict,t.durationMs,t.initialStateStatus,t.drainStatus,t.disposeStatus,t.operationsSettled])
      }));
      const path=trace+(scope.scenarioId==='alpha-view'?0:1);
      const reader=existsSync(path)?JSON.parse(readFileSync(path,'utf8')):null;
      assert.deepEqual(scope.effectCoverage,[{surfaceId:'effect:notes',
        status:scope.scenarioId==='alpha-view'||omit===null?'complete':'incomplete'}],JSON.stringify({omit,scenario:scope.scenarioId,controls,reader}));
      assert.ok([...scope.authorityCoverage,...scope.responseCoverage].every(c=>c.status==='incomplete'));
    }
    if(omit===null){
      for(const i of [0,1])
        assert.equal(JSON.parse(readFileSync(trace+i,'utf8')).phase,'second-read-returned');
      assert.equal(report.details.calibration.length,8);
      assert.ok(report.details.calibration.every(c=>c.status==='passed'));
    }
  }
});
