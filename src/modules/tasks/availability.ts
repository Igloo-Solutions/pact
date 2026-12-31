import { fail, type Transaction } from "../db";
import type { Actor } from "../identity";
import type { Definition, TaskData } from "./contracts";
import type { Task } from "./service";

/** A preview uses the target's eligibility without inheriting the reader's key scopes.
 * Agent assignments stay personal, but offers use the same pool as a sponsored key. */
export async function memberRefs(tx: Transaction, forMember: string) {
    const member = (await tx.query(`SELECT u.id::text AS "userId", a.id AS "agentId"
        FROM users u LEFT JOIN pact.agents a ON a.sponsor_user_id=u.id::text AND a.id::text=$1 AND NOT a.disabled
        WHERE NOT coalesce(u.disabled,false) AND (u.id::text=$1 OR a.id IS NOT NULL)`, [forMember])).rows[0];
    if (!member) return fail("VALIDATION_ERROR", "Unknown or disabled forMember");
    return callerRefs(tx, member);
}

/** A key can pick up its sponsor's offers, including those made to another of their agents. */
export async function callerRefs(tx:Transaction,actor:Pick<Actor,"userId"|"agentId"|"keyId">,requireWrite=true) {
    if(requireWrite&&!(await tx.query(`SELECT 1 FROM users u WHERE u.id::text=$1 AND u.role IN ('admin','editor','contributor')
        AND ($2::text IS NULL OR EXISTS (SELECT FROM api_keys k JOIN api_keys_scopes s ON s.parent_id=k.id WHERE k.key_id=$2 AND s.value='tasks:write'))`,[actor.userId,actor.keyId])).rowCount)return new Set<string>();
    const rows=await tx.query(`WITH principals AS (
        SELECT id::text AS ref FROM users WHERE id::text=$1 AND NOT COALESCE(disabled,false)
        UNION SELECT id::text FROM pact.agents WHERE NOT disabled AND (sponsor_user_id::text=$1 OR id=$2)
    ) SELECT ref FROM principals UNION SELECT 'team:'||t.id FROM pact.teams t
        JOIN pact.team_members m ON m.team_id=t.id JOIN principals p ON p.ref=m.member_id WHERE NOT t.archived`,[actor.userId,actor.agentId]);
    return new Set<string>(rows.rows.map(row=>row.ref));
}
export const isEligible=(refs:Set<string>,availableTo?:string[]|null)=>!!availableTo?.some(ref=>refs.has(ref));
/** Callers also filter on their board's non-terminal statuses. */
export const availableSQL=(param:string)=>`NOT t.archived AND t.assignee_id IS NULL AND (t.data->'availableTo') ?| ${param}::text[]`;
export const terminal=(definition:Definition,data:TaskData)=>definition.statuses.some(s=>s.id===data.statusId&&["done","canceled"].includes(s.category));
export const canTake=(definition:Definition,task:Task,refs:Set<string>)=>!task.archived&&!task.data.assigneeId&&!terminal(definition,task.data)&&isEligible(refs,task.data.availableTo);

export type OfferName={ref:string;kind:"person"|"agent"|"team";name:string};
export async function offerNames(tx:Transaction,refs?:string[]|null):Promise<OfferName[]> {
    if(!refs?.length)return [];
    const rows=await tx.query<OfferName>(`SELECT id::text AS ref,'person' AS kind,COALESCE(NULLIF(trim(display_name),''),'@'||handle,split_part(email,'@',1)) AS name FROM users WHERE id::text=ANY($1)
        UNION ALL SELECT id::text,'agent',name FROM pact.agents WHERE id::text=ANY($1)
        UNION ALL SELECT 'team:'||id,'team',name FROM pact.teams WHERE 'team:'||id=ANY($1)`,[refs]);
    return rows.rows;
}
export const offerLabel=async(tx:Transaction,refs?:string[]|null)=>new Intl.ListFormat("en").format((await offerNames(tx,refs)).map(r=>r.name));

/** Resolve the whole edit in one query. Retired entries may stay in place, but cannot be added. */
export async function resolveRefs(tx:Transaction,written:string[],previous:string[]=[],teams=true,dropInactive=false) {
    const added=written.filter(ref=>!previous.includes(ref)).map(ref=>ref.toLowerCase());
    if(!added.length)return [...new Set(written)].sort();
    const matches=new Map<string,string>();
    if(teams){
        // Hold the team through commit so a concurrent archive sees the newly offered task.
        const rows=await tx.query(`SELECT id,handle FROM pact.teams WHERE NOT archived AND
            ('team:'||id=ANY($1) OR 'team:'||handle=ANY($1) OR '@'||handle=ANY($1)) ORDER BY id FOR SHARE`,[added]);
        for(const {id,handle} of rows.rows)for(const key of ['team:'+id,'team:'+handle,'@'+handle])matches.set(key,'team:'+id);
    }
    const rows=await tx.query(`SELECT id::text,handle FROM users WHERE NOT COALESCE(disabled,false) AND (id::text=ANY($1) OR '@'||handle=ANY($1))
        UNION ALL SELECT id::text,handle FROM pact.agents WHERE NOT disabled AND (id::text=ANY($1) OR '@'||handle=ANY($1))`,[added]);
    for(const {id,handle} of rows.rows){matches.set(id,id);if(handle)matches.set('@'+handle,id);}
    const resolved=written.flatMap(ref=>{
        if(previous.includes(ref))return [ref];
        const match=matches.get(ref.toLowerCase());
        if(match)return [match];
        if(dropInactive)return [];
        return fail("VALIDATION_ERROR",`Unknown or inactive ${teams?"member, agent or team":"member or agent"}: ${ref}`);
    });
    return [...new Set(resolved)].sort();
}

/** Saved templates use stable IDs. Losing an audience must not lose the incoming work. */
export async function refreshTemplateOffer(tx:Transaction,patch:TaskData) {
    if(!patch.availableTo?.length)return;
    patch.availableTo=await resolveRefs(tx,patch.availableTo,[],true,true);
    if(!patch.availableTo.length&&!patch.assigneeId)return "Created unassigned because all offer recipients are inactive or archived.";
}

/** A review has its own audience. Explicit offers win, even on a change of stage. */
export function applyOffer(definition:Definition,data:TaskData,patch:TaskData,previous?:TaskData) {
    const review=(status?:string)=>definition.statuses.some(s=>s.id===status&&s.category==="review");
    if(patch.availableTo!==undefined){
        if(data.availableTo?.length&&patch.assigneeId===undefined&&(review(previous?.statusId)!==review(data.statusId)||data.availableTo.some(ref=>!previous?.availableTo?.includes(ref))))data.assigneeId=null;
    }else if(previous&&review(previous.statusId)!==review(data.statusId))data.availableTo=[];
}

// One definition for release, archive, the Unassigned filter and the board controls.
export const liveOfferSQL=(pool:string,exclude="NULL::text")=>`EXISTS (
    SELECT FROM jsonb_array_elements_text(NULLIF(${pool},'null'::jsonb)) AS offer(ref)
    CROSS JOIN LATERAL (
        SELECT offer.ref AS member_id
        UNION ALL SELECT m.member_id FROM pact.teams team JOIN pact.team_members m ON m.team_id=team.id
        WHERE NOT team.archived AND 'team:'||team.id=offer.ref
    ) recipient
    WHERE offer.ref IS DISTINCT FROM ${exclude} AND (
        EXISTS (SELECT FROM users u WHERE u.id::text=recipient.member_id AND NOT COALESCE(u.disabled,false))
        OR EXISTS (SELECT FROM pact.agents a WHERE a.id::text=recipient.member_id AND NOT a.disabled))
)`;

export async function liveOffer(tx:Transaction,pool:string[],lock=false):Promise<boolean> {
    if(!pool.length)return false;
    if(lock)await tx.query("SELECT id FROM pact.teams WHERE 'team:'||id=ANY($1) ORDER BY id FOR SHARE",[pool]);
    return (await tx.query(`SELECT ${liveOfferSQL("$1::jsonb")} AS live`,[JSON.stringify(pool)])).rows[0].live;
}
