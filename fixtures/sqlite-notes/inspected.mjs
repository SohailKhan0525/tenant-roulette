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
    return {close,read(){
      const allocation=reader.prepare('SELECT id,disposed FROM allocation').get();
      if(allocation?.id!==attempt||allocation.disposed!==0)throw Error('Outside observation interval');
      return {attempt:allocation.id,records:reader.prepare('SELECT * FROM notes ORDER BY id LIMIT 3').all()
        .map(r=>({key:r.id,owner:{kind:'actor',actorId:r.owner},data:JSON.parse(r.body)})),
        changes:reader.prepare('SELECT * FROM journal ORDER BY seq LIMIT 3').all()
          .map(r=>[r.id,r.owner,JSON.parse(r.prior),JSON.parse(r.body)])};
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
        try{db.prepare('UPDATE allocation SET disposed=1 WHERE id=?').run(context.inspectionAttempt);}
        finally{db.close();}
      }finally{store.close();}
    }};
  });
  suite.sourceFiles.push('fixtures/sqlite-notes/inspected.mjs');
  return suite;
}
