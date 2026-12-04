// Identity is restricted to the fixture and build inputs shipped in this package.
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open,realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {TenantRouletteError} from './types.js';

const root=fileURLToPath(new URL('../',import.meta.url));
export const ownedEntry=resolve(root,'examples/controller-loopback.mjs');
const pins=[
  ['package.json',1398,'a190635df0ed7d0ffe7cf8f0c4cd65f5ea1014d1e4a0bba618aba1c3b7a71c3e'],
  ['examples/build-lock.yaml',910,'dee927fecad6faa9b3ff77da6f211f866671e52f58b21f836e155c8ac0514006'],
  ['examples/local-suite.mjs',2685,'1b22102455a610eb8b3100b76d38bfee5d0b9ca44058fe91f5ed605b21cadad0'],
  ['examples/calibration-suite.mjs',7991,'d1330b7548c78a0f5a3462203d12e79d68e4da1dfa29141459a494e02a7550c1'],
  ['examples/controller-loopback.mjs',3208,'ac2d49a7e87134c2d2982201db7599ab1ebb4af16119620695f7dacd88fc6f17'],
] as const;

export async function verifyOwnedSource(){
  const identity=createHash('sha256').update('tenant-roulette:owned-loopback:v1\0');
  try{
    for(const [name,size,pin] of pins){
      const path=resolve(root,name);
      if(await realpath(path)!==path)throw Error();
      const flags=process.platform==='win32'?constants.O_RDONLY:
        constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW;
      const file=await open(path,flags);
      try{
        const stat=await file.stat();
        if(!stat.isFile() || stat.size!==size)throw Error();
        const bytes=Buffer.alloc(size+1);
        let count=0;
        while(count<bytes.length){
          const {bytesRead}=await file.read(bytes,count,bytes.length-count,count);
          if(!bytesRead)break;
          count+=bytesRead;
        }
        if(count!==size||createHash('sha256').update(bytes.subarray(0,count)).digest('hex')!==pin)throw Error();
        identity.update(name).update('\0').update(pin).update('\0');
      }finally{await file.close();}
    }
    return {verified:true,digest:identity.digest('hex')};
  }catch{throw new TenantRouletteError('REPLAY_MISMATCH','Packaged listener identity could not be verified.');}
}
