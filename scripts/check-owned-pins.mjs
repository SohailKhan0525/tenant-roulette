// Maintainer command. The default only checks. --write regenerates after review.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const files=['package.json','examples/build-lock.yaml','examples/local-suite.mjs',
  'examples/calibration-suite.mjs','examples/controller-loopback.mjs'];
const canonical=name=>{
  const path=resolve(root,name);
  assert.equal(realpathSync(path),path);
  return path;
};
const args=process.argv.slice(2);
assert.ok(args.length===0 || (args.length===1 && args[0]==='--write'));
const lock=readFileSync(canonical('pnpm-lock.yaml'));
const lockCopy=canonical(files[1]);
const rows=files.map(name=>{
  const bytes=name===files[1]?lock:readFileSync(canonical(name));
  return "  ['"+name+"',"+bytes.length+",'"+createHash('sha256').update(bytes).digest('hex')+"'],";
});
const source=canonical('src/owned-source.ts'),before=readFileSync(source,'utf8');
const pattern=/const pins=\[\n[\s\S]*?\n\] as const;/gu;
assert.equal([...before.matchAll(pattern)].length,1);
const after=before.replace(pattern,['const pins=[',...rows,'] as const;'].join('\n'));
if(args.length){writeFileSync(lockCopy,lock);writeFileSync(source,after);}
else{assert.deepEqual(readFileSync(lockCopy),lock);assert.equal(before,after);}
