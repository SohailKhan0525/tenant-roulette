// Standalone local application fixture. No tenant-roulette imports or credentials
// outside this in-memory instance. Observation is optional, never authorization.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';

export function createNotesStore(rows, principals, databasePath = ':memory:'){
  return openNotesStore(databasePath,principals,db=>{
    db.exec('CREATE TABLE notes (id TEXT PRIMARY KEY, owner TEXT NOT NULL, body TEXT NOT NULL)');
    const insert=db.prepare('INSERT INTO notes VALUES (?, ?, ?)');
    for(const {id,owner,body} of rows) insert.run(id,owner,JSON.stringify(body));
  });
}

export function openNotesStore(databasePath, principals, initialize){
  const db=new DatabaseSync(databasePath);
  try {
    initialize?.(db);
    const accountByCredential=new Map();
    const credentials=new Map();
    for(const [id,principal] of Object.entries(principals)){
      const credential=randomUUID();
      accountByCredential.set(credential,Object.freeze({id,principal:Object.freeze({...principal})}));
      credentials.set(id,credential);
    }
    const rowById=db.prepare('SELECT owner, body FROM notes WHERE id = ?');
    const update=db.prepare('UPDATE notes SET body = ? WHERE id = ? AND owner = ?');
    const inventory=db.prepare('SELECT id, owner, body FROM notes ORDER BY id');
    let closed=false;
    const notify=(observe,row)=>{
      try { observe?.(Object.freeze(row)); } catch { /* Observe, do not change business behavior. */ }
    };
    return Object.freeze({
      credentialFor:id=>credentials.get(id),
      authenticate:credential=>accountByCredential.get(credential),
      write({credential,id,body},observe){
        const account=accountByCredential.get(credential);
        const owner=rowById.get(id)?.owner;
        const principal=account?.principal;
        notify(observe,{stage:'attempted',owner,principal,data:{id}});
        if(!account||owner!==account.id){
          notify(observe,{stage:'rejected',owner,principal,data:{id}});
          return {kind:'denied',code:'DENIED',data:null};
        }
        const encoded=JSON.stringify(body);
        if(update.run(encoded,id,account.id).changes!==1) throw Error('Expected one owned row');
        notify(observe,{stage:'committed',owner,principal,data:{key:id,value:JSON.parse(encoded)}});
        return {kind:'allowed',code:'OK',data:JSON.parse(encoded)};
      },
      inspect:()=>inventory.all().map(({id,owner,body})=>({id,owner,body:JSON.parse(body)})),
      close(){
        if(closed) return;
        closed=true;
        db.close();
      },
    });
  }catch(error){db.close();throw error;}
}
