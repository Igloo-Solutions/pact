import { z } from "zod";
import { transaction,receipt,fail,id } from "../db";
import { authorize,activeUser,actorId,type Actor } from "../identity";
import { date } from "../tasks/contracts";
import { carryVotes, applyIfAgreed, noticeDeciders } from "./service";
import { requireSubjectActivation } from "./preflight";
import { keyReadsDocuments } from "../agent-access";
export const triageInput=z.object({proposalId:z.string().uuid(),expectedRevision:z.number().int().positive(),kind:z.enum(["ordinary","conflict"]),approvers:z.array(z.string()).min(1).max(20),owner:z.string(),nextAction:z.string().trim().min(1).max(2000),reviewOn:date.nullable(),reason:z.string().trim().min(1).max(2000),idempotencyKey:z.string()}).strict();
export async function triage(actor:Actor,input:unknown) {
    const args=triageInput.parse(input);
    return transaction(async tx=>{
        await authorize(tx,actor,true,undefined,true,"wiki","wiki:decide");
        // Naming deciders returns the decision itself, so it needs documentation access as well as wiki:decide,
        // checked before a stored receipt is replayed.
        if(actor.keyId&&!(await keyReadsDocuments(tx,actor.keyId)))fail("FORBIDDEN","Documentation grant required");
        return receipt(tx,actorId(actor),"context.triage",args.idempotencyKey,args,async()=>{
            const previous=(await tx.query("SELECT * FROM pact.proposals WHERE id=$1 FOR UPDATE",[args.proposalId])).rows[0];
            if(!previous)fail("NOT_FOUND","Proposal not found");
            if(previous.state==="applied")fail("VALIDATION_ERROR","Applied decisions require a follow-up proposal");
            if(previous.revision!==args.expectedRevision)fail("VERSION_CONFLICT","Proposal changed");
            if(new Set(args.approvers).size!==args.approvers.length||args.kind==="conflict"&&args.approvers.length<2)fail("VALIDATION_ERROR","Conflicts require at least two distinct named humans");
            for(const user of [...args.approvers,args.owner])await activeUser(tx,user);
            if(["duplicate","dismissed","rejected"].includes(previous.state))await requireSubjectActivation(tx,previous.record_id);
            const result=(await tx.query("UPDATE pact.proposals SET state='open',revision=revision+1,policy_revision=policy_revision+1,kind=$1,approvers=$2,owner=$3,next_action=$4,review_on=$5,reason=$6 WHERE id=$7 RETURNING *",[args.kind,JSON.stringify(args.approvers),args.owner,args.nextAction,args.reviewOn,args.reason,previous.id])).rows[0];
            // Naming deciders on an open case keeps the votes of the people who remain named; the wording has not moved.
            const carried=await carryVotes(tx,previous,previous.id);
            if(carried.length)result.carriedVotes=carried;
            await tx.query("INSERT INTO pact.context_activity(id,proposal_id,actor,operation,data) VALUES($1,$2,$3,'context.triage',$4)",[id(),previous.id,actorId(actor),JSON.stringify({before:previous,after:result,reason:args.reason,...(carried.length?{carriedVotes:carried}:{})})]);
            if(carried.length){const applied=await applyIfAgreed(tx,actor,previous.id);if(applied)result.applied=applied;}
            // A draft put up for agreement reaches every decider; renaming deciders on an open case reaches the newly named.
            if(!result.applied)await noticeDeciders(tx,actor,previous.id,user=>previous.state!=="open"||!previous.approvers.includes(user));
            return result;
        });
    });
}
