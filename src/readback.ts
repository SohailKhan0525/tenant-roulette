import {equalJson} from './json.js';
import type {Event} from './observations.js';
import type {ControlledRecord, SinkSpec, StateSnapshot} from './types.js';

const provenance=(s:StateSnapshot,sink:SinkSpec)=>s.provenance.some(p=>
  p.adapterId===sink.adapter.id && p.source==='state-inspector' && p.surface===`effect:${sink.id}`);
export const independentState=(s:StateSnapshot,sinks:readonly SinkSpec[])=>sinks.every(x=>provenance(s,x));

/** Reconcile the reference read/write protocol against the inspector's actual inventory. */
export function reconcile(sink:SinkSpec,initial:StateSnapshot,final:StateSnapshot,all:readonly Pick<Event,'effect'>[]):boolean{
  const before=initial.sinkState[sink.id];
  const after=final.sinkState[sink.id];
  if(!before||!after||!provenance(initial,sink)||!provenance(final,sink)||
     !['attempts','commits','final-state'].every(k=>sink.claims.some(x=>x===k))) return false;
  const rows=new Map(before.records.map(r=>[r.key,r]));
  const committed:string[]=[];
  const changed=new Map<string,{original:ControlledRecord; version:ControlledRecord}>();
  for(const {effect:e} of all.filter(({effect})=>effect.sinkId===sink.id)){
    if(e.stage==='attempted'||e.stage==='rejected') continue;
    if(e.stage==='rolled-back'){
      const prior=changed.get(e.effectId);
      if(!prior||rows.get(prior.original.key)!==prior.version) return false;
      rows.set(prior.original.key,prior.original);changed.delete(e.effectId);
      continue;
    }
    if(!e.data||typeof e.data!=='object'||Array.isArray(e.data)) return false;
    const data=e.data as Record<string,unknown>;
    const item=typeof data.key==='string'?rows.get(data.key):undefined;
    if(!item||!Object.hasOwn(data,'value')||!equalJson(item.owner,e.targetOwner)) return false;
    if(e.action==='read'){
      if(!equalJson(item.data,data.value)) return false;
    }else if(e.action==='write'){
      const mod={...item,data:data.value as ControlledRecord['data']};
      rows.set(item.key,mod);
      changed.set(e.effectId,{original:item,version:mod});
    }else return false;
    committed.push(e.effectId);
  }
  const actual=Object.fromEntries(after.records.map(r=>[r.key,r]));
  return equalJson(Object.fromEntries(rows),actual)&&
    equalJson(committed.sort(),[...after.committedEffectIds].sort());
}
