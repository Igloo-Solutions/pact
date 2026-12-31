import { refreshTemplateOffer } from "../modules/tasks/availability";
import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import { date, taskPatch } from "../modules/tasks/contracts";
import { transaction, fail, id, receipt, stable } from "../modules/db";
import { authorize, actorId, type Actor } from "../modules/identity";
import { getBoard, createTaskTx, event, validateTask } from "../modules/tasks/service";
import { newTask } from "../modules/tasks/contracts";
import { startingOptions } from "../modules/tasks/starting-options";

export const scheduleDefinition=z.object({frequency:z.enum(["daily","weekly"]),interval:z.number().int().min(1).max(365),weekdays:z.array(z.number().int().min(1).max(7)).min(1).max(7),startDate:date,time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),timezone:z.string().max(100),endDate:date.nullable(),count:z.number().int().positive().max(100000).nullable(),dueOffset:z.number().int().min(0).max(3650),owner:z.string().min(1)}).strict();
export type ScheduleDefinition=z.infer<typeof scheduleDefinition>;
export function occurrenceInstant(day:Temporal.PlainDate,definition:ScheduleDefinition) {
    let local=day.toPlainDateTime(definition.time);
    // A gap runs at the first valid local minute. A repeated hour uses the earlier instant.
    for(let minute=0;minute<180;minute++) {
        const instant=local.toZonedDateTime(definition.timezone,{disambiguation:"compatible"});
        if(instant.toPlainDateTime().equals(local))return instant.toInstant();
        local=local.add({minutes:1});
    }
    fail("VALIDATION_ERROR","Local schedule time has no valid instant within three hours");
}
export function dueOccurrences(definition:ScheduleDefinition,last:string|null,now:Temporal.Instant) {
    const start=Temporal.PlainDate.from(definition.startDate),today=now.toZonedDateTimeISO(definition.timezone).toPlainDate();
    let day=last?Temporal.Instant.from(last).toZonedDateTimeISO(definition.timezone).toPlainDate():start;
    if(Temporal.PlainDate.compare(day,start)<0)day=start;
    const lastInstant=last?Temporal.Instant.from(last):null;
    const due:Temporal.Instant[]=[];
    for(let i=0;Temporal.PlainDate.compare(day,today)<=0;i++,day=day.add({days:1})) {
        if(i>36600)fail("VALIDATION_ERROR","Schedule catch-up exceeds 100 years");
        if(definition.endDate && day.toString()>definition.endDate)break;
        const distance=start.until(day,{largestUnit:"days"}).days;
        const week=Math.floor((distance+start.dayOfWeek-1)/7);
        const matches=definition.frequency==="daily"?distance%definition.interval===0:week%definition.interval===0&&definition.weekdays.includes(day.dayOfWeek);
        if(!matches)continue;
        const instant=occurrenceInstant(day,definition);
        if(Temporal.Instant.compare(instant,now)<=0&&(!lastInstant||Temporal.Instant.compare(instant,lastInstant)>0))due.push(instant);
    }
    return due;
}
export const saveScheduleInput=z.object({boardId:z.string().uuid(),scheduleId:z.string().uuid().optional(),expectedVersion:z.number().int().positive().optional(),definition:scheduleDefinition,template:taskPatch,paused:z.boolean(),idempotencyKey:z.string()}).strict();
export const listSchedulesInput=z.object({boardId:z.string().uuid()}).strict();
export async function saveSchedule(actor:Actor,input:unknown) {
    const args=saveScheduleInput.parse(input);
    try {Temporal.Now.zonedDateTimeISO(args.definition.timezone);}catch{fail("VALIDATION_ERROR","Invalid timezone");}
    return transaction(async tx=>{
        await authorize(tx,actor,true,args.boardId,true,"tasks","tasks:write");
        const board=await getBoard(tx,actor,args.boardId,true);
        const data={...newTask(),...startingOptions(board.definition),...args.template};
        const previous=args.scheduleId?(await tx.query("SELECT * FROM pact.schedules WHERE id=$1 AND board_id=$2 FOR UPDATE",[args.scheduleId,board.id])).rows[0]:undefined;
        if(args.scheduleId&&!previous)fail("NOT_FOUND","Schedule not found");
        await validateTask(tx,board,data,previous?{availableTo:previous.template.availableTo}:undefined);
        await authorize(tx,{...actor,userId:args.definition.owner,keyId:undefined},true);
        return receipt(tx,actorId(actor),"schedules.save",args.idempotencyKey,args,async()=>{
            if(args.template.availableTo!==undefined)args.template.availableTo=data.availableTo;
            if(args.template.assigneeId)args.template.assigneeId=data.assigneeId;
            let result;
            if(args.scheduleId) {
                if(stable(previous.definition)!==stable(args.definition)||stable(previous.template)!==stable(args.template))await tx.query("UPDATE pact.schedules SET last_instant=now() WHERE id=$1",[args.scheduleId]);
                result=(await tx.query("UPDATE pact.schedules SET definition=$1,template=$2,paused=$3,version=version+1,error=NULL WHERE id=$4 AND board_id=$5 AND version=$6 RETURNING *",[JSON.stringify(args.definition),JSON.stringify(args.template),args.paused,args.scheduleId,board.id,args.expectedVersion])).rows[0];
                if(!result)fail("VERSION_CONFLICT","Schedule changed");
            } else result=(await tx.query("INSERT INTO pact.schedules(id,board_id,definition,template,paused) VALUES($1,$2,$3,$4,$5) RETURNING *",[id(),board.id,JSON.stringify(args.definition),JSON.stringify(args.template),args.paused])).rows[0];
            await event(tx,actor,board.id,null,"schedules.save",result);return result;
        });
    });
}
export async function listSchedules(actor:Actor,input:unknown) {
    const args=listSchedulesInput.parse(input);
    return transaction(async tx=>{await getBoard(tx,actor,args.boardId);return (await tx.query("SELECT * FROM pact.schedules WHERE board_id=$1 ORDER BY id",[args.boardId])).rows;});
}
export async function runSchedules(now=Temporal.Now.instant()) {
    if(process.env.PACT_JOBS_ENABLED!=="true")return {disabled:true};
    const pending=await transaction(async tx=>(await tx.query("SELECT id,board_id,version FROM pact.schedules WHERE NOT paused ORDER BY id")).rows);
    let created=0;
    for(const item of pending) {
        try {
            created+=await transaction(async tx=>{
                // The board lock always precedes the schedule lock, matching schema and archive operations.
                const board=(await tx.query("SELECT * FROM pact.boards WHERE id=$1 FOR UPDATE",[item.board_id])).rows[0];
                const schedule=(await tx.query("SELECT * FROM pact.schedules WHERE id=$1 FOR UPDATE",[item.id])).rows[0];
                if(!schedule||schedule.paused||board.archived)return 0;
                const definition=scheduleDefinition.parse(schedule.definition);
                const actor:Actor={userId:definition.owner,serviceId:`schedule:${schedule.id}`,role:"editor",scopes:[],sectionScopes:[]};
                await authorize(tx,actor,true);
                if(definition.count && schedule.generated>=definition.count)return 0;
                const due=dueOccurrences(definition,schedule.last_instant?new Date(schedule.last_instant).toISOString():null,now);
                if(!due.length)return 0;
                const instant=due[due.length-1];
                const existing=(await tx.query("SELECT 1 FROM pact.occurrences WHERE schedule_id=$1 AND instant=$2",[schedule.id,instant.toString()])).rowCount;
                if(existing)return 0;
                const patch={...schedule.template,dueDate:instant.toZonedDateTimeISO(definition.timezone).toPlainDate().add({days:definition.dueOffset}).toString()};
                const notice=await refreshTemplateOffer(tx,patch);
                const task=await createTaskTx(tx,actor,board,patch);
                await tx.query("INSERT INTO pact.occurrences(schedule_id,instant,schedule_version,task_id,skipped) VALUES($1,$2,$3,$4,$5)",[schedule.id,instant.toString(),schedule.version,task.id,JSON.stringify({count:due.length-1,from:due[0].toString(),to:due.length>1?due[due.length-2].toString():null})]);
                await tx.query("UPDATE pact.schedules SET last_instant=$1,generated=generated+1,error=$3 WHERE id=$2",[instant.toString(),schedule.id,notice??null]);return 1;
            });
        } catch {
            await transaction(async tx=>{await tx.query("UPDATE pact.schedules SET paused=true,error='Generation failed; verify member, fields and schedule before resuming' WHERE id=$1 AND version=$2",[item.id,item.version]);});
        }
    }
    return {created};
}
