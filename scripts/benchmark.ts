import { performance } from "node:perf_hooks";
import { database,id } from "../src/modules/db";
import { createBoard,configureBoard } from "../src/modules/tasks/service";
import { sessionPrincipalFromRole } from "../src/lib/security";
import { newTask } from "../src/modules/tasks/contracts";
import { createApiKeyMaterial } from "../src/lib/credentials";
const uri=new URL(process.env.DATABASE_URL??"");
if(!["localhost","127.0.0.1"].includes(uri.hostname)||uri.pathname!=="/pact_dev")throw new Error("Benchmark requires isolated local pact_dev");
const db=database();
try{
    const user=(await db.query("SELECT id,role FROM users WHERE email='admin@synthetic.invalid'")).rows[0];
    if(!user)throw new Error("Create synthetic fixtures first");
    const actor=sessionPrincipalFromRole(user);
    let board=await createBoard(actor,{key:`B${id().replaceAll("-","").slice(0,10).toUpperCase()}`,name:"Synthetic load benchmark",timezone:"America/New_York",idempotencyKey:id()});
    const fields=Array.from({length:50},(_,i)=>({id:`field${i}`,label:`Synthetic field ${i}`,type:"number" as const,required:false,retired:false,options:[]}));
    board=await configureBoard(actor,{boardId:board.id,expectedSchemaVersion:1,definition:{...board.definition,fields},idempotencyKey:id()});
    const data={...newTask(),customValues:Object.fromEntries(fields.map((f,i)=>[f.id,i]))};
    await db.query("INSERT INTO pact.tasks(id,board_id,data) SELECT gen_random_uuid(),$1,$2::jsonb||jsonb_build_object('title','Synthetic load task '||i) FROM generate_series(1,10000) i",[board.id,JSON.stringify(data)]);
    const tasks=(await db.query("SELECT id,version FROM pact.tasks WHERE board_id=$1 ORDER BY id LIMIT 25",[board.id])).rows;
    const keys=[];
    for(let i=0;i<25;i++){
        const key=createApiKeyMaterial(process.env.API_KEY_PEPPER!);
        const row=(await db.query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,board_ids) VALUES('Synthetic benchmark',$1,$2,$3,$4) RETURNING id",[key.keyId,key.secretHash,user.id,JSON.stringify([board.id])])).rows[0];
        await db.query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES(1,$1,'tasks:read'),(2,$1,'tasks:write')",[row.id]);keys.push(key);
    }
    const lists:number[]=[],writes:number[]=[];
    try{
        for(let round=0;round<5;round++)await Promise.all(keys.map(async(key,index)=>{
            const call=async(operation:string,input:unknown,samples:number[])=>{
                const start=performance.now();const response=await fetch("http://localhost:4322/api/pact",{method:"POST",headers:{Authorization:`Bearer ${key.token}`,"Content-Type":"application/json"},body:JSON.stringify({operation,input})});
                const result=await response.json();if(!response.ok)throw new Error(`Benchmark operation failed: ${result.error?.code}`);samples.push(performance.now()-start);return result.data;
            };
            await call("tasks.list",{boardId:board.id,query:{limit:50,filters:[{field:"custom:field10",op:"after",value:5}],sorts:[{field:"priorityId",direction:"asc"}]}},lists);
            const task=tasks[index];const updated=await call("tasks.update",{boardId:board.id,taskId:task.id,expectedVersion:task.version,schemaVersion:board.schema_version,idempotencyKey:id(),patch:{title:`Synthetic load edited ${index} round ${round}`}},writes);task.version=updated.version;
        }));
        const p95=(values:number[])=>Math.round([...values].sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1]);
        const report={dataset:10000,customFields:50,concurrentClients:25,samplesPerOperation:lists.length,listP95ms:p95(lists),mutationP95ms:p95(writes),environment:"Local Next.js development HTTP server and PostgreSQL 17 Docker; synthetic data",passesServiceTargets:p95(lists)<1000&&p95(writes)<750};
        console.log(JSON.stringify(report,null,2));if(!report.passesServiceTargets)process.exitCode=1;
    }finally{await db.query("UPDATE api_keys SET revoked_at=now() WHERE key_id=ANY($1::text[])",[keys.map(k=>k.keyId)]);}
}finally{await db.end();}
