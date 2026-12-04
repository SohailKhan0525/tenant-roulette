// Private calibration only. The writer and read-only database connection live in
// the controller. Every actual notes update, including the marker, fires the trigger.
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import suite,{allocateNotes} from '../../fixtures/sqlite-notes/inspected.mjs';

export const caseId='controller-cell';
export function inspectedNotes(id,rows,calibrationId){
  const reader=allocateNotes(id,rows,calibrationId===caseId);
  if(calibrationId!==caseId)return reader;
  const path=join(tmpdir(),'owned-notes-'+id,'notes.db');
  let writer;
  try {
    writer=new DatabaseSync(path);
    let marked=false;
    function mark(){
      if(marked)throw Error('Marker already applied');
      marked=true;
      const changed=writer.prepare(`UPDATE notes SET body=? WHERE id='alpha' AND owner='alpha' AND body=?
        AND EXISTS(SELECT 1 FROM allocation WHERE id=? AND disposed=0)`)
        .run(JSON.stringify('controller-marker'),JSON.stringify('saved'),id);
      if(changed.changes!==1)throw Error('Marker outside expected state');
    }
    return {mark,inspect:reader.read,read(){
      const value=reader.read();
      if(!value.changes.length)return value;
      mark();
      return reader.read();
    },close(){try{writer.close();}finally{reader.close();}}};
  }catch(error){try{writer?.close();}finally{reader.close();}throw error;}
}
export default function markerSuite(context){
  const result=suite(context),scenario=result.scenarios[0];
  result.sourceFiles.push('test/support/sqlite-marker.mjs');
  result.calibrations.push({id:caseId,scenarioId:scenario.id,kind:'sink-bypass',
    surfaceIds:['effect:notes'],acceptableVerdicts:['inconclusive'],requiredFindingCodes:['OBSERVER_GAP'],
    createFixture:scenario.createFixture});
  return result;
}
