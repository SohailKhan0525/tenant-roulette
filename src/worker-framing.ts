/** Bounded newline framing for one internal, trusted-local worker stream. */
export class WorkerFrameLimit extends Error {
  constructor(readonly budget:'frame'|'wire'|'count'){
    super('Worker framing budget exceeded');
  }
}

export function workerFraming(
  maxFrameBytes: number, maxWireBytes: number, maxFrames: number,
  onFrame: (frame: Uint8Array) => void,
): {push(chunk: Buffer): void; readonly incomplete: boolean} {
  if (![maxFrameBytes, maxWireBytes, maxFrames].every(n=>Number.isSafeInteger(n)&&n>0))
    throw new RangeError('Invalid worker framing limits');
  let retained=Buffer.alloc(0);
  let used=0;
  let received=0;
  let frames=0;
  const append=(part:Buffer)=>{
    const next=used+part.length;
    if(next>maxFrameBytes) throw new WorkerFrameLimit('frame');
    if(next>retained.length){
      const grown=Buffer.alloc(Math.min(maxFrameBytes,Math.max(next,1024,retained.length*2)));
      retained.copy(grown,0,0,used);
      retained=grown;
    }
    part.copy(retained,used);
    used=next;
  };
  return {
    get incomplete(){return used!==0;},
    push(chunk){
      const remaining=maxWireBytes-received;
      const exceeded=chunk.length>remaining;
      // Deliver complete frames inside the budget, regardless of OS chunking.
      if(exceeded) chunk=chunk.subarray(0,remaining);
      received+=chunk.length;
      for(let offset=0;offset<chunk.length;){
        const end=chunk.indexOf(10,offset);
        if(end<0){append(chunk.subarray(offset));break;}
        if(++frames>maxFrames) throw new WorkerFrameLimit('count');
        const part=chunk.subarray(offset,end);
        if(used===0) {
          if(part.length>maxFrameBytes) throw new WorkerFrameLimit('frame');
          onFrame(part);
        } else {
          append(part);
          onFrame(retained.subarray(0,used));
          used=0;
        }
        offset=end+1;
      }
      if(exceeded) throw new WorkerFrameLimit('wire');
    },
  };
}
