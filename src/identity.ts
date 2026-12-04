import {createHash} from 'node:crypto';
import {open, realpath} from 'node:fs/promises';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import type {IsolationSuite} from './types.js';
import {isOwnedWritesRunner} from './owned-loopback.js';
import {verifyOwnedSource} from './owned-source.js';
import type {TrialRunner} from './trial-executor.js';
import version from './version.js';

const sourceByteLimit=16*1024*1024;
const maxSourceFile=2*1024*1024;
const allowed=/^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:[cm]?[jt]sx?|json|yaml|yml|lock)$/u;
const reserved=/(?:^|\/)(?:node_modules|credentials?|secrets?|auth|tokens?)(?:\.|\/|$)/iu;
function below(root:string, file:string):boolean {
  const rel=relative(root,file);
  return !!rel && !isAbsolute(rel) && rel!=='..' && !rel.startsWith(`..${sep}`);
}

export async function identifySources(suite:IsolationSuite,runner?:TrialRunner):
    Promise<{digest:string;verified:boolean}> {
  if(runner && isOwnedWritesRunner(runner))return verifyOwnedSource();
  const fallback={digest:createHash('sha256').update(JSON.stringify(suite.sourceFiles)).digest('hex'),verified:false};
  if (!suite.sourceFiles.length) return fallback;
  const names=[...new Set(suite.sourceFiles)].sort();
  if(names.some(p=>!allowed.test(p) || reserved.test(p))) return fallback;
  try {
    const root=await realpath(process.cwd());
    const h=createHash('sha256'); h.update(`tenant-roulette:${version}\0`);
    const files=new Set([...names,'package.json']);
    let hasLock=false;
    for(const lock of ['pnpm-lock.yaml','package-lock.json','yarn.lock','bun.lock']) {
      try {
        const resolved=await realpath(resolve(root,lock));
        if(below(root,resolved)) {files.add(lock);hasLock=true;}
      } catch { /* Optional lockfile format. */ }
    }
    if(!hasLock) return fallback;
    let total=0;
    for(const path of [...files].sort()){
      const demo=resolve(root,path);
      const actual=await realpath(demo);
      if(!below(root,actual) || actual!==demo) return fallback;
      const file=await open(actual,'r');
      try {
        const stat=await file.stat();
        total+=stat.size;
        if(!stat.isFile() || stat.size>maxSourceFile || total>sourceByteLimit) return fallback;
        // Bound actual bytes even if the file grows after stat.
        const data=Buffer.alloc(stat.size+1);
        let count=0;
        for(;;){
          const n=await file.read(data,count,data.length-count,count);
          if(!n.bytesRead) break;
          count+=n.bytesRead;
          if(count>stat.size) return fallback;
        }
        if(count!==stat.size) return fallback;
        h.update(JSON.stringify([path,count])).update('\0').update(data.subarray(0,count));
      } finally {await file.close();}
    }
    return {digest:h.digest('hex'),verified:true};
  }catch{return fallback;}
}
