import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtempSync,mkdirSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';

const local = name => fileURLToPath(new URL(name,import.meta.url));
export const actors = ['alpha','beta'];
export const pin = '9879571e13a6fb141515505d5961b174fa51cd39';
export function runtime(){
  const r=JSON.parse(readFileSync(local('../../node_modules/kanboard-fixture/runtime.json'),'utf8'));
  for(const key of ['php','ext','lib','upstream']) assert.ok(isAbsolute(r[key]));
  return r;
}
export function verifyUpstream(r){
  const options={encoding:'utf8',timeout:2500};
  assert.equal(execFileSync('git',['-C',r.upstream,'rev-parse','HEAD'],options).trim(),pin);
  assert.equal(execFileSync('git',['-C',r.upstream,'status','--porcelain'],options).trim(),'');
  assert.equal(createHash('sha256').update(readFileSync(join(r.upstream,'LICENSE'))).digest('hex'),
    'df88a58a28ae686f60f737fcdc27c2a7895da9e89d93da710c595e4b95c4edac');
}

export async function openApp(titles,observe){
  const r=runtime(), storage=mkdtempSync(join(tmpdir(),'kanboard-owned-'));
  const args=['-n','-d','extension_dir='+r.ext,'-d','session.save_path='+join(storage,'sessions'),
    '-d','auto_prepend_file='+local('runtime-config.php'),
    ...'pdo pdo_sqlite sqlite3 mbstring gd dom simplexml xml ctype iconv tokenizer'.split(' ').flatMap(e=>['-d','extension='+e])];
  const env={PATH:process.env.PATH,LD_LIBRARY_PATH:r.lib,TR_KANBOARD_STORAGE:storage,
    API_AUTHENTICATION_TOKEN:randomBytes(32).toString('hex')};
  let child,exit,reader;
  async function dispose(){
    if(child&&child.exitCode===null&&child.signalCode===null) child.kill('SIGTERM');
    if(exit){
      const emergency=setTimeout(()=>child.kill('SIGKILL'),400);
      try{await exit;}finally{clearTimeout(emergency);}
    }
    try{reader?.close();}finally{rmSync(storage,{force:true,recursive:true});}
  }
  try{
    mkdirSync(join(storage,'sessions'),{mode:0o700});
    const raw=execFileSync(r.php,[...args,local('seed.php'),r.upstream],
      {env,input:JSON.stringify(titles),encoding:'utf8',timeout:5000,stdio:['pipe','pipe','pipe']});
    const sessions=JSON.parse(raw),path=join(storage,'db.sqlite');
    if(observe){
      const writer=new DatabaseSync(path);
      try{
        writer.exec(`CREATE TABLE fixture_task_journal(stage,task_id,project_id,title);
          CREATE TRIGGER fixture_task_before BEFORE UPDATE OF title ON tasks BEGIN
            INSERT INTO fixture_task_journal VALUES ('attempted',NEW.id,NEW.project_id,NEW.title);
          END;
          CREATE TRIGGER fixture_task_after AFTER UPDATE OF title ON tasks BEGIN
            INSERT INTO fixture_task_journal VALUES ('committed',NEW.id,NEW.project_id,NEW.title);
          END;`);
      }finally{writer.close();}
    }
    reader=new DatabaseSync(path,{readOnly:true});
    child=spawn(r.php,[...args,'-S','127.0.0.1:0','-t',r.upstream],
      {env,cwd:r.upstream,stdio:['ignore','ignore','pipe']});
    exit=once(child,'close').catch(()=>{});
    const port=await new Promise((resolve,reject)=>{
      let data='';
      const timer=setTimeout(()=>reject(new Error('Local Kanboard startup timed out')),2500);
      const done=()=>clearTimeout(timer);
      child.once('close',()=>{done();reject(new Error('Local Kanboard exited during startup'));});
      child.once('error',()=>{done();reject(new Error('Local Kanboard could not start'));});
      child.stderr.setEncoding('utf8');
      child.stderr.on('data',chunk=>{
        if(data===null)return;
        data+=chunk;
        const m=data.match(/Development Server \(http:\/\/127\.0\.0\.1:(\d+)\) started/u);
        if(m){data=null;done();resolve(Number(m[1]));}
        else if(data.length>4096){data=null;done();reject(new Error('Unexpected local server startup output'));}
      });
    });
    const rows=()=>reader.prepare(`SELECT t.id,t.title,p.id AS project_id,p.name AS project,
      u.username,p.is_private,m.role AS member_role,u.role AS user_role FROM tasks t
      JOIN projects p ON p.id=t.project_id JOIN project_has_users m ON m.project_id=p.id AND m.user_id=p.owner_id
      JOIN users u ON u.id=m.user_id ORDER BY p.name`).all();
    const audits=()=>reader.prepare('SELECT rowid AS seq,* FROM fixture_task_journal ORDER BY rowid').all();
    async function rpc(actor,method,params){
      const password=sessions[actor].password;
      const result=await fetch(`http://127.0.0.1:${port}/jsonrpc.php`,{
        method:'POST',signal:AbortSignal.timeout(3000),
        headers:{'content-type':'application/json',authorization:'Basic '+Buffer.from(actor+':'+password).toString('base64')},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),
      });
      assert.equal(result.status,200);
      const payload=await result.json();
      assert.equal(payload.id,1);
      assert.ok(Object.hasOwn(payload,'result'),'Expected ordinary successful local RPC');
      return payload.result;
    }
    return {rows,audits,dispose,
      async actualIngress(actor){
        const me=await rpc(actor,'getMe',{});
        assert.equal(Number(me.id),sessions[actor].user);
        assert.equal(me.username,actor);
        const found=rows().find(row=>row.project_id===sessions[actor].project&&row.username===me.username);
        assert.ok(found&&found.member_role==='project-manager'&&found.user_role==='app-user'&&found.is_private===1);
        return found;
      },
      update:(actor,title)=>rpc(actor,'updateTask',{id:sessions[actor].task,title}),
    };
  }catch(error){await dispose();throw error;}
}
