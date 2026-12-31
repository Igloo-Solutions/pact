import { contextTotalsInput, overviewInput, taskTotalsInput } from "@/modules/overview";
import { saveScheduleInput, listSchedulesInput } from "../jobs/recurrence";
import { listTeamsInput, saveTeamInput } from "@/modules/teams";
import { takeInput, releaseInput } from "@/modules/tasks/take";
import { z } from "zod";
import { bulkUpdateInput, taskHistoryInput, createTaskInput, updateTaskInput, createBoardInput, configureBoardInput, listTasksInput, getTaskInput } from "@/modules/tasks/service";
import { readContextInput, preflightInput, intakeInput, captureInput, promoteInput, updateInput, organizeInput, archiveInput, proposeInput, reviseInput, applyInput, stateInput, voteInput, renameInput, renamePreflightInput, categoriesInput } from "@/modules/context/service";
import { comparisonReadInput } from "@/modules/context/comparison";
import { reviewBriefInput, reviewReportInput } from "@/modules/context/review-preparation";
import { triageInput } from "@/modules/context/triage";
import { approveInput, requestChangesInput } from "@/modules/tasks/review";
import { exportTasksInput, commentInput, saveViewInput, listViewsInput, subscribeInput } from "@/modules/tasks/collaboration";
import { checkoutPocInput, createPocInput, getPocInput, listPocsInput, updatePocInput } from "@/modules/pocs/service";
import { emailPreferencesInput, saveEmailPreferencesInput } from "@/modules/notifications/preferences";
import { notificationTotalsInput, notificationFeedInput, notificationListInput, notificationUpdateInput } from "@/modules/notifications/service";
import { inAppPreferencesInput, saveInAppPreferencesInput } from "@/modules/notifications/in-app-preferences";
import { listReleasesInput } from "@/modules/releases/service";
import { configureInboundEmailInput, inboundEmailSettingsInput } from "@/modules/inbound-email/config";
import { architectureInput, setArchitectureInput } from "@/modules/context/architecture";
import { withTaskRef } from "@/modules/tasks/references";
import { listInboundEmailsInput, resolveInboundEmailInput } from "@/modules/inbound-email/intake";
import { agentChangesInput } from "@/modules/agent-changes";
import { listAgentsInput, saveAgentInput } from "@/modules/agents";
import { feedQuery } from "@/modules/tasks/feed";
import { mondayImportInput } from "@/modules/tasks/migration";
import * as repositories from "@/modules/integrations/repositories";
import { configureGithubInput } from "@/modules/integrations/github";
import { configureInstanceInput, instanceSettingsInput } from "@/modules/instance-settings";
import { getCodeInput, importCodeInput, listCodeInput } from "@/modules/context/code";
import * as discovery from "@/modules/context/discovery";
import * as pending from "@/modules/context/pending";
import * as messages from "@/modules/agent-messages/service";
import * as milestones from "@/modules/milestones/service";

/** What each tool publishes as its parameters. Every operation already validates with zod inside its
 *  handler; a tool that appears here advertises that same schema, so a client is told the parameter
 *  names, their types and which are required before it sends, instead of learning them from a
 *  rejection. The schema here is the one the handler parses with, so the two cannot disagree.
 *
 *  Every operation is listed, and a test holds new ones to it: export the schema the handler parses
 *  with and name it here. */
export const inputSchemas: Record<string, z.ZodTypeAny> = {
    "releases.list": listReleasesInput,
    "tasks.create": createTaskInput,
    "tasks.update": withTaskRef(updateTaskInput),
    "teams.list": listTeamsInput,
    "schedules.save": saveScheduleInput,
    "schedules.list": listSchedulesInput,
    "teams.save": saveTeamInput,
    "tasks.take": withTaskRef(takeInput),
    "tasks.release": withTaskRef(releaseInput),
    "tasks.list": listTasksInput,
    "tasks.overview": overviewInput,
    "tasks.totals": taskTotalsInput,
    "tasks.get": withTaskRef(getTaskInput),
    "boards.create": createBoardInput,
    "boards.configure": configureBoardInput,
    "context.read": readContextInput,
    "context.architecture": architectureInput,
    "instance.set_architecture": setArchitectureInput,
    "context.intake": intakeInput,
    "context.preflight": preflightInput,
    "context.comparison": comparisonReadInput,
    "context.review_brief": reviewBriefInput,
    "context.review_report": reviewReportInput,
    "context.capture": captureInput,
    "context.promote": promoteInput,
    "context.update": updateInput,
    "context.organize": organizeInput,
    "context.rename": renameInput,
    "context.rename_preflight": renamePreflightInput,
    "context.archive": archiveInput,
    "context.propose": proposeInput,
    "context.revise": reviseInput,
    "context.vote": voteInput,
    "context.apply": applyInput,
    "context.state": stateInput,
    "context.triage": triageInput,
    "tasks.comment": withTaskRef(commentInput),
    "tasks.approve": withTaskRef(approveInput),
    "tasks.request_changes": withTaskRef(requestChangesInput),
    "tasks.subscribe": withTaskRef(subscribeInput),
    "views.list": listViewsInput,
    "views.save": saveViewInput,
    "notifications.email_settings": emailPreferencesInput,
    "notifications.configure_email": saveEmailPreferencesInput,
    "notifications.list": notificationListInput,
    "notifications.feed": notificationFeedInput,
    "notifications.update": notificationUpdateInput,
    "notifications.in_app_settings": inAppPreferencesInput,
    "notifications.configure_in_app": saveInAppPreferencesInput,
    "pocs.update": updatePocInput,
    "inbound_email.settings": inboundEmailSettingsInput,
    "inbound_email.configure": configureInboundEmailInput,
    "inbound_email.list": listInboundEmailsInput,
    "inbound_email.resolve": resolveInboundEmailInput,
    "milestones.list": milestones.listMilestonesInput,
    "milestones.get": milestones.getMilestoneInput,
    "milestones.triage": milestones.triageInput,
    "milestones.suggest": milestones.suggestInput,
    "milestones.request": milestones.requestInput,
    "milestones.withdraw": milestones.withdrawInput,
    "milestones.save": milestones.saveMilestoneInput,
    "milestones.move": milestones.moveMilestoneInput,
    "milestones.check": milestones.tickInput,
    "milestones.activate": milestones.activateInput,
    "milestones.vote": milestones.voteInput,
    "milestones.reach": milestones.reachInput,
    "milestones.drop": milestones.dropInput,
    "milestones.lock": milestones.lockInput,
    "milestones.archive": milestones.archiveInput,
    "milestones.resolve": milestones.resolveSuggestionsInput,
    "milestones.place": milestones.placeInput,
    "milestones.configure": milestones.configureInput,
    "agents.send": messages.sendInput,
    "agents.inbox": messages.inboxInput,
    "agents.inbox_ack": messages.ackInput,
    "agents.messaging_settings": messages.settingsInput,
    "agents.configure_messaging": messages.saveSettingsInput,
    "agents.key_messaging": messages.keyMessagingInput,
    "agents.messages_audit": messages.auditInput,
    "agents.changes": agentChangesInput,
    "agents.list": listAgentsInput,
    "agents.save": saveAgentInput,
    "boards.list": z.object({}),
    "members.list": z.object({}),
    "tasks.history": withTaskRef(taskHistoryInput, false),
    "tasks.bulk": bulkUpdateInput,
    "tasks.export": exportTasksInput,
    "tasks.events": withTaskRef(feedQuery, false),
    "tasks.delivery": withTaskRef(repositories.taskDeliveryInput, false),
    "tasks.link_external": withTaskRef(repositories.linkPullInput, false),
    "tasks.unlink_external": withTaskRef(repositories.unlinkPullInput, false),
    "repositories.list": repositories.listRepositoriesInput,
    "repositories.connect": repositories.connectRepositoryInput,
    "repositories.disconnect": repositories.disconnectRepositoryInput,
    "repositories.refresh": repositories.refreshRepositoryInput,
    "pull_requests.list": repositories.listPullsInput,
    "context.totals": contextTotalsInput,
    "notifications.totals": notificationTotalsInput,
    "context.search": discovery.searchInput,
    "context.briefing": withTaskRef(discovery.briefingInput, false),
    "context.related": discovery.relatedInput,
    "context.tour": discovery.tourInput,
    "context.settings": discovery.settingsInput,
    "context.configure": discovery.configureInput,
    "context.categories": categoriesInput,
    "context.queue_task": withTaskRef(pending.queueTaskInput, false),
    "context.retry_task": pending.retryTaskInput,
    "context.rebase_task": pending.rebaseTaskInput,
    "context.pending_tasks": pending.pendingTasksInput,
    "code.import": importCodeInput,
    "code.list": listCodeInput,
    "code.get": getCodeInput,
    "pocs.list": listPocsInput,
    "pocs.create": createPocInput,
    "pocs.get": getPocInput,
    "pocs.checkout": checkoutPocInput,
    "monday.import": mondayImportInput,
    "instance.settings": instanceSettingsInput,
    "instance.configure": configureInstanceInput,
    "github.configure": configureGithubInput,
};

/** The arguments of a PACT tool are wrapped in an object called `input`, which is the calling shape
 *  every existing caller already uses. */
export const toolInputShape = (operation: string) => ({ input: published[operation] ?? z.record(z.string(),z.unknown()).prefault({}) });

// An operation that needs nothing can be called with no arguments at all, as well as with an empty input.
const published = Object.fromEntries(Object.entries(inputSchemas).map(([operation, schema]) =>
    [operation, schema.safeParse({}).success ? schema.prefault({}) : schema]));
