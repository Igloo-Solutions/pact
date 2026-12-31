import { createBoard,createTask } from "../src/modules/tasks/service";
import { sessionPrincipalFromRole } from "../src/lib/security";
import { database } from "../src/modules/db";
import { createUser, getUser } from "../src/modules/accounts/service";
const uri=new URL(process.env.DATABASE_URL??"");
if(!["localhost","127.0.0.1"].includes(uri.hostname)||!(uri.pathname==='/pact_dev'||uri.pathname.endsWith('_test')))throw new Error("Synthetic fixture requires the isolated local PACT database");
if(process.env.PACT_SYNTHETIC_FIXTURE!=="true")throw new Error("Set PACT_SYNTHETIC_FIXTURE=true explicitly");
const password=process.env.PACT_FIXTURE_PASSWORD;
if(!password||password.length<12)throw new Error("PACT_FIXTURE_PASSWORD of at least 12 characters is required");
const users=[];
for(const role of ["admin","editor","reader"] as const){
    const email=`${role}@synthetic.invalid`;
    const existingId=(await database().query("SELECT id FROM users WHERE email=$1",[email])).rows[0]?.id;
    users.push(existingId?(await getUser(existingId))!:await createUser({email,password,role}));
}
const actor=sessionPrincipalFromRole(users[0]);
const board=await createBoard(actor,{key:"DEMO",name:"Synthetic demonstration",timezone:"America/New_York",idempotencyKey:"synthetic-board-v1"});
for(const [title,statusId,type,priorityId] of [["Verify private access","in-progress","bug","high"],["Review proposed requirements","in-review","feature","normal"],["Plan the next release","todo","to-do","normal"]])await createTask(actor,{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:`synthetic-${title}`,patch:{title,statusId,type,priorityId,assigneeId:String(users[1].id),description:"Synthetic demonstration task. This is not customer data or an approved requirement."}});
console.log("Synthetic users and demonstration board ready");
await database().end();process.exit(0);
