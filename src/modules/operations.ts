import { withWebUrls } from "./web-urls";
import { listTeams, saveTeam } from "./teams";
import { takeTask, releaseTask } from "./tasks/take";
import { contextTotals, taskOverview, taskTotals, notificationTotals } from "./overview";
import * as discovery from "./context/discovery";
import { listAgentChanges } from "./agent-changes";
import { importCode, listCode, getCode } from "./context/code";
import { HttpError } from "../lib/errors";
import { listPocs, createPoc, updatePoc, getPoc, checkout } from "./pocs/service";
import { triage } from "./context/triage";
import { queueTaskAction,retryTaskAction,rebaseTaskAction,pendingActions } from "./context/pending";
import { instanceSettings,configureInstance } from "./instance-settings";
import { readArchitecture, setArchitecture } from "./context/architecture";
import { mondayImport } from "./tasks/migration";
import { z } from "zod";
import { DomainError, id, database } from "./db";
import { actorReadsDocuments, projectLegacyTitles } from "./agent-access";
import { type Actor } from "./identity";
import * as tasks from "./tasks/service";
import * as collaboration from "./tasks/collaboration";
import { approveTask, requestChanges } from "./tasks/review";
import { listEvents } from "./tasks/feed";
import { resolveTaskReference } from "./tasks/references";
import { listAgents, saveAgent } from "./agents";
import * as context from "./context/service";
import { saveSchedule, listSchedules } from "../jobs/recurrence";
import { listRepositories, connectRepository, disconnectRepository, refreshRepository, listPulls, linkPull, unlinkPull, taskDelivery } from './integrations/repositories';
import { configureGithub } from "./integrations/github";
import { canReadTaskContext,namesDecision,redactTaskContext } from "./visibility";
import { fail } from "./db";
import { emailPreferences, saveEmailPreferences } from "./notifications/preferences";
import { notificationFeed, updateNotifications } from "./notifications/service";
import { inAppPreferences, saveInAppPreferences } from "./notifications/in-app-preferences";
import { listReleases } from "./releases/service";
import { inboundEmailSettings, configureInboundEmail } from "./inbound-email/config";
import { listInboundEmails, resolveInboundEmail } from "./inbound-email/intake";
import * as milestones from "./milestones/service";
import * as agentMessages from "./agent-messages/service";

/** An operation may take the request's abort signal, so a long wait (agents.inbox) stops when the caller goes away. */
export const operations:Record<string,(actor:Actor,input:unknown,signal?:AbortSignal)=>Promise<unknown>>={
    "releases.list":listReleases,
    "notifications.feed":notificationFeed,"notifications.update":updateNotifications,"notifications.in_app_settings":inAppPreferences,"notifications.configure_in_app":saveInAppPreferences,
    "repositories.list":listRepositories,"repositories.connect":connectRepository,"repositories.disconnect":disconnectRepository,"repositories.refresh":refreshRepository,"pull_requests.list":listPulls,"tasks.link_external":linkPull,"tasks.unlink_external":unlinkPull,"tasks.delivery":taskDelivery,
    "context.totals":contextTotals,"tasks.overview":taskOverview,"tasks.totals":taskTotals,"notifications.totals":notificationTotals,
    "context.search":discovery.search,"context.briefing":discovery.briefing,"context.related":discovery.related,"context.tour":discovery.tour,"context.settings":discovery.settings,"context.configure":discovery.configure,
    "code.import":importCode,"code.list":listCode,"code.get":getCode,
    "pocs.list":listPocs,"pocs.create":createPoc,"pocs.update":updatePoc,"pocs.get":getPoc,"pocs.checkout":checkout,
    "monday.import":mondayImport,
    "context.triage":triage,
    "context.queue_task":queueTaskAction,"context.retry_task":retryTaskAction,"context.rebase_task":rebaseTaskAction,"context.pending_tasks":pendingActions,
    "boards.list":tasks.boards,"boards.create":tasks.createBoard,"boards.configure":tasks.configureBoard,
    "instance.settings":instanceSettings,"instance.configure":configureInstance,
    "context.architecture":readArchitecture,"instance.set_architecture":setArchitecture,
    "teams.list":listTeams,"teams.save":saveTeam,"tasks.take":takeTask,"tasks.release":releaseTask,
    "tasks.list":tasks.listTasks,"tasks.get":tasks.getTask,"tasks.history":tasks.taskHistory,"tasks.create":tasks.createTask,"tasks.update":tasks.updateTask,"tasks.bulk":tasks.bulkUpdate,"tasks.approve":approveTask,"tasks.request_changes":requestChanges,
    "tasks.comment":collaboration.comment,"tasks.export":collaboration.exportTasks,"tasks.subscribe":collaboration.subscribe,"tasks.events":listEvents,
    "views.list":collaboration.listViews,"views.save":collaboration.saveView,"members.list":collaboration.members,"notifications.list":collaboration.notifications,"notifications.email_settings":emailPreferences,"notifications.configure_email":saveEmailPreferences,
    "agents.list":listAgents,"agents.save":saveAgent,"agents.changes":listAgentChanges,
    "context.read":context.readContext,"context.comparison":context.comparison,"context.capture":context.capture,"context.promote":context.promote,"context.update":context.update,"context.organize":context.organize,"context.categories":context.categories,"context.archive":context.archive,"context.intake":context.intake,"context.preflight":context.preflight,"context.propose":context.propose,"context.revise":context.revise,"context.vote":context.vote,"context.apply":context.apply,"context.state":context.setState,
    "schedules.save":saveSchedule,"schedules.list":listSchedules,"github.configure":configureGithub,
};
export const readOperations=new Set(["instance.settings","repositories.list","pull_requests.list","tasks.delivery","context.totals","tasks.overview","tasks.totals","notifications.totals","notifications.email_settings","context.search","context.briefing","context.related","context.tour","context.settings","code.list","code.get","pocs.list","pocs.get","pocs.checkout","boards.list","teams.list","tasks.list","tasks.get","tasks.history","tasks.export","tasks.events","views.list","members.list","agents.list","agents.changes","context.read","context.categories","context.intake","context.preflight","schedules.list"]);
readOperations.add("context.pending_tasks");
readOperations.add("notifications.feed");
readOperations.add("context.architecture");
operations["context.review_brief"] = context.reviewBrief;
operations["context.review_report"] = context.reviewReport;
readOperations.add("context.review_brief");
readOperations.add("context.comparison");
operations["context.rename"]=context.rename;
operations["context.rename_preflight"]=context.renamePreflight;
readOperations.add("context.rename_preflight");
readOperations.add("releases.list");
readOperations.add("notifications.in_app_settings");
operations["inbound_email.settings"]=inboundEmailSettings;
operations["inbound_email.configure"]=configureInboundEmail;
operations["inbound_email.list"]=listInboundEmails;
operations["inbound_email.resolve"]=resolveInboundEmail;
readOperations.add("inbound_email.settings");
readOperations.add("inbound_email.list");
Object.assign(operations,{
    "milestones.list":milestones.listMilestones,"milestones.get":milestones.getMilestone,"milestones.triage":milestones.triage,
    "milestones.save":milestones.saveMilestone,"milestones.move":milestones.moveMilestone,"milestones.check":milestones.tickCheck,
    "milestones.activate":milestones.activateMilestone,"milestones.request":milestones.requestTask,"milestones.vote":milestones.voteRequest,
    "milestones.withdraw":milestones.withdrawRequest,"milestones.reach":milestones.reachMilestone,"milestones.drop":milestones.dropMilestone,
    "milestones.lock":milestones.lockMilestone,"milestones.archive":milestones.archiveMilestone,
    "milestones.suggest":milestones.suggestPlacements,"milestones.resolve":milestones.resolveSuggestions,"milestones.place":milestones.placeTasks,"milestones.configure":milestones.configureMilestones,
});
for(const name of ["milestones.list","milestones.get","milestones.triage"])readOperations.add(name);
// Agent messages. Agents send and read with keys; people manage their own agent's settings and read the audit in the browser.
Object.assign(operations,{
    "agents.send":agentMessages.sendMessage,"agents.inbox":agentMessages.inbox,"agents.inbox_ack":agentMessages.acknowledge,
    "agents.messaging_settings":agentMessages.messagingSettings,"agents.configure_messaging":agentMessages.saveMessagingSettings,
    "agents.key_messaging":agentMessages.setKeyMessaging,"agents.messages_audit":agentMessages.auditMessages,
});
for(const name of ["agents.inbox","agents.messaging_settings","agents.messages_audit"])readOperations.add(name);
// Task results carry knowledge: pinned documents, evidence and the decisions a task waits on. A key without
// documentation access gets every task result, replayed receipt, stored pending result and error detail cut down at
// the moment it is returned, using the grants the key holds now. Notifications quote decisions too, so they pass
// through the same cut.
/** What a reader without documentation access receives: decision details cut, and titles the old decision forms wrote
 *  shown generically, in results and in errors alike (an error's message can quote a task title). */
const cutResultAll=async(value:unknown)=>projectLegacyTitles(database(),redactTaskContext(value));
// Saved views and schedules hold what callers wrote and never history, so they are only redacted.
const CALLER_DEFINED=new Set(["views.list","views.save","schedules.list","schedules.save"]);
for(const [name,handler] of Object.entries(operations)){
    if(!name.startsWith("tasks.")&&!["context.queue_task","context.retry_task","context.rebase_task","context.pending_tasks","notifications.list","notifications.feed","views.list","views.save","schedules.list","schedules.save"].includes(name))continue;
    operations[name]=async(caller,input)=>{
        const cutResult=CALLER_DEFINED.has(name)?async(value:unknown)=>redactTaskContext(value):cutResultAll;
        // Access is read live before the operation runs. A principal built before its sponsor lost documentation access is
        // narrowed here, so filters, exports and writes inside the operation already see the reduced grant.
        const actor=canReadTaskContext(caller)&&!(await actorReadsDocuments(database(),caller))?{...caller,sectionScopes:caller.sectionScopes.filter(s=>s!=="documentation")}:caller;
        const readable=canReadTaskContext(actor);
        if(!readable&&input&&typeof input==="object"){
            const patch=(input as {patch?:{contextLinks?:unknown[];evidenceLinks?:unknown[]}}).patch;
            if(patch?.contextLinks?.length||patch?.evidenceLinks?.length)fail("FORBIDDEN","Reading context requires a documentation grant");
            if(namesDecision(input))fail("FORBIDDEN","Filtering tasks by a named decision requires a documentation grant. Filter with decisions empty to find work that waits on no decision.");
        }
        // Access is read again when the operation finishes, successfully or not, so a grant removed while it ran is
        // honoured before anything decision-bearing leaves PACT, including what a failure would say.
        const readsNow=async()=>readable&&await actorReadsDocuments(database(),actor);
        const narrowed={...actor,sectionScopes:actor.sectionScopes.filter(s=>s!=="documentation")};
        const cut=async(error:unknown)=>{
            if(!(error instanceof DomainError))return error;
            const shown=await cutResult({message:error.message,details:error.details}) as {message:string;details?:unknown};
            return new DomainError(error.code,shown.message,shown.details);
        };
        // Which rows a read matched, whether it ran over a size limit, and text it already serialized (a CSV export)
        // cannot be cut afterwards, so a read that lost access is run again, from the start, under the reduced grant.
        const again=async()=>{
            if(namesDecision(input))fail("FORBIDDEN","Filtering tasks by a named decision requires a documentation grant. Filter with decisions empty to find work that waits on no decision.");
            try { return await cutResult(await handler(narrowed,input)); } catch(error) { throw await cut(error); }
        };
        let result:unknown;
        try { result=await handler(actor,input); }
        catch(error) {
            if(!readable)throw await cut(error);
            if(await readsNow())throw error;
            if(readOperations.has(name))return again();
            // A write that failed after access was lost may have failed because of a decision; say only that it was refused.
            fail("FORBIDDEN","Your documentation access changed while this request ran. Send it again.");
        }
        if(!readable)return cutResult(result);
        if(await readsNow())return result;
        // A write keeps its effect, decided under the grant it started with, and its result is cut.
        if(readOperations.has(name))return again();
        return cutResult(result);
    };
}
// Every operation that names a task by boardId and taskId also takes the task's key, in taskId or in taskKey beside
// the ID. The reference is resolved here, once, so each handler still receives the task's ID.
// tasks.bulk resolves each item itself, so one item that names no task fails alone.
for(const name of ["tasks.get","tasks.take","tasks.release","tasks.update","tasks.approve","tasks.request_changes","tasks.comment","tasks.history","tasks.subscribe","tasks.events","tasks.link_external","tasks.unlink_external","tasks.delivery","context.briefing","context.queue_task"]){
    const handler=operations[name];
    operations[name]=async(actor,input)=>handler(actor,await resolveTaskReference(actor,input));
}
// Keep this outermost so receipt replays use today's public origin and only visible entities get links.
for(const [name,handler] of Object.entries(operations)){
    if(!/^(tasks|context|milestones|pocs)\./.test(name)&&!["notifications.list","notifications.feed","agents.inbox","inbound_email.list","inbound_email.resolve","pull_requests.list"].includes(name))continue;
    operations[name]=async(actor,input,signal)=>withWebUrls(name,await handler(actor,input,signal));
}
export const errorStatus:Record<string,number>={UNAUTHENTICATED:401,FORBIDDEN:403,NOT_FOUND:404,VALIDATION_ERROR:422,VERSION_CONFLICT:409,DUPLICATE_SOURCE:409,POSSIBLE_DUPLICATE:409,SCHEMA_CONFLICT:409,IDEMPOTENCY_CONFLICT:409,RATE_LIMITED:429,DEPENDENCY_UNAVAILABLE:503};
export function operationError(error:unknown, context?:{operation?:string;durationMs?:number}) {
    const correlationId=id();
    if(error instanceof HttpError)return {code:error.status===401?"UNAUTHENTICATED":error.status===403?"FORBIDDEN":error.code,message:error.message,correlationId};
    if(error instanceof SyntaxError)return {code:"VALIDATION_ERROR",message:"Request must contain valid JSON",correlationId};
    if(error instanceof DomainError)return {code:error.code,message:error.message,details:error.details,correlationId};
    if(error instanceof z.ZodError)return {code:"VALIDATION_ERROR",message:"Correct the invalid fields",details:error.flatten(),correlationId};
    if(error && typeof error==="object" && "code" in error && error.code==="23505")return {code:"VERSION_CONFLICT",message:"This identity already exists",correlationId};
    const databaseCode=error&&typeof error==="object"&&"code" in error&&typeof error.code==="string"&&/^[0-9A-Z]{5}$/.test(error.code)?error.code:undefined;
    // Error messages, SQL, stack messages and request bodies can contain private text or credentials.
    console.error(JSON.stringify({event:"operation.failed",correlationId,operation:context?.operation&&Object.hasOwn(operations,context.operation)?context.operation:"unknown",durationMs:context?.durationMs,category:databaseCode?"database":"unexpected",databaseCode}));
    return {code:"DEPENDENCY_UNAVAILABLE",message:"Operation unavailable; retry with the same idempotency key",correlationId};
}
