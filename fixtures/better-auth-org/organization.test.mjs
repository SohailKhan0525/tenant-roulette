import assert from 'node:assert/strict';
import test from 'node:test';
import {actors,openApp} from './app.mjs';

async function exercise(observe, throws = false) {
  const events = [], outcomes = [];
  const app = await openApp({alpha:'alpha',beta:'beta'},observe ?
    (stage,row,name) => {
      if (throws) throw new Error('fixture-only observation failure');
      events.push([stage,row.userId,row.memberId,row.organizationId,name]);
    } : undefined);
  try {
    const before = app.owners();
    assert.equal(before.length,2);
    assert.notEqual(before[0].userId,before[1].userId);
    assert.notEqual(before[0].organizationId,before[1].organizationId);
    const expected = app.groups();
    for (const actor of actors) {
      const row = await app.ingress(actor), name = actor+' edited';
      assert.equal(row.actor,actor);
      assert.equal(row.slug,'org-'+actor);
      const result = await app.update(actor,name);
      assert.deepEqual([result.id,result.slug,result.name],[row.organizationId,row.slug,name]);
      expected.find(group => group.id === row.organizationId).name = name;
      assert.deepEqual(app.groups(),expected);
      if (observe && !throws) assert.deepEqual(events.slice(-2),['attempted','committed'].map(stage =>
        [stage,row.userId,row.memberId,row.organizationId,name]));
      outcomes.push([result.slug,result.name]);
    }
    const members = rows => rows.map(({name,...rest}) => rest);
    assert.deepEqual(members(app.owners()),members(before));
    assert.equal(events.length,observe && !throws ? 4 : 0);
    assert.equal(app.observationFailures(),throws ? 4 : 0);
    return {outcomes,groups:app.groups().map(r => [r.slug,r.name]),
      owners:app.owners().map(r => [r.email,r.slug,r.role])};
  } finally { app.close(); }
}
test('both real owner sessions produce equivalent results with observation enabled and disabled',async () => {
  assert.deepEqual(await exercise(true),await exercise(false));
});

test('ordinary owner writes and responses survive failing observer callbacks',async () => {
  assert.deepEqual(await exercise(true,true),await exercise(false));
});
