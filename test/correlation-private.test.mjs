import assert from 'node:assert/strict';
import test from 'node:test';
import {runIsolationSuite,validateIsolationReport} from '../dist/index.js';
import {notesSuite} from '../fixtures/sqlite-notes/suite.mjs';
import {createNotesStore} from '../fixtures/sqlite-notes/store.mjs';
import {pairedCopies} from '../examples/calibration-suite.mjs';

// Local to one control factory allocation. Each slot holds only an operation
// ordinal and a stage bit. Invalid input permanently disqualifies the attempt.
function fourSlots(){
  const slots=new Uint8Array(4);
  let count=0,valid=true;
  return {
    add(ordinal,stage){
      if(count===4 || (ordinal!==0 && ordinal!==1) || !['attempted','committed'].includes(stage)){
        valid=false;
        return;
      }
      slots[count++]=2*ordinal+Number(stage==='committed');
    },
    matches(expected){return valid && count===4 && slots.every((v,i)=>v===expected[i]);},
  };
}

test('private receiver facts distinguish paired observations in a direct SDK control',async()=>{
  let pairedReport;
  for(const mode of ['paired','duplicate','missing']){
    const suite=notesSuite(createNotesStore),scope=suite.scenarios[0];
    const ids=scope.operations.map(o=>o.id);
    const checked=[];
    suite.calibrations=[{id:'private-pair',scenarioId:scope.id,kind:'ticket-swap',
      surfaceIds:['correlation:sqlite-notes'],acceptableVerdicts:['inconclusive'],
      requiredFindingCodes:['RECEIVER_BINDING_MISMATCH'],async createFixture(ctx){
        const actual=fourSlots(),associated=fourSlots(),copied=fourSlots();
        const tickets=new WeakMap();
        let store;
        const isolated=notesSuite((rows,principals)=>{
          store=createNotesStore(rows,principals);
          return {...store,write(request,observe){
            return store.write(request,fact=>{
              actual.add(ids.indexOf(fact.stage==='committed'?fact.data.key:fact.data.id),fact.stage);
              observe(fact);
            });
          }};
        }).scenarios[0];
        const copies=pairedCopies((ticket,r)=>{
          const association=mode==='missing'?undefined:ticket;
          const stage=mode==='duplicate'?'attempted':r.stage;
          associated.add(tickets.get(association),stage);
          copied.add(ids.indexOf(r.receiverBinding),stage);
          ctx.observations.recordEffect(association,{...r,stage});
        });
        const f=await isolated.createFixture({...ctx,observations:{...ctx.observations,recordEffect:copies.record}});
        return {...f,invoke(inv,op){
          tickets.set(op.ticket,ids.indexOf(inv.operationId));
          return f.invoke(inv,op);
        },async drain(signal){
          copies.flush();
          const drained=await f.drain(signal);
          assert.deepEqual(store.inspect(),ids.map(id=>({id,owner:id,body:'saved'})));
          assert.deepEqual(drained.seals,[{sinkId:'notes',throughReceiverSequence:4}]);
          checked.push(actual.matches([0,1,2,3]) && copied.matches([0,1,2,3]) && associated.matches([2,3,0,1]));
          return drained;
        }};
      }}];
    const r=await runIsolationSuite(suite,{seed:1,limits:{maxSchedules:1,lateObservationMs:0}});
    validateIsolationReport(r);
    const publicJson=JSON.stringify(r,(key,value)=>
      ['durationMs','startedAt','runId'].includes(key)?undefined:value);
    if(mode==='paired')pairedReport=publicJson;
    if(mode==='duplicate')assert.equal(publicJson,pairedReport);
    assert.deepEqual(checked,[mode==='paired']);
    assert.equal(r.details.calibration[0].status,mode==='missing'?'failed':'passed');
    assert.equal(r.summary.completedSchedules,2);
    assert.equal(r.verdict,'inconclusive');
    for(const c of r.details.coverage)
      assert.equal(c.authorityCoverage.find(x=>x.surfaceId==='correlation:sqlite-notes').status,'incomplete');
  }
});
