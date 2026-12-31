import { availableSQL, liveOfferSQL } from "./availability";
import { Temporal } from "@js-temporal/polyfill";
import { fail } from "../db";
import { type Board,filterInstant,filterKeys,timestampFields,validateQuery } from "./service";
import type { TaskQuery } from "./contracts";
import { effectiveMilestoneSQL } from "../milestones/service";
/** The name a person, agent or audit actor goes by. A bare ID is an assignee; user:, key: and agent: prefixes are creators. */
const actorName=(value:string)=>`COALESCE(
    (SELECT COALESCE(NULLIF(u.display_name,''),u.handle,u.email) FROM public.users u WHERE u.id::text=regexp_replace(${value},'^(user:|key:[^:]*:)','')),
    (SELECT a.handle FROM pact.agents a WHERE a.id::text=regexp_replace(${value},'^agent:','')),
    ${value})`;
export function taskQuerySQL(board:Board,args:TaskQuery,subject:string,refs=new Set<string>()){
    validateQuery(board,args);
    const params:unknown[]=[board.id,args.archived];const bind=(v:unknown)=>{params.push(v);return `$${params.length}`;};
    const fieldJSON=(field:string)=>field==="id"?"to_jsonb(t.id::text)":field.startsWith("custom:")?`t.data->'customValues'->${bind(field.slice(7))}::text`:`t.data->${bind(field)}::text`;
    const fieldText=(field:string)=>`(${fieldJSON(field)} #>> '{}')`;
    const clauses=["t.board_id=$1","t.archived=$2"];
    const closed=board.definition.statuses.filter(s=>["done","canceled"].includes(s.category)).map(s=>s.id);
    // A task still holds work up while it is neither archived nor in a done or canceled status. The same test
    // decides what counts on both sides of a link: an open blocker, and an open task being blocked.
    const open=(alias:string)=>`NOT ${alias}.archived AND NOT (${alias}.status_id=ANY(${bind(closed)}::text[]))`;
    // A closed or archived task holds nothing up any more, whatever still names it, so only open work on both sides counts.
    const blocked=()=>`FROM pact.task_blockers b JOIN pact.tasks x ON x.id=b.task_id WHERE b.blocker_id=t.id AND ${open("t")} AND ${open("x")}`;
    if(args.search)clauses.push(`strpos(lower(COALESCE(t.title,'')||' '||COALESCE(t.data->>'description','')),lower(${bind(args.search)}))>0`);
    for(const f of args.filters){
        // Decisions live in their own table. "empty" is work nothing is waiting on; "in" and "eq" take decision
        // keys or IDs. Blocking links are what a board means by blocked, so a link kept only for reading is not a match.
        // A task's milestone is its own or, for a subtask, its parent's. eq and in take milestone keys (M1) or IDs;
        // empty is work in no milestone, the Triage queue's unplaced work.
        if(f.field==="milestone"){
            const effective=effectiveMilestoneSQL();
            if(f.op==="empty"){clauses.push(`${effective} IS NULL`);continue;}
            const refs=f.op==="in"?f.value:f.op==="eq"?[f.value]:null;
            if(refs===null)fail("VALIDATION_ERROR","Milestone filter supports eq, in and empty");
            if(!Array.isArray(refs)||!refs.length||refs.length>50||refs.some(r=>typeof r!=="string"))fail("VALIDATION_ERROR","Milestone filter needs a milestone key such as M1, or an array of at most 50 keys or IDs");
            const names=(refs as string[]).map(r=>r.trim());
            clauses.push(`${effective} IN (SELECT m.id FROM pact.milestones m WHERE upper(m.key)=ANY(${bind(names.map(n=>n.toUpperCase()))}::text[]) OR m.id::text=ANY(${bind(names)}::text[]))`);
            continue;
        }
        if(f.field==="decisions"){
            const refs=f.op==="in"?f.value:f.op==="eq"?[f.value]:null;
            if(refs!==null&&(!Array.isArray(refs)||refs.length>100))fail("VALIDATION_ERROR","Decision filter needs a key or an array of at most 100 keys");
            const named=refs===null?"":` AND (upper(p.decision_key)=ANY(${bind((refs as unknown[]).map(v=>String(v).trim().toUpperCase()))}::text[]) OR p.id::text=ANY(${bind((refs as unknown[]).map(v=>String(v).trim()))}::text[]))`;
            const exists=`EXISTS (SELECT 1 FROM pact.task_decisions d JOIN pact.proposals p ON p.id=d.proposal_id WHERE d.task_id=t.id AND d.blocking${named})`;
            if(f.op==="empty")clauses.push(`NOT ${exists}`);
            else if(f.op==="in"||f.op==="eq")clauses.push(exists);
            else fail("VALIDATION_ERROR","Decisions filter supports eq, in and empty");
            continue;
        }
        // blockedBy in names blockers by key or ID and matches any link to them. blockedBy empty is work no open
        // task holds up, and blocks empty is work that holds no open task up. Either empty takes value false to
        // mean the opposite, since a filter has no separate not-empty operator.
        if(f.field==="blockedBy"||f.field==="blocks"){
            const negate=f.value===false||f.value==="false";
            if(f.op==="empty"){
                const exists=f.field==="blocks"?`EXISTS (SELECT 1 ${blocked()})`:`EXISTS (SELECT 1 FROM pact.task_blockers b JOIN pact.tasks x ON x.id=b.blocker_id WHERE b.task_id=t.id AND ${open("x")})`;
                clauses.push(negate?exists:`NOT ${exists}`);
            }else if(f.field==="blockedBy"&&(f.op==="in"||f.op==="eq")){
                const refs=f.op==="in"?f.value:[f.value];
                if(!Array.isArray(refs)||refs.length>100)fail("VALIDATION_ERROR","blockedBy filter needs a task key or an array of at most 100 keys or IDs");
                const named=(refs as unknown[]).map(v=>String(v).trim());
                clauses.push(`EXISTS (SELECT 1 FROM pact.task_blockers b JOIN pact.tasks x ON x.id=b.blocker_id WHERE b.task_id=t.id AND (upper(x.task_key)=ANY(${bind(named.map(v=>v.toUpperCase()))}::text[]) OR x.id::text=ANY(${bind(named)}::text[])))`);
            }else fail("VALIDATION_ERROR",f.field==="blocks"?"blocks filter supports empty, with value false for tasks that block open work":"blockedBy filter supports eq, in and empty");
            continue;
        }
        // Row fields: the key names a known set of tasks, by key or ID, and the row timestamps bound what changed.
        if(f.field==="key"){
            const refs=filterKeys(f.value,f.op);
            clauses.push(`(upper(t.task_key)=ANY(${bind(refs.map(v=>v.toUpperCase()))}::text[]) OR t.id::text=ANY(${bind(refs.map(v=>v.toLowerCase()))}::text[]))`);
            continue;
        }
        if(timestampFields.includes(f.field)){
            clauses.push(`t.${f.field==="createdAt"?"created_at":"updated_at"} ${f.op==="before"?"<":">"} ${bind(filterInstant(f.value))}::timestamptz`);
            continue;
        }
        const expression=fieldJSON(f.field);
        switch(f.op){
            case "eq":clauses.push(`COALESCE(${expression},'null'::jsonb) = ${bind(JSON.stringify(f.value??null))}::jsonb`);break;
            case "in":{
                if(!Array.isArray(f.value)||f.value.length>100)fail("VALIDATION_ERROR","Choice filter needs an array of at most 100 values");
                const choices=f.value.map(value=>`(${expression} = ${bind(JSON.stringify(value))}::jsonb OR (jsonb_typeof(${expression})='array' AND ${expression} @> ${bind(JSON.stringify([value]))}::jsonb))`);
                clauses.push(choices.length?`(${choices.join(" OR ")})`:"false");break;
            }
            case "empty":clauses.push(`(${expression} IS NULL OR ${expression} IN ('null'::jsonb,'""'::jsonb,'[]'::jsonb))`);break;
            case "contains":clauses.push(`strpos(lower(COALESCE(${expression} #>> '{}','')),lower(${bind(String(f.value??""))}))>0`);break;
            case "before":case "after":{
                const custom=board.definition.fields.find(field=>`custom:${field.id}`===f.field);
                const numeric=custom?.type==="number";
                if(numeric&&typeof f.value!=="number")fail("VALIDATION_ERROR","Number filters require a numeric value");
                clauses.push(`(${expression} #>> '{}')${numeric?"::numeric":""} ${f.op==="before"?"<":">"} ${bind(f.value)}${numeric?"::numeric":"::text"}`);break;
            }
        }
    }
    const today=Temporal.Now.zonedDateTimeISO(board.timezone).toPlainDate();
    if(["week","overdue","review","my-open","available"].includes(args.view)){
        const terminal=board.definition.statuses.filter(s=>["done","canceled"].includes(s.category)).map(s=>s.id);
        clauses.push(`NOT (t.status_id=ANY(${bind(terminal)}::text[]))`);
    }
    switch(args.view){
        case "my":case "my-open":clauses.push(`t.assignee_id=${bind(subject)}`);break;
        case "bugs":clauses.push("t.data->>'type'='bug'");break;
        case "requests":clauses.push("t.data->>'type'='request'");break;
        case "available":clauses.push(availableSQL(bind([...refs])));break;
        case "unassigned":clauses.push(`t.assignee_id IS NULL AND NOT ${liveOfferSQL("t.data->'availableTo'")}`);break;
        case "overdue":clauses.push(`t.due_date<${bind(today.toString())}`);break;
        case "review":clauses.push(`t.data->>'reviewOn'<=${bind(today.toString())}`);break;
        case "week":clauses.push(`t.due_date BETWEEN ${bind(today.subtract({days:today.dayOfWeek-1}).toString())} AND ${bind(today.add({days:7-today.dayOfWeek}).toString())}`);break;
    }
    // Every column sorts by what the board shows: a key by its number, a choice by the board's option order,
    // and a person or an actor by the name on screen rather than the ID behind it.
    const sort=args.sorts.map(s=>{
        const direction=s.direction==="asc"?"ASC":"DESC";
        if(s.field==="key")return `t.task_number ${direction}`;
        // What a task holds up: how many open tasks, or the most urgent of them by the board's priority order,
        // ranked the way priorityId ranks. A task that blocks nothing sorts last either way.
        if(s.field==="blocks")return `NULLIF((SELECT count(*) ${blocked()}),0) ${direction} NULLS LAST`;
        if(s.field==="blocksPriority")return `(SELECT max(array_position(${bind(board.definition.priorities.map(o=>o.id))}::text[],x.data->>'priorityId')) ${blocked()}) ${direction} NULLS LAST`;
        if(timestampFields.includes(s.field))return `t.${s.field==="createdAt"?"created_at":"updated_at"} ${direction}`;
        const custom=board.definition.fields.find(f=>`custom:${f.id}`===s.field);
        const options=s.field==="priorityId"?board.definition.priorities:s.field==="statusId"?board.definition.statuses:s.field==="type"?board.definition.types:custom?.type==="single-select"?custom.options:undefined;
        const expression=options?`array_position(${bind(options.map(o=>o.id))}::text[],${fieldText(s.field)})`
            :s.field==="assigneeId"||s.field==="createdBy"||custom?.type==="person"?`lower(${actorName(fieldText(s.field))})`
            :s.field==="title"||custom?.type==="text"||custom?.type==="long-text"||custom?.type==="url"?`lower(${fieldText(s.field)})`
            :`${fieldText(s.field)}${custom?.type==="number"?"::numeric":custom?.type==="checkbox"?"::boolean":""}`;
        return `${expression} ${direction} NULLS LAST`;
    });
    return {where:clauses.join(" AND "),order:[...sort,...(args.sorts.some(s=>s.field==="key")?[]:["t.task_number ASC"])].join(","),params};
}
