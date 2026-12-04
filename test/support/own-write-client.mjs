// Acceptance client for two parent-allocated loopback listeners only.
import {request} from 'node:http';

const ports=process.argv.slice(2).map(Number);
if(ports.length!==2 || ports[0]===ports[1] ||
    !ports.every(p=>Number.isInteger(p)&&p>0&&p<=65535))throw Error('Invalid listener allocation');
const results=[];
for(const [ordinal,port] of ports.entries()){
  const result=await new Promise((resolve,reject)=>{
    const req=request({hostname:'127.0.0.1',family:4,port,path:'/own-record',method:'PUT',agent:false,
      headers:{authorization:['Synthetic A','Synthetic B'][ordinal]},signal:AbortSignal.timeout(5000)},res=>{
      let body='';
      res.setEncoding('utf8').on('error',reject).on('data',chunk=>{
        body+=chunk;
        if(body.length>32)res.destroy(Error('Response limit'));
      }).on('end',()=>resolve(res.statusCode===200 && body==='"fixed"'));
    });
    req.on('error',reject).end('"fixed"');
  });
  results.push(result);
}
process.stdout.write(JSON.stringify(results));
