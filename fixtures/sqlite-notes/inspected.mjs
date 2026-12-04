// Dev-only, two owned records, one temporary database for each controller allocation.
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {notesSuite} from './suite.mjs';
import {createNotesStore,openNotesStore} from './store.mjs';

function directory(id){
  if(typeof id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u.test(id))throw Error('Invalid attempt');
  return join(tmpdir(),'owned-notes-'+id);
}
export function inspectedNotes(attempt,rows){
  return allocateNotes(attempt,rows,false);
}
export function allocateNotes(attempt,rows,reserveMarker){
  const dir=directory(attempt);
  mkdirSync(dir,{mode:0o700});
  const path=join(dir,'notes.db');
  let reader;
  const close=()=>{try{reader?.close();}finally{rmSync(dir,{recursive:true,force:true});}};
  try{
    createNotesStore(rows.map(r=>({id:r.key,owner:r.owner.actorId,body:r.data})),{},path).close();
    const setup=new DatabaseSync(path);
    try{
      setup.exec(`PRAGMA max_page_count=32;
        CREATE TABLE allocation(id TEXT PRIMARY KEY, disposed INTEGER NOT NULL);
        CREATE TABLE journal(seq INTEGER PRIMARY KEY CHECK(seq BETWEEN 1 AND ${reserveMarker===true?3:2}),id TEXT,owner TEXT,prior TEXT,body TEXT);
        CREATE TRIGGER capture AFTER UPDATE ON notes BEGIN
           INSERT INTO journal(id,owner,prior,body) VALUES(NEW.id,NEW.owner,OLD.body,NEW.body);
        END`);
      setup.prepare('INSERT INTO allocation VALUES (?,0)').run(attempt);
    }finally{setup.close();}
    reader=new DatabaseSync(path,{readOnly:true});
    // One statement reads allocation, rows and journal in the same SQLite snapshot.
    const snapshot=reader.prepare(`SELECT id,disposed,
      (SELECT json_group_array(json_array(id,owner,body)) FROM
        (SELECT id,owner,body FROM notes ORDER BY id LIMIT 3)) AS records,
      (SELECT json_group_array(json_array(id,owner,prior,body)) FROM
        (SELECT id,owner,prior,body FROM journal ORDER BY seq LIMIT 3)) AS changes
      FROM allocation`);
    return {close,read(){
      const row=snapshot.get();
      if(row?.id!==attempt||row.disposed!==0)throw Error('Outside observation interval');
      return {attempt:row.id,records:JSON.parse(row.records).map(([key,actorId,body])=>
        ({key,owner:{kind:'actor',actorId},data:JSON.parse(body)})),
        changes:JSON.parse(row.changes).map(([id,owner,prior,body])=>[id,owner,JSON.parse(prior),JSON.parse(body)])};
    }};
  }catch(error){close();throw error;}
}

export default function inspectedSuite(context){
  const suite=notesSuite((_rows,principals)=>{
    const path=join(directory(context.inspectionAttempt),'notes.db');
    const store=openNotesStore(path,principals);
    return {...store,close(){
      try{
        const db=new DatabaseSync(path);
        try{
          // A controller marker may still hold the writer lock after the observation expires.
          db.exec('PRAGMA busy_timeout=250');
          const result=db.prepare('UPDATE allocation SET disposed=1 WHERE id=? AND disposed=0').run(context.inspectionAttempt);
          if(result.changes!==1)throw Error('Expected one active allocation');
        }
        finally{db.close();}
      }finally{store.close();}
    }};
  });
  suite.sourceFiles.push('fixtures/sqlite-notes/inspected.mjs');
  return suite;
}
