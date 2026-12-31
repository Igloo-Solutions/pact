/** The shapes and names shared by everything that shows a change: the wiki pages, the Decisions list
 *  and the change itself. Kept apart from the pages so both can use them without importing each other. */
import { currentObjections } from "@/modules/context/actionability";
export type Diff={linesAdded:number;linesRemoved:number;linesBefore:number;linesAfter:number};
export type LinkedTask={id:string;task_key:string;board_id:string;title:string;assigneeId:string|null;statusId:string|null;priorityId:string|null;dueDate:string|null;blocking:boolean};
export type Vote={id:string;user_id:string;decision:string;revision:number;policy_revision:number;base_revision:number;reason:string;created_at?:string;key_id?:string|null;agent_id?:string|null};
export type Proposal={prepared_review?:import("@/modules/context/review-preparation").ReviewReport|null;preflight?:import("@/modules/context/preflight").DocumentPreflight;document_changes?:import("@/lib/document-changes").DocumentChange[]|null;document_justification?:import("@/modules/context/preflight").DocumentJustification;change_summary?:ReturnType<typeof import("@/lib/text-diff").changeSummary>;decision_key?:string;record_revision?:number;stale?:boolean;alsoWaiting?:string[];created_at?:string;application_id?:string|null;applied_at?:string|null;applied_revision?:number|null;application_evidence?:{approvers?:string[]}|null;proposer?:string|null;suggested_approvers?:string[];tasks?:LinkedTask[];applicability:{scope:string|null;components:string[]};base_applicability?:{scope:string|null;components:string[]};provenance?:{originPath:string;conversionMethod:string;diff?:Diff}|null;rationale?:string|null;id:string;record_id:string;title:string;slug:string;category:string|null;revision:number;policy_revision:number;base_revision:number;kind:string;state:string;body:string;base_body:string|null;owner:string;next_action:string;review_on:string|null;approvers:string[];sources?:{sourceId:string;revision:number}[];votes:Vote[]};
export type Change={id:string;record_id:string;revision:number;created_at:string;title:string;evidence?:{approvers?:string[]}};
export type Member={id:string;email:string;handle?:string|null;displayName?:string|null;avatar?:string|null;disabled:boolean};
export type AgentRow={id:string;handle:string;name:string;disabled?:boolean};
export type People={members:Member[];agents:AgentRow[]};

/** A person's name as the team knows them. */
export const personName=(people:People,id:string|null|undefined)=>{if(!id)return "Unassigned";const m=people.members.find(x=>x.id===id);if(m)return m.displayName?.trim()||(m.handle?`@${m.handle}`:m.email.split("@")[0]);const a=people.agents.find(x=>x.id===id);return a?`${a.name} (agent)`:"Former member";};
/** Who raised a change, from the audit identity recorded with it. */
export const actorName=(people:People,actor:string|null|undefined)=>{if(!actor)return "Unknown";const [kind,a,b]=actor.split(":");if(kind==="user")return personName(people,a);if(kind==="agent")return personName(people,a);if(kind==="key")return `an agent for ${personName(people,b)}`;if(kind==="service"&&a==="inbound-email")return "email intake";if(kind==="migration")return a?.startsWith("reconcile")?"the wiki consolidation review":"a data migration";return "the system";};

/** A vote counts only for the exact wording, policy and baseline it was cast on. */
export const onRevision=(p:Proposal,v:Vote)=>v.revision===p.revision&&v.policy_revision===p.policy_revision&&v.base_revision===p.base_revision;
/** What one person has said about the wording as it stands now. */
export const latestVote=(p:Proposal,userId:string)=>p.votes.filter(v=>v.user_id===userId&&onRevision(p,v)).at(-1);
/** Nothing waits on a decision that is over: its tasks are only related work. */
export const decisionSettled=(p:Pick<Proposal,"state">)=>!["draft","open","deferred"].includes(p.state);
/** Where a change stands with the people who have to agree to it. */
export function agreement(p:Proposal){
    const named=p.approvers.length>0;
    const deciders=named?p.approvers:(p.suggested_approvers??[]);
    const approved=p.approvers.filter(id=>latestVote(p,id)?.decision==="approve");
    const objections=currentObjections(p);
    return {named,deciders,approved,objections,allAgreed:named&&approved.length===p.approvers.length,waiting:objections.length?[]:p.approvers.filter(id=>!latestVote(p,id))};
}
