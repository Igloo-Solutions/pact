import { z } from "zod";
import { fail, id, receipt, transaction, type Transaction } from "./db";
import { handleSchema, handleTaken } from "./handles";
import { actorId, authorize, keyBoardIds, type Actor } from "./identity";
import { event } from "./tasks/service";
import { liveOfferSQL, resolveRefs } from "./tasks/availability";

export type Team={id:string;handle:string;name:string;description:string;archived:boolean;version:number;members:{id:string;kind:"person"|"agent";name:string;handle:string}[]};
export const listTeamsInput=z.object({includeArchived:z.boolean().optional()}).strict();
export const saveTeamInput=z.object({
    teamId:z.string().uuid().optional(),expectedVersion:z.number().int().positive().optional(),
    handle:handleSchema,name:z.string().trim().min(1).max(100),description:z.string().trim().max(4000).optional(),
    members:z.array(z.string().trim().min(1).max(200)),archived:z.boolean().optional(),idempotencyKey:z.string().min(1).max(200),
}).strict();

export async function readTeams(tx:Pick<Transaction,"query">,includeArchived:boolean,teamId?:string) {
    return (await tx.query<Team>(`SELECT t.id,t.handle,t.name,t.description,t.archived,t.version,
        COALESCE(jsonb_agg(jsonb_build_object('id',m.member_id,'kind',CASE WHEN a.id IS NULL THEN 'person' ELSE 'agent' END,
            'name',coalesce(a.name,nullif(trim(u.display_name),''),u.handle,m.member_id),'handle',coalesce(a.handle,u.handle))
            ORDER BY m.member_id) FILTER(WHERE m.member_id IS NOT NULL),'[]') AS members
        FROM pact.teams t LEFT JOIN pact.team_members m ON m.team_id=t.id
        LEFT JOIN users u ON u.id::text=m.member_id LEFT JOIN pact.agents a ON a.id::text=m.member_id
        WHERE ($1 OR NOT t.archived) AND ($2::uuid IS NULL OR t.id=$2) GROUP BY t.id ORDER BY t.name,t.handle`,[includeArchived,teamId])).rows;
}
export async function listTeams(actor:Actor,input:unknown) {
    const args=listTeamsInput.parse(input??{});
    return transaction(async tx=>{
        await authorize(tx,actor);
        return readTeams(tx,!!args.includeArchived);
    });
}
export async function saveTeam(actor:Actor,input:unknown) {
    const args=saveTeamInput.parse(input);
    return transaction(async tx=>{
        // A key acts as its sponsor: an administrator-sponsored key with tasks:write manages teams, no extra grant.
        await authorize(tx,actor,true,undefined,true,"tasks","tasks:write");
        return receipt(tx,actorId(actor),"teams.save",args.idempotencyKey,args,async()=>{
            const teamId=args.teamId??id();
            // Serialize archive decisions across different teams sharing the same pool.
            if(args.archived)await tx.query("SELECT pg_advisory_xact_lock(hashtext('pact.team.archive'))");
            if(args.teamId)await tx.query("SELECT id FROM pact.teams WHERE id=$1 FOR UPDATE",[teamId]);
            const before=args.teamId?(await readTeams(tx,true,teamId))[0]:null;
            if(args.teamId&&!before)fail("NOT_FOUND","Team not found");
            if(before&&before.version!==args.expectedVersion)fail("VERSION_CONFLICT","Reload the team before saving",{current:before});
            if(await handleTaken(args.handle,{teamId},tx))fail("VALIDATION_ERROR","A member, agent or team already uses that handle");
            const members=await resolveRefs(tx,args.members,before?.members.map(m=>m.id),false);
            if(args.archived&&before&&!before.archived){
                const blockers=(await tx.query(`SELECT task_key,t.board_id FROM pact.tasks t JOIN pact.boards b ON b.id=t.board_id
                    WHERE NOT b.archived AND NOT t.archived AND t.assignee_id IS NULL AND (t.data->'availableTo') ? $1::text
                    AND NOT ${liveOfferSQL("t.data->'availableTo'","$1::text")}
                    AND NOT EXISTS (SELECT FROM jsonb_array_elements(b.definition->'statuses') s
                        WHERE s->>'id'=t.status_id AND s->>'category' IN ('done','canceled')) ORDER BY task_key`,['team:'+before.id])).rows;
                if(blockers.length){
                    const boards=actor.keyId?await keyBoardIds(tx,actor.keyId):null;
                    const keys=blockers.filter(r=>!boards||boards.includes(r.board_id)).map(r=>r.task_key);
                    const hidden=blockers.length-keys.length;
                    const labels=hidden?[...keys,hidden+" on other boards"]:keys;
                    fail("VALIDATION_ERROR",`Assign or offer these tasks elsewhere first: ${labels.join(", ")}`,{keys,hidden});
                }
            }
            const values=[teamId,args.handle,args.name,args.description??before?.description??"",args.archived??before?.archived??false];
            if(before)await tx.query("UPDATE pact.teams SET handle=$2,name=$3,description=$4,archived=$5,version=version+1,updated_at=now() WHERE id=$1",values);
            else await tx.query("INSERT INTO pact.teams(id,handle,name,description,archived,created_by) VALUES($1,$2,$3,$4,$5,$6)",[...values,actorId(actor)]);
            await tx.query("DELETE FROM pact.team_members WHERE team_id=$1 AND NOT(member_id=ANY($2))",[teamId,members]);
            await tx.query("INSERT INTO pact.team_members(team_id,member_id,added_by) SELECT $1,unnest($2::text[]),$3 ON CONFLICT DO NOTHING",[teamId,members,actorId(actor)]);
            const after=(await readTeams(tx,true,teamId))[0];
            await event(tx,actor,null,null,"teams.save",{before,after});
            return after;
        });
    });
}
