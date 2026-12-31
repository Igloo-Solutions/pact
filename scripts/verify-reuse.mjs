import { execFileSync } from "node:child_process";
import pg from "pg";
const source=new URL(process.env.DATABASE_URL??"");
if(source.hostname!=="127.0.0.1"||source.port!=="55432"||source.pathname!=="/pact_dev")throw new Error("Reuse check requires isolated PACT development configuration");
const name=`pact_reuse_${Date.now()}`;
execFileSync('docker',['exec','pact-dev-db','psql','-U','pact','-d','postgres','-v','ON_ERROR_STOP=1','-c',`CREATE DATABASE ${name};`]);
const second=new URL(source);second.pathname='/'+name;
const env={...process.env,DATABASE_URL:second.toString(),PACT_JOBS_ENABLED:'false',PACT_EXTERNAL_EFFECTS_ENABLED:'false',PACT_GITHUB_SYNC_ENABLED:'false',WIKI_PUBLIC_ORIGIN:'http://localhost:4323'};
const npm=process.platform==='win32'?'npm.cmd':'npm';
// npm.cmd requires cmd.exe on Windows. All command text is fixed; no paths or input are interpolated.
if(process.platform==='win32')execFileSync('cmd.exe',['/d','/s','/c','npm run migrate'],{env,stdio:'inherit'});
else execFileSync(npm,['run','migrate'],{env,stdio:'inherit'});
const db=new pg.Pool({connectionString:second.toString()});
try{
    const users=(await db.query('SELECT count(*)::int n FROM users')).rows[0].n;
    const tasks=(await db.query('SELECT count(*)::int n FROM pact.tasks')).rows[0].n;
    if(users||tasks)throw new Error('Clean installation contains unexpected data');
    if(process.platform==='win32')execFileSync('cmd.exe',['/d','/s','/c','npm run migrate'],{env,stdio:'inherit'});
    else execFileSync(npm,['run','migrate'],{env,stdio:'inherit'});
    console.log(JSON.stringify({database:name,users,tasks,repeatMigration:'passed',sameCode:true,scope:'Clean local database installation. Hosted second deployment and a next-release upgrade remain separate gates.'}));
}finally{await db.end();}
