import assert from 'node:assert/strict';
import test from 'node:test';
import {proofSummary} from '../dist/evidence-summary.js';

test('effect summaries project only declared actor and exact-sink shared owner fields',()=>{
  const scenario={actors:[{id:'alpha'}],sinks:[
    {id:'notes',adapter:{id:'reader'},sharedOwnerRuleIds:['common']},
    {id:'other',adapter:{id:'reader'},sharedOwnerRuleIds:['other-rule']},
  ]};
  for(const [owner,expected] of [
    [{kind:'actor',actorId:'alpha'},{kind:'actor',actorId:'alpha'}],
    [{kind:'shared',ruleId:'common'},{kind:'shared',ruleId:'common'}],
    [{kind:'unknown'},null],
    [{kind:'actor',actorId:'absent'},null],
    [{kind:'shared',ruleId:'absent'},null],
    [{kind:'shared',ruleId:'other-rule'},null],
  ]){
    const targetOwner=Object.freeze({...owner,annotation:'fixture-only'});
    const finding={code:'OBSERVER_GAP',violation:false,sinkId:'notes',effect:{
      targetOwner,authority:{kind:'anonymous'},stage:'attempted',logicalOccurrence:1,receiverSequence:1,
    }};
    const proof=proofSummary(scenario,'trial-1',1,finding);
    assert.deepEqual(proof.targetOwner,expected);
    assert.notStrictEqual(proof.targetOwner,targetOwner);
    assert.doesNotMatch(JSON.stringify(proof),/fixture-only/);
    assert.equal(proof.safeSummary,finding.code);
    assert.equal(proof.bindingStatus,'matched');
    assert.deepEqual(proof.provenance,[{adapterId:'reader',source:'receiver',surface:'effect:notes'}]);
  }
});
