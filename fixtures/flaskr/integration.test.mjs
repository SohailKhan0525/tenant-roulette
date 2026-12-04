import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {openBlog} from './suite.mjs';

test('the selected upstream application and its bundled license match the pin', () => {
  const root = 'node_modules/flaskr-upstream';
  const git = (...args) => execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
  assert.equal(git('rev-parse','HEAD'),'22d924701a6ae2e4cd01e9a15bbaf3946094af65');
  assert.equal(git('status','--porcelain','--','examples/tutorial'),'');
  assert.equal(createHash('sha256').update(readFileSync(root+'/examples/tutorial/LICENSE.txt')).digest('hex'),
    '489a8e1108509ed98a37bb983e11e0f7e1d31f0bd8f99a79c8448e7ff37d07ea');
});

test('both authors receive the same redirects and own the same stored rows with and without observation', () => {
  function exercise(observe) {
    const blog = openBlog({alpha:'first',beta:'second'},observe);
    try {
      const responses = ['alpha','beta'].map((actor,i) => {
        const result = blog.update(actor,i+1,'edited-'+actor);
        assert.deepEqual(result.ingress,observe ? [actor] : []);
        return result.location;
      });
      const rows = blog.rows().map(r => [r.id,r.username,r.title,r.body]);
      assert.deepEqual(rows,[[1,'alpha','alpha','edited-alpha'],[2,'beta','beta','edited-beta']]);
      assert.deepEqual(responses,['/','/']);
      if (observe) assert.deepEqual(blog.audit().map(r => [r.stage,r.subject,r.owner,r.post_id]),[
        ['attempted','alpha','alpha',1],['committed','alpha','alpha',1],
        ['attempted','beta','beta',2],['committed','beta','beta',2]]);
      return {responses,rows};
    } finally { blog.close(); }
  }
  assert.deepEqual(exercise(true),exercise(false));
});

test('installed development prerequisites exercise both worlds through the project CLI', () => {
  const run = spawnSync(process.execPath,['dist/cli.js','check','fixtures/flaskr/suite.mjs',
    '--max-schedules','1','--json'],{encoding:'utf8',timeout:60000});
  assert.ifError(run.error);
  assert.equal(run.status,4,run.stderr+run.stdout);
  const report = JSON.parse(run.stdout);
  assert.equal(report.verdict,'inconclusive');
  assert.equal(report.details.identity.executor,'subprocess');
  assert.equal(report.summary.trials,6);
  assert.equal(report.summary.completedSchedules,2);
  assert.equal(report.summary.incompleteTrials,0);
  assert.equal(report.summary.observedOperations,12);
  assert.equal(report.summary.observedReceipts,24);
  assert.deepEqual(report.findings.map(f => f.code),['OBSERVER_GAP','OBSERVER_GAP']);
});
