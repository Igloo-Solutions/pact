import type { Actor } from "./identity";
/** Pinned documents, evidence and decisions are knowledge, read through the documentation section. A browser session
 *  reads them with its member's role; a key needs wiki:read and the documentation section, both also held by its
 *  sponsor (authenticate.ts intersects the two, so a sponsor who loses access takes it from their keys). */
export function canReadTaskContext(actor:Actor){return !actor.keyId || actor.scopes.includes("wiki:read")&&actor.sectionScopes.includes("documentation");}

/** Fields that name a decision, quote what was said on it, or tie work to the receipt of one being applied. */
const DECISION_FIELDS=new Set(["decisionKey","proposalId","objection","objectedBy","voteId","releasedBy","notify","application_id","applicationId","sameDecision"]);
/** A decision link a task carries in externalLinks, written for readers that predate decision rows. */
export function isDecisionLink(link:unknown){return !!link&&typeof link==="object"&&typeof (link as {externalId?:unknown}).externalId==="string"&&(link as {externalId:string}).externalId.startsWith("change:");}
/** What a reader without documentation access may know about a task's decisions: that it waits on one, whether that
 *  blocks it, and whether it is still open. Never which decision, its document, its approvers or its objections. */
function hiddenDecisions(item:unknown):unknown {
    if(Array.isArray(item))return item.map(entry=>{
        const d=(entry??{}) as {blocking?:unknown;open?:unknown};
        return {unavailable:true,...(typeof d.blocking==="boolean"?{blocking:d.blocking}:{}),...(typeof d.open==="boolean"?{open:d.open}:{})};
    });
    return item&&typeof item==="object"?{unavailable:true}:item;
}
/** Text the earlier decision forms wrote into ordinary tasks: "Decide: <document title>" with the decision's address,
 *  rationale and next action, and "Prepare decision review: <title>" with instructions naming the decision. Upgrade 0043
 *  rewrote such tasks to the generic wording the forms write now; history from before it is shown to readers without
 *  documentation access in that wording (agent-access.ts projectLegacyTitles). */
const LEGACY_FORMS=[
    { title:/^Decide: /, description:/A change to the wiki is waiting for a decision\.|Open it: \S*\/decisions\?id=/, generic:{ title:"Get the linked decision agreed", description:"A change to the wiki is waiting for its deciders. The decision is linked to this task; people who can read documents open it from the task." } },
    { title:/^Prepare (decision|document) review: /, description:/^Prepare a review brief for (?!the decision linked to this task)|\nDecision: \S*\/decisions\?id=/, generic:{ title:"Prepare decision review", description:"Prepare a review brief for the decision linked to this task. You need wiki:read and the documentation section to read it." } },
];
/** Store a task's text in the current wording: a title and description that together are what an old decision form
 *  wrote (its title beside its generated description, naming the decision by its link or proposal ID) become the generic
 *  wording, whoever saves them. Anything else, including such a description under another title or one that names no
 *  decision, is a person's text and is stored as written. Migration 0043 applies the same test. */
export const NAMES_DECISION=/\/decisions\?id=|"proposalId"/;
export function storeCurrentWording(data:{title?:string;description?:string}){
    const form=LEGACY_FORMS.find(f=>typeof data.title==="string"&&f.title.test(data.title)&&typeof data.description==="string"&&f.description.test(data.description)&&NAMES_DECISION.test(data.description));
    if(form)Object.assign(data,form.generic);
}
export function legacyFormText(record:Record<string,unknown>):{title?:string;description?:string}|undefined {
    for(const form of LEGACY_FORMS){
        const title=typeof record.title==="string"&&form.title.test(record.title);
        const description=typeof record.description==="string"&&form.description.test(record.description);
        // In history from before the upgrade the generated description is recognised on its own, so a snapshot taken after
        // a rename is still cut while the new title stays.
        if(description)return { description:form.generic.description, ...(title?{ title:form.generic.title }:{}) };
    }
    return undefined;
}
const operationOf=(value:unknown)=>value&&typeof value==="object"&&typeof (value as {operation?:unknown}).operation==="string"?(value as {operation:string}).operation:undefined;
/**
 * Cut task results down to what a reader without documentation access may see. Pinned documents and evidence become
 * a marker; decisions become "waiting on a decision" with no detail; decision links drop out of externalLinks; a saved
 * filter on a named decision loses its value; and activity about a decision keeps its kind and time but not its
 * content or who acted. Applied to every result, replay and error detail of a task operation, so a stored receipt or
 * a conflict report cannot carry more than a fresh read would. A board's own custom values are copied untouched, so a
 * field that happens to be called "decisions" or "notify" keeps its value.
 */
export function redactTaskContext(value:unknown):unknown{
    if(value instanceof Date)return value;
    if(Array.isArray(value))return value.map(redactTaskContext);
    if(!value||typeof value!=="object")return value;
    const record=value as Record<string,unknown>;
    // An event names its operation beside its data; a notification row carries it inside its data.
    const aboutDecision=(operationOf(record)??operationOf(record.data))?.startsWith("decision.")??false;
    const decisionFilter=record.field==="decisions"&&"value" in record;
    return Object.fromEntries(Object.entries(record).flatMap(([key,item]):[string,unknown][]=>{
        if(key==="customValues")return [[key,item]];
        if(["contextLinks","evidenceLinks","pins"].includes(key))return [[key,Array.isArray(item)&&item.length?[{unavailable:true}]:[]]];
        if(key==="decisions")return [[key,hiddenDecisions(item)]];
        if(key==="externalLinks"&&Array.isArray(item))return [[key,item.filter(link=>!isDecisionLink(link)).map(redactTaskContext)]];
        if(DECISION_FIELDS.has(key))return [];
        // A filter on a named decision keeps its field and op; "empty" needs no value, so any left on it is dropped.
        if(decisionFilter&&key==="value")return record.op==="empty"?[]:[[key,"unavailable"]];
        // A task released because a decision was applied would otherwise name who gave the last approval.
        if(key==="triggeredBy"&&"releasedBy" in record)return [];
        if(aboutDecision&&(key==="actor"||key==="actorName"))return [[key,null]];
        if(aboutDecision&&key==="data"&&operationOf(record))return [[key,{decision:"unavailable"}]];
        // A notice about a decision with no task is titled with the document; one about a task keeps the task's title.
        if(aboutDecision&&key==="title"&&!("taskKey" in record))return [];
        return [[key,redactTaskContext(item)]];
    }));
}
/** Does this input narrow tasks by a named decision? Matching by name would confirm a link the reader cannot see. */
export function namesDecision(value:unknown):boolean {
    if(Array.isArray(value))return value.some(namesDecision);
    if(!value||typeof value!=="object")return false;
    const record=value as Record<string,unknown>;
    if(record.field==="decisions"&&record.op!=="empty")return true;
    return Object.entries(record).some(([key,item])=>key!=="customValues"&&namesDecision(item));
}
