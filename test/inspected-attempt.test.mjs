import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

let sqlite = true;
try { await import('node:sqlite'); } catch (error) {
  if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
  sqlite = false;
}

test('controller reconciles one sealed attempt against private read-only SQLite snapshots',
  {skip:!sqlite && 'node:sqlite unavailable'}, () => {
    const script = fileURLToPath(new URL('./support/inspected-attempt.mjs', import.meta.url));
    const child = spawnSync(process.execPath,[script],{encoding:'utf8',timeout:30000,maxBuffer:65536});
    assert.ifError(child.error);
    assert.equal(child.status,0,child.stderr);
  });
