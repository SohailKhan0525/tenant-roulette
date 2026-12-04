// Acceptance client for two parent-allocated loopback listeners only.
import {prepare,sendLoopbackRequest} from '../../dist/loopback-request.js';

const ports=process.argv.slice(2).map(Number);
if(ports.length!==2 || ports[0]===ports[1] ||
    !ports.every(p=>Number.isInteger(p)&&p>0&&p<=65535))throw Error('Invalid listener allocation');
const results=[];
for(const [ordinal,port] of ports.entries()){
  const signal=AbortSignal.timeout(5000);
  const plan=prepare({method:'PUT',path:'/own-record',body:'fixed',
    headers:{authorization:['Synthetic A','Synthetic B'][ordinal]}});
  const result=await sendLoopbackRequest(port,plan,new Set(),signal,signal);
  results.push(result.kind==='allowed' && result.code==='200' && result.data==='fixed');
}
process.stdout.write(JSON.stringify(results));
