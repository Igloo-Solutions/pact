import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import pg from "pg";
const source=new URL(process.env.DATABASE_URL??"");
if(!["localhost","127.0.0.1"].includes(source.hostname)||source.port!=="55432"||!['/pact_dev','/pact_test'].includes(source.pathname))throw new Error("Restore rehearsal only accepts the isolated local PACT container");
if(process.env.PACT_JOBS_ENABLED==="true"||process.env.PACT_EXTERNAL_EFFECTS_ENABLED==="true"||process.env.PACT_GITHUB_SYNC_ENABLED==="true")throw new Error("Disable all jobs and external effects before rehearsal");
const sourceName=source.pathname.slice(1),restoreName=`pact_restore_${Date.now()}`;
const before=new pg.Pool({connectionString:source.toString()});
async function inventory(pool){
    const tables=(await pool.query("SELECT table_schema,table_name FROM information_schema.tables WHERE table_schema IN ('public','pact') AND table_type='BASE TABLE' ORDER BY table_schema,table_name")).rows;
    const result={};
    for(const row of tables){
        const name=`${row.table_schema}.${row.table_name}`;
        if(!/^[a-z_]+\.[a-z0-9_]+$/.test(name))throw new Error("Unexpected table name");
        const rows=(await pool.query(`SELECT to_jsonb(t)::text AS data FROM ${name} t ORDER BY to_jsonb(t)::text`)).rows;
        result[name]={count:rows.length,sha256:createHash('sha256').update(rows.map(r=>r.data).join('\n')).digest('hex')};
    }
    return result;
}
const started=Date.now();
try{
    // One PostgreSQL snapshot includes every schema, version table and artifact body.
    const snapshot=await inventory(before);
    const dump=execFileSync('docker',['exec','pact-dev-db','pg_dump','-U','pact','-d',sourceName,'--format=custom','--no-owner','--no-acl'],{maxBuffer:256*1024*1024});
    execFileSync('docker',['exec','pact-dev-db','psql','-U','pact','-d','postgres','-v','ON_ERROR_STOP=1','-c',`CREATE DATABASE ${restoreName};`]);
    execFileSync('docker',['exec','-i','pact-dev-db','pg_restore','-U','pact','-d',restoreName,'--no-owner','--no-acl','--exit-on-error'],{input:dump,maxBuffer:10*1024*1024});
    const restoredURL=new URL(source);restoredURL.pathname='/'+restoreName;
    const after=new pg.Pool({connectionString:restoredURL.toString()});
    try{
        const restored=await inventory(after);
        const differences=Object.keys(snapshot).filter(table=>JSON.stringify(snapshot[table])!==JSON.stringify(restored[table]));
        console.log(JSON.stringify({source:sourceName,restored:restoreName,tables:Object.keys(snapshot).length,elapsedSeconds:(Date.now()-started)/1000,differences,jobsEnabled:false,externalEffectsEnabled:false,scope:'Synthetic local database; no customer migration or hosted RPO validation'},null,2));
        if(differences.length)process.exitCode=1;
    }finally{await after.end();}
}finally{await before.end();}
