// Fills an empty local database with a made-up project, so a new install has something to look at.
// The team, their calendar app and every document here are fictional. Run it with compose.demo.yaml or `npm run seed:demo`.
import { randomUUID } from "node:crypto";
import { createKey } from "../src/modules/credentials/store";
import { apiKeyHash } from "../src/lib/credentials";
import { sessionPrincipalFromRole } from "../src/lib/security";
import type { WikiScope } from "../src/lib/auth-types";
import { countUsers, createUser } from "../src/modules/accounts/service";
import { database, DomainError } from "../src/modules/db";
import type { Actor } from "../src/modules/identity";
import { operations } from "../src/modules/operations";
import { pack } from "../src/modules/pocs/archive";
import { checkin } from "../src/modules/pocs/service";
import { updateGlobal } from "../src/modules/site-globals/repository";

const target = new URL(process.env.DATABASE_URL ?? "");
if (!["localhost", "127.0.0.1"].includes(target.hostname) || target.pathname !== "/pact_demo") throw new Error("The sample project only goes into a local database named pact_demo.");
if (await countUsers()) { console.log("The sample project is already here."); await database().end(); process.exit(0); }
const password = process.env.PACT_DEMO_PASSWORD;
if (!password || password.length < 12) throw new Error("Set PACT_DEMO_PASSWORD to at least 12 characters.");

type Row = Record<string, any>;
const call = async (actor: Actor, operation: string, input: Row): Promise<Row> => {
    try { return await operations[operation](actor, { ...input, idempotencyKey: randomUUID() }) as Row; }
    catch (error) {
        if (error instanceof DomainError) throw new Error(`${operation} "${input.title ?? input.patch?.title ?? ""}": ${error.message} ${JSON.stringify(error.details ?? {}).slice(0, 600)}`, { cause: error });
        throw error;
    }
};
const read = (actor: Actor, operation: string, input: Row = {}) => operations[operation](actor, input) as Promise<Row>;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

// People and their agents -----------------------------------------------------------------------------------------
await updateGlobal("site-settings", { siteName: "Juniper Calendar", shortName: "Juniper", subtitle: "Sample project", description: "A made-up team building a calendar app, used to show how PACT works." });
const person = async (displayName: string, handle: string, role: "admin" | "editor") => {
    const user = await createUser({ email: `${handle}@juniper.example`, password, role, displayName, handle });
    return { id: String(user.id), actor: sessionPrincipalFromRole(user) as Actor };
};
const maya = await person("Maya Okafor", "maya", "admin"), jonas = await person("Jonas Weber", "jonas", "editor"), priya = await person("Priya Nair", "priya", "editor");
const agent = async (sponsor: typeof maya, handle: string, name: string, description: string) => {
    const saved = await call(maya.actor, "agents.save", { handle, name, description, sponsorUserId: sponsor.id });
    // The secret is thrown away: this key lets the sample history show the agent's own work and can never sign in.
    const keyId = randomUUID().replaceAll("-", "").slice(0, 12), scopes: WikiScope[] = ["wiki:read", "wiki:write", "tasks:read", "tasks:write", "wiki:decide"];
    await createKey({ name, keyId, secretHash: apiKeyHash(randomUUID(), randomUUID()), boardIds: [], allBoards: true, agentId: saved.id, scopes, sectionScopes: ["overview", "documentation"], expiresAt: null, createdBy: Number(sponsor.id) });
    return { id: String(saved.id), actor: { ...sponsor.actor, keyId, agentId: saved.id, scopes, sectionScopes: ["overview", "documentation"] } as Actor };
};
const builder = await agent(maya, "builder", "Builder", "Writes and ships code for the app."), researcher = await agent(maya, "researcher", "Researcher", "Reads sources and raises decisions when something no longer matches."), tester = await agent(jonas, "tester", "Tester", "Checks finished work against its checklist.");
await call(maya.actor, "teams.save", { handle: "product", name: "Product", description: "Builds and runs the app.", members: [maya.id, jonas.id, builder.id, tester.id] });
await call(maya.actor, "teams.save", { handle: "support", name: "Support", description: "Answers questions and keeps the guides up to date.", members: [priya.id, researcher.id] });

// What the team has agreed ----------------------------------------------------------------------------------------
async function document(title: string, category: string, body: string) {
    const checked = await read(maya.actor, "context.preflight", { documentMode: "new", baseRevision: 0, title, body, newDocumentReason: `${title} is its own subject.` });
    const made = await call(maya.actor, "context.capture", {
        title, body, category, createDocument: true, duplicate: "new-source", newDocumentReason: `${title} is its own subject.`,
        comparedRecords: checked.relatedMasters.map((m: Row) => ({ recordId: m.recordId, revision: m.revision, ...(m.pending ? { proposalId: m.pending.id, proposalRevision: m.pending.revision } : {}) })),
        provenance: { originPath: `handbook/${title.toLowerCase().replaceAll(" ", "-")}.md`, type: "spec", conversionMethod: "Original markdown" },
    });
    return made.document as Row;
}
const schedule = await document("Release schedule", "Engineering", `# Release schedule

When a new version reaches customers, and what has to be true first.

## Release day

New versions go out on Friday.

## Before a release

- The checklist on every task is complete.
- Tester has gone through sign-up on a phone and a laptop.

## If something goes wrong

Roll back first, then find out why. Nobody needs permission to roll back.`);
await document("Sign-up rules", "Product", `# Sign-up rules

How somebody goes from the home page to their first event.

## Try it first

Anyone can add events without an account. We offer one when they want to keep them, never before.

## Time zones

Show the time zone beside every time. If two people are in different zones, show both.

## Ways to sign in

| Method | Where | Status |
| --- | --- | --- |
| Email link | Everywhere | Live |
| Passkey | Everywhere | Live |
| Password | Nowhere | Not offered |`);
await document("Accessibility standard", "Design", `# Accessibility standard

Every page meets WCAG 2.2 AA before it ships.

## Always check

1. The whole calendar can be used with a keyboard.
2. Errors say what to change, next to the field.
3. Text stays readable at 200% zoom.`);
await document("Support hours", "Support", `# Support hours

We answer every message within one working day, Monday to Friday.

## Outside those hours

An automatic reply says when somebody will read the message. If the app is down, Builder tells Maya straight away.`);
await document("Writing voice", "Design", `# Writing voice

We write like a helpful colleague: short, warm and exact. "Your 3 pm call moved to 4 pm" beats "An event was updated".`);
const map = {
    schemaVersion: 1, verifiedOn: day(0), maintainer: "Jonas Weber", summary: "One web app, one database and a worker that sends reminders.",
    environments: [{ id: "production", name: "Production", purpose: "What customers use" }, { id: "staging", name: "Staging", purpose: "Where Tester checks finished work" }],
    components: [{ id: "web", name: "Web app", kind: "web app", purpose: "Shows calendars and saves events" }, { id: "database", name: "Calendar database", kind: "database", purpose: "Keeps people, calendars and events" }, { id: "worker", name: "Reminder worker", kind: "worker", purpose: "Sends reminders and invitations" }, { id: "email", name: "Email service", kind: "external service", purpose: "Delivers email" }],
    placements: ["production", "staging"].flatMap(environment => [["web", "web service"], ["worker", "worker service"], ["database", "PostgreSQL"], ["email", "Hosted by the provider"]].map(([component, resource]) => ({ component, environment, provider: "Our own server", resource, ...(component === "web" ? { hostnames: [`${environment === "production" ? "app" : "staging"}.juniper.example`] } : {}) }))),
    connections: [{ from: "web", to: "database", purpose: "Reads and saves events" }, { from: "worker", to: "database", purpose: "Finds reminders that are due" }, { from: "worker", to: "email", purpose: "Sends reminders and invitations" }],
};
const architecture = await document("How the app is built", "Engineering", `# How the app is built

What runs where, and how the parts connect.

\`\`\`pact-architecture
${JSON.stringify(map, null, 2)}
\`\`\``);
const { settingsVersion } = await read(maya.actor, "context.architecture");
await call(maya.actor, "instance.set_architecture", { recordId: architecture.id, expectedVersion: settingsVersion });
const review = await call(researcher.actor, "context.capture", {
    title: "Release review, autumn", duplicate: "new-source", provenance: { originPath: "research/release-review.md", type: "research", conversionMethod: "Original markdown" },
    body: `# Release review, autumn

We looked back at our last 20 Friday releases.

- 12 of them needed a fix.
- 8 of those fixes waited until Monday, because nobody was working.
- Everyone we asked would rather release early in the week.`,
});
await call(priya.actor, "context.capture", {
    title: "Weekly review notes", duplicate: "new-source", provenance: { originPath: "meetings/weekly-review.md", type: "meeting", conversionMethod: "Original markdown" },
    body: `# Weekly review

Present: Maya, Jonas, Priya.

- Invitations name the person who sent them from now on.
- Two customers joined a call an hour late; events need a time zone.`,
});

// Work, goals and one open decision -------------------------------------------------------------------------------
const boards: Record<string, Row> = {};
for (const [key, name] of [["APP", "App"], ["HELP", "Support"]]) boards[key] = await call(maya.actor, "boards.create", { key, name, timezone: "Europe/Amsterdam" });
const milestone = async (input: Row) => { const saved = await call(maya.actor, "milestones.save", { ownerId: maya.id, approvers: [jonas.id, priya.id], belongs: "", excludes: "", ...input }); return (saved.milestone ?? saved) as Row; };
const launch = await milestone({ title: "Ready for launch", outcome: "Anyone can sign up and plan their first week without asking for help.", targetDate: day(34), checks: [{ text: "A new person can add an event in under two minutes" }, { text: "The release schedule matches what customers are told" }, { text: "Sign-up passes the accessibility standard" }] });
const sharing = await milestone({ title: "Shared calendars", outcome: "A team can plan its week together in one calendar.", targetDate: day(76), checks: [{ text: "People can invite somebody by email" }, { text: "Everyone sees a change within five seconds" }] });

const decision = await call(researcher.actor, "context.update", {
    recordId: schedule.id, expectedRevision: schedule.revision ?? 1, owner: priya.id, approvers: [maya.id, jonas.id],
    changes: [{ startLine: 7, removed: ["New versions go out on Friday."], added: ["New versions go out on Tuesday."] }],
    rationale: `12 of the last 20 Friday releases needed a fix, and 8 of those fixes waited until Monday. Releasing on Tuesday leaves three working days to put things right. See "${review.title}".`,
    nextAction: "Maya and Jonas agree or object to releasing on Tuesday.",
    provenance: { originPath: "research/release-review.md", type: "research", conversionMethod: "Written from the review" },
});
const proposal = decision.proposal ?? decision;

type Seed = { board: string; by: Actor; title: string; status: string; type?: string; priority?: string; to?: string; due?: number; goal?: Row; text?: string; list?: [string, boolean][]; more?: Row };
const tasks: Record<string, Row> = {};
async function task(name: string, s: Seed) {
    tasks[name] = await call(s.by, "tasks.create", {
        boardId: boards[s.board].id, schemaVersion: 1, ...s.more,
        patch: { title: s.title, statusId: s.status, type: s.type ?? "feature", priorityId: s.priority ?? "normal", assigneeId: s.to ?? null, dueDate: s.due === undefined ? null : day(s.due), milestoneId: s.goal?.id ?? null, description: s.text ?? "", checklist: (s.list ?? []).map(([text, done]) => ({ text, done })) },
    });
}
await task("guest", { board: "APP", by: maya.actor, title: "Let people try the app before signing up", status: "in-progress", priority: "high", to: builder.id, due: 5, goal: launch, text: "Follow the Sign-up rules. Offer an account when somebody wants to keep their events, never before.", list: [["Events work signed out", true], ["Events survive a page reload", true], ["Offer an account when saving", false]] });
await task("release", { board: "APP", by: priya.actor, title: "Change the automatic release day", status: "waiting-on-decision", priority: "high", to: builder.id, due: 9, goal: launch, text: "Use the day in Release schedule, once it is settled.", more: { decisions: [{ decision: proposal.id, blocking: true }] } });
await task("keyboard", { board: "APP", by: tester.actor, title: "Date picker cannot be used with a keyboard", status: "in-review", type: "bug", priority: "urgent", to: jonas.id, due: 1, goal: launch, text: "Arrow keys scroll the page instead of moving between days." });
await task("zones", { board: "APP", by: priya.actor, title: "Show the time zone on every event", status: "todo", to: maya.id, due: 12, goal: launch, text: "Two customers joined a call an hour late. Show the zone beside the time." });
await task("week", { board: "APP", by: jonas.actor, title: "Load the week view faster on phones", status: "in-progress", to: maya.id, due: 3, goal: launch });
await task("passkey", { board: "APP", by: maya.actor, title: "Add sign in with a passkey", status: "done", to: builder.id, goal: launch });
await task("draft", { board: "APP", by: jonas.actor, title: "Keep a draft event after signing in", status: "done", type: "bug", to: builder.id, goal: launch });
await task("audit", { board: "APP", by: jonas.actor, title: "Go through sign-up with a screen reader", status: "done", type: "request", to: tester.id, goal: launch });
await task("invite", { board: "APP", by: priya.actor, title: "Invite somebody to a calendar by email", status: "backlog", due: 48, goal: sharing });
await task("live", { board: "APP", by: priya.actor, title: "Show changes to everyone straight away", status: "backlog", due: 52, goal: sharing });
await task("notice", { board: "HELP", by: priya.actor, title: "Update the release day in the help center", status: "waiting-on-decision", type: "to-do", to: priya.id, due: 11, goal: launch, text: "It still says Friday.", more: { decisions: [{ decision: proposal.id, blocking: true }] } });
await task("late", { board: "HELP", by: researcher.actor, title: "Reply to the people who waited for a fix", status: "todo", type: "request", priority: "high", to: priya.id, due: 14 });
await task("guides", { board: "HELP", by: priya.actor, title: "Write five getting-started guides", status: "in-progress", type: "to-do", to: researcher.id, due: 7 });

const comment = (by: Actor, name: string, body: string) => call(by, "tasks.comment", { boardId: tasks[name].board_id, taskId: tasks[name].id, body });
await comment(builder.actor, "guest", "Events work signed out and survive a reload. The account offer is next. @maya, should it sit above or below the week?");
await comment(maya.actor, "guest", "Below. The week is what people look for first.");
await comment(tester.actor, "keyboard", "Fixed in the latest build. I added an event with only the keyboard, on a phone size and a laptop size. @jonas, ready for you to check.");
await comment(builder.actor, "release", "The change is ready to go. I will set the day when the decision is settled.");

const current = (await read(maya.actor, "milestones.get", { milestoneId: launch.id })) as Row, goal = current.milestone ?? current;
await call(maya.actor, "milestones.activate", { milestoneId: goal.id, expectedVersion: goal.version, reason: "Launch is five weeks away." });
for (const voter of [jonas, priya]) {
    const open = ((await read(voter.actor, "milestones.get", { milestoneId: launch.id })) as Row).requests.find((r: Row) => r.state === "open");
    if (open) await call(voter.actor, "milestones.vote", { requestId: open.id, vote: "approve" });
}
// Jonas has agreed. Maya has not, so signing in as Maya shows a decision waiting for her.
await call(jonas.actor, "context.vote", { proposalId: proposal.id, revision: proposal.revision, policyRevision: proposal.policy_revision ?? proposal.policyRevision, baseRevision: proposal.base_revision ?? proposal.baseRevision, decision: "approve", reason: "Tuesday gives us time to fix things while everyone is here." });

if (process.env.POC_STORAGE_DRIVER === "local") {
    const poc = await call(priya.actor, "pocs.create", { boardId: boards.APP.id, title: "Calendar invitation", description: "One short form: who to invite, a note and what they can change." });
    const page = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Invite somebody</title><style>body{margin:0;font:17px/1.5 system-ui;background:#e9f1f9;color:#17293c}main{max-width:460px;margin:7vh auto;background:#fff;padding:32px;border-radius:18px}h1{margin:0 0 6px;font-size:30px}label{display:block;margin-top:18px;font-weight:600}input,textarea,select{box-sizing:border-box;width:100%;margin-top:6px;padding:11px;font:inherit;border:1px solid #9db2c7;border-radius:9px;background:#fff}button{margin-top:24px;width:100%;padding:14px;font:inherit;font-weight:700;border:0;border-radius:9px;background:#245f9c;color:#fff}</style><main><h1>Share your calendar</h1><p>They can join without an account.</p><label>Who would you like to invite?<input value="Noor"></label><label>Your note<textarea rows="3">Here is our plan for the week.</textarea></label><label>They can<select><option>See events</option><option>Add and change events</option></select></label><button>Send invitation</button></main></html>`;
    await checkin(priya.actor, poc.id, await pack([{ path: "index.html", bytes: Buffer.from(page) }]), { baseRevision: 0, summary: "First version", idempotencyKey: randomUUID() });
}
console.log("Sample project ready. Sign in as maya@juniper.example, jonas@juniper.example or priya@juniper.example.");
await database().end();
process.exit(0);
