import {spawnSync} from 'node:child_process';
import {readdirSync} from 'node:fs';

const isolated = ['sqlite-effect-coverage.test.mjs', 'sqlite-marker.test.mjs'];
const ordinary = readdirSync('test').filter(name => name.endsWith('.test.mjs') && !isolated.includes(name)).sort();

function run(files, options) {
  const result = spawnSync(process.execPath, ['--test', ...options, ...files.map(name => 'test/' + name)], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

// Windows hosted runs create several additional processes per test file.
// Limit file scheduling, without altering fixture/watchdog deadlines or skipping tests.
const ordinaryOptions = process.platform === 'win32' ? ['--test-concurrency=2'] : [];
const ordinaryStatus = run(ordinary, ordinaryOptions);
const isolatedStatus = run(isolated, ['--test-concurrency=1']);
process.exitCode = ordinaryStatus || isolatedStatus;
