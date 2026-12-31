import { z } from "zod";
import { fail, receipt, transaction } from "../db";
import { actorId, authorize, type Actor } from "../identity";
import { delegation } from "../milestones/service";
import { callerRefs, isEligible, liveOffer, offerLabel, terminal } from "./availability";
import { event, getBoard, type Task } from "./service";

export const takeInput=z.object({boardId:z.string().uuid(),taskId:z.string().uuid(),idempotencyKey:z.string().min(1).max(200)}).strict();
export const releaseInput=takeInput.extend({expectedVersion:z.number().int().positive()});
export const takeTask=(actor:Actor,input:unknown)=>changeHolder(actor,takeInput.parse(input));
export const releaseTask=(actor:Actor,input:unknown)=>changeHolder(actor,releaseInput.parse(input));

/** Take compares ownership under the row lock, so a concurrent unrelated edit need not be retried. */
async function changeHolder(actor:Actor,args:z.infer<typeof takeInput>|z.infer<typeof releaseInput>) {
    const release="expectedVersion" in args;
    return transaction(async tx=>{
        const board=await getBoard(tx,actor,args.boardId,!release||!!actor.keyId,false,release);
        if(board.archived)fail("VALIDATION_ERROR","Restore the board before editing");
        return receipt(tx,actorId(actor),release?"tasks.release":"tasks.take",args.idempotencyKey,args,async()=>{
            const task:Task=(await tx.query("SELECT * FROM pact.tasks WHERE id=$1 AND board_id=$2 FOR UPDATE",[args.taskId,board.id])).rows[0];
            if(!task)fail("NOT_FOUND","Task not found");
            const holder=task.data.assigneeId,subject=actor.agentId??actor.userId!,pool=task.data.availableTo;
            if(release){
                // A holder can give their own work back. Other edits require normal board write access.
                if(!actor.keyId&&(!holder||!(await callerRefs(tx,actor,false)).has(holder)))await authorize(tx,actor,true,board.id);
                if(task.version!==args.expectedVersion)fail("VERSION_CONFLICT","Reload the task before giving it back",{current:task});
                if(task.archived||terminal(board.definition,task.data))fail("VALIDATION_ERROR","Reopen this task before giving it back");
                if(!await liveOffer(tx,pool??[],true))fail("VALIDATION_ERROR","No active recipients remain. Assign this task or change the offer.");
                if(!holder)return task;
            }else{
                if(task.archived||terminal(board.definition,task.data))fail("VALIDATION_ERROR","Reopen this task before taking it");
                if(holder===subject)return task;
                if(holder){
                    const who=(await tx.query("SELECT coalesce('@'||handle,nullif(trim(display_name),'')) AS name FROM users WHERE id::text=$1 UNION ALL SELECT '@'||handle FROM pact.agents WHERE id::text=$1",[holder])).rows[0];
                    fail("VERSION_CONFLICT",`${task.task_key} was taken by ${who?.name??holder}`,{current:task});
                }
                if(!isEligible(await callerRefs(tx,actor),pool))fail("FORBIDDEN",`${task.task_key} is ${pool?.length?'available to '+await offerLabel(tx,pool):'not available'}. Assign directly with tasks.update patch.assigneeId.`);
            }
            const data={...task.data,assigneeId:release?null:subject,updatedBy:actorId(actor)};
            const result=(await tx.query("UPDATE pact.tasks SET data=$1,version=version+1,updated_at=now() WHERE id=$2 RETURNING *",[JSON.stringify(data),task.id])).rows[0];
            await event(tx,actor,board.id,task.id,"tasks.update",{before:task.data,after:data,archived:task.archived,version:result.version,...(release?{release:true}:{take:true}),...delegation(actor)});
            return result;
        });
    });
}
