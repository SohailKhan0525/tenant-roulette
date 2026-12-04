import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {betterAuth} from 'better-auth';
import {getMigrations} from 'better-auth/db/migration';
import {organization} from 'better-auth/plugins';

const origin = 'http://127.0.0.1:3000';
export const actors = ['alpha','beta'];
export async function openApp(names, observe) {
  const dir = mkdtempSync(join(tmpdir(),'owned-org-'));
  let db, reader;
  let observationFailures = 0;
  function close() {
    try { reader?.close(); } finally {
      try { db?.close(); } finally { rmSync(dir,{recursive:true,force:true}); }
    }
  }
  try {
    const file = join(dir,'auth.sqlite');
    db = new DatabaseSync(file);
    const owners = () => reader.prepare(`SELECT m.id AS memberId,m.organizationId,m.userId,m.role,
      u.name AS actor,u.email,o.slug,o.name FROM member m JOIN organization o ON o.id=m.organizationId
      JOIN user u ON u.id=m.userId ORDER BY o.slug`).all();
    function observeHook(stage,{member,user,organization:org}) {
      try {
        const row = owners().find(r => r.memberId === member.id);
        assert.equal(row.userId,user.id);
        assert.equal(row.email,user.email);
        assert.equal(row.organizationId,member.organizationId);
        assert.equal(row.role,'owner');
        if (stage === 'committed') {
          assert.equal(row.organizationId,org.id);
          assert.equal(row.name,org.name);
        }
        observe(stage,row,org.name);
      } catch {
        // Observation failures are reported after the application returns.
        observationFailures++;
      }
    }
    const hooks = {beforeUpdateOrganization:data => observeHook('attempted',data),
      afterUpdateOrganization:data => observeHook('committed',data)};
    const options = {baseURL:origin,database:db,secret:randomBytes(32).toString('hex'),
      emailAndPassword:{enabled:true},telemetry:{enabled:false},
      plugins:[organization(observe ? {organizationHooks:hooks} : {})]};
    const auth = betterAuth(options);
    await (await getMigrations(options)).runMigrations();
    reader = new DatabaseSync(file,{readOnly:true});
    if (observe) db.exec(`CREATE TABLE fixture_updates(slug TEXT);
      CREATE TRIGGER fixture_update AFTER UPDATE OF name ON organization
      BEGIN INSERT INTO fixture_updates VALUES (NEW.slug); END`);
    async function call(path,jar,body) {
      const cookie = Array.from(jar,([k,v]) => k+'='+v).join('; ');
      const response = await auth.handler(new Request(origin+'/api/auth/'+path,{
        method:body ? 'POST' : 'GET',headers:{origin,'content-type':'application/json',cookie},
        body:JSON.stringify(body)}));
      assert.equal(response.status,200,path);
      for (const field of response.headers.getSetCookie()) {
        const pair = field.split(';')[0], split = pair.indexOf('=');
        jar.set(pair.slice(0,split),pair.slice(split+1));
      }
      return response.json();
    }
    const clients = new Map();
    for (const actor of actors) {
      const jar = new Map();
      await call('sign-up/email',jar,{name:actor,email:actor+'@example.invalid',
        password:randomBytes(18).toString('hex')});
      const org = await call('organization/create',jar,{name:names[actor],slug:'org-'+actor});
      clients.set(actor,{jar,id:org.id});
    }
    return {close,owners, observationFailures:() => observationFailures,
      groups:() => reader.prepare('SELECT id,slug,name FROM organization ORDER BY slug').all(),
      commits:() => reader.prepare('SELECT slug FROM fixture_updates ORDER BY rowid').all().map(r => r.slug),
      async ingress(actor) {
        const session = await call('get-session',clients.get(actor).jar);
        const memberships = owners().filter(r => r.userId === session.user.id);
        assert.equal(memberships.length,1);
        const [row] = memberships;
        assert.equal(row.email,session.user.email);
        assert.equal(row.organizationId,session.session.activeOrganizationId);
        assert.equal(row.role,'owner');
        return row;
      },
      update(actor,name) {
        const {id,jar} = clients.get(actor);
        return call('organization/update',jar,{organizationId:id,data:{name}});
      }};
  } catch (error) { close(); throw error; }
}
