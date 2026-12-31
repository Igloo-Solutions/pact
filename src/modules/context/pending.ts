import { z } from "zod";
import { transaction,id,receipt,fail } from "../db";
import { type Actor,actorId } from "../identity";
import { getBoard,updateTask,event } from "../tasks/service";
import { taskPatch } from "../tasks/contracts";
import { operationError } from "../operations";
import { canReadTaskContext } from "../visibility";
export const queueTaskInput=z.object({applicationId:z.string().uuid(),boardId:z.string().uuid(),taskId:z.string().uuid(),expectedVersion:z.number().int().positive(),schemaVersion:z.number().int().positive(),patch:taskPatch,idempotencyKey:z.string()}).strict();
export async function queueTaskAction(actor:Actor,input:unknown){
    const args=queueTaskInput.parse(input);
    return transaction(async tx=>{
        await getBoard(tx,actor,args.boardId,true);
        // A pending action is tied to a decision's application receipt, so queueing one names that decision.
        if(!canReadTaskContext(actor))fail("FORBIDDEN","Queueing work from an applied decision requires a documentation grant");
        if(!(await tx.query("SELECT 1 FROM pact.applications WHERE id=$1",[args.applicationId])).rowCount)fail("NOT_FOUND","Application receipt not found");
        if(!(await tx.query("SELECT 1 FROM pact.tasks WHERE id=$1 AND board_id=$2",[args.taskId,args.boardId])).rowCount)fail("NOT_FOUND","Task not found");
        return receipt(tx,actorId(actor),"context.queue_task",args.idempotencyKey,args,async()=>{
            const actionId=id();
            const taskInput={boardId:args.boardId,taskId:args.taskId,expectedVersion:args.expectedVersion,schemaVersion:args.schemaVersion,patch:args.patch,idempotencyKey:`context-action:${actionId}`};
            return (await tx.query("INSERT INTO pact.pending_actions(id,application_id,board_id,task_id,input,actor) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",[actionId,args.applicationId,args.boardId,args.taskId,JSON.stringify(taskInput),actorId(actor)])).rows[0];
        });
    });
}
export const retryTaskInput=z.object({actionId:z.string().uuid(),boardId:z.string().uuid()}).strict();
export async function retryTaskAction(actor:Actor,input:unknown){
    const args=retryTaskInput.parse(input);
    const action=await transaction(async tx=>{
        await getBoard(tx,actor,args.boardId,true);
        const action=(await tx.query("SELECT * FROM pact.pending_actions WHERE id=$1 AND board_id=$2 AND actor=$3",[args.actionId,args.boardId,actorId(actor)])).rows[0];
        if(!action)fail("NOT_FOUND","Pending action not found");return action;
    });
    if(action.state==="done")return {id:action.id,state:action.state,result:action.result};
    let result,state;
    try{result=await updateTask(actor,action.input);state="done";}catch(error){result={error:operationError(error)};state="pending";}
    await transaction(async tx=>{await tx.query("UPDATE pact.pending_actions SET result=$1,state=$2 WHERE id=$3 AND state<>'done' AND input->>'idempotencyKey'=$4",[JSON.stringify(result),state,action.id,action.input.idempotencyKey]);});
    return {id:action.id,state,result};
}
export const rebaseTaskInput=z.object({actionId:z.string().uuid(),boardId:z.string().uuid(),expectedInputKey:z.string().min(1).max(200),expectedVersion:z.number().int().positive(),schemaVersion:z.number().int().positive(),idempotencyKey:z.string()}).strict();
export async function rebaseTaskAction(actor:Actor,input:unknown){
    const args=rebaseTaskInput.parse(input);
    return transaction(async tx=>{
        const board=await getBoard(tx,actor,args.boardId,true);
        return receipt(tx,actorId(actor),"context.rebase_task",args.idempotencyKey,args,async()=>{
            const action=(await tx.query("SELECT * FROM pact.pending_actions WHERE id=$1 AND board_id=$2 AND actor=$3 FOR UPDATE",[args.actionId,args.boardId,actorId(actor)])).rows[0];
            if(!action)fail("NOT_FOUND","Pending action not found");
            if(action.state==="done")return action;
            if(action.input.idempotencyKey!==args.expectedInputKey)fail("VERSION_CONFLICT","Pending action changed; reload before retrying");
            // A task receipt may commit before the pending-action status is recorded.
            const completed=(await tx.query("SELECT result FROM pact.receipts WHERE actor=$1 AND operation='tasks.update' AND key=$2",[actorId(actor),action.input.idempotencyKey])).rows[0];
            if(completed)return (await tx.query("UPDATE pact.pending_actions SET state='done',result=$2 WHERE id=$1 RETURNING *",[action.id,JSON.stringify(completed.result)])).rows[0];
            const task=(await tx.query("SELECT version FROM pact.tasks WHERE id=$1 AND board_id=$2",[action.task_id,board.id])).rows[0];
            if(!task)fail("NOT_FOUND","Task not found");
            if(task.version!==args.expectedVersion)fail("VERSION_CONFLICT","Task changed; review its current version");
            if(board.schema_version!==args.schemaVersion)fail("SCHEMA_CONFLICT","Board changed; reload its schema");
            const next={...action.input,expectedVersion:args.expectedVersion,schemaVersion:args.schemaVersion,idempotencyKey:`context-action:${id()}`};
            const result=(await tx.query("UPDATE pact.pending_actions SET input=$2,result=NULL WHERE id=$1 RETURNING *",[action.id,JSON.stringify(next)])).rows[0];
            await event(tx,actor,board.id,action.task_id,"context.task-action-rebased",{actionId:action.id,before:action.input,after:next});return result;
        });
    });
}
export const pendingTasksInput=z.object({boardId:z.string().uuid()}).strict();
export async function pendingActions(actor:Actor,input:unknown){
    const args=pendingTasksInput.parse(input);
    return transaction(async tx=>{await getBoard(tx,actor,args.boardId);return (await tx.query("SELECT * FROM pact.pending_actions WHERE board_id=$1 AND actor=$2 ORDER BY id",[args.boardId,actorId(actor)])).rows;});
}
