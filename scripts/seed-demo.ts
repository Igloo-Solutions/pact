// Fills an empty local database with a made-up project, so a new install has something to look at.
// The team, the shop and every document here are fictional. Run it with compose.demo.yaml or `npm run seed:demo`.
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
await updateGlobal("site-settings", { siteName: "Juniper Store", shortName: "Juniper", subtitle: "Sample project", description: "A made-up online plant shop, used to show how PACT works." });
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
const builder = await agent(maya, "builder", "Builder", "Writes and ships code for the shop."), researcher = await agent(maya, "researcher", "Researcher", "Reads sources and raises decisions when something no longer matches."), tester = await agent(jonas, "tester", "Tester", "Checks finished work against its checklist.");
await call(maya.actor, "teams.save", { handle: "shop", name: "Shop", description: "Builds and runs the store.", members: [maya.id, jonas.id, builder.id, tester.id] });
await call(maya.actor, "teams.save", { handle: "customer-care", name: "Customer care", description: "Looks after orders, refunds and questions.", members: [priya.id, researcher.id] });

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
const refunds = await document("Refunds and returns", "Policy", `# Refunds and returns

What we promise when a plant is not right, and how quickly we put it right.

## Refund window

Refunds are allowed within 14 days of delivery.

## What we ask for

- The order number.
- One photo of the plant and its pot.

We do not ask people to post a living plant back to us.

## Who can approve one

Customer care approves refunds up to €150. Anything above that goes to Maya.`);
await document("Checkout rules", "Product", `# Checkout rules

How buying a plant works, from basket to confirmation.

## Guest checkout

Anyone can buy without an account. We offer one after the order is placed, never before.

## Delivery dates

Show the earliest date we can really meet. If frost is forecast on the route, hold the order and say why.

## Payment

| Method | Where | Status |
| --- | --- | --- |
| Card | Everywhere | Live |
| iDEAL | Netherlands | Live |
| Pay later | Nowhere | Not offered |`);
await document("Accessibility standard", "Design", `# Accessibility standard

Every page meets WCAG 2.2 AA before it ships.

## Always check

1. The whole order can be placed with a keyboard.
2. Errors say what to change, next to the field.
3. Text stays readable at 200% zoom.`);
await document("Release process", "Engineering", `# Release process

How a change reaches customers.

## Before a release

- The checklist on every task is complete.
- Tester has run the order flow on a phone and a laptop.

## If something goes wrong

Roll back first, then find out why. Nobody needs permission to roll back.`);
await document("Plant care voice", "Design", `# Plant care voice

We write like a good neighbor who happens to know plants: short, warm and exact. "Water when the top 2 cm of soil is dry" beats "water regularly".`);
const map = {
    schemaVersion: 1, verifiedOn: day(0), maintainer: "Jonas Weber", summary: "One web app, one database and a worker that sends email.",
    environments: [{ id: "production", name: "Production", purpose: "Where customers order" }, { id: "staging", name: "Staging", purpose: "Where Tester checks finished work" }],
    components: [{ id: "web", name: "Storefront", kind: "web app", purpose: "Shows plants and takes orders" }, { id: "database", name: "Orders database", kind: "database", purpose: "Keeps orders, stock and customers" }, { id: "worker", name: "Order worker", kind: "worker", purpose: "Sends email and holds orders when it freezes" }, { id: "payments", name: "Payments", kind: "external service", purpose: "Takes card and iDEAL payments" }],
    placements: ["production", "staging"].flatMap(environment => [["web", "web service"], ["worker", "worker service"], ["database", "PostgreSQL"], ["payments", "Hosted by the provider"]].map(([component, resource]) => ({ component, environment, provider: "Our own server", resource, ...(component === "web" ? { hostnames: [`${environment === "production" ? "shop" : "staging"}.juniper.example`] } : {}) }))),
    connections: [{ from: "web", to: "database", purpose: "Reads stock and saves orders" }, { from: "web", to: "payments", purpose: "Starts a payment" }, { from: "worker", to: "database", purpose: "Finds orders to send or hold" }],
};
const architecture = await document("How the shop is built", "Engineering", `# How the shop is built

What runs where, and how the parts connect.

\`\`\`pact-architecture
${JSON.stringify(map, null, 2)}
\`\`\``);
const { settingsVersion } = await read(maya.actor, "context.architecture");
await call(maya.actor, "instance.set_architecture", { recordId: architecture.id, expectedVersion: settingsVersion });
const survey = await call(researcher.actor, "context.capture", {
    title: "Returns survey, autumn", duplicate: "new-source", provenance: { originPath: "research/returns-survey.md", type: "research", conversionMethod: "Original markdown" },
    body: `# Returns survey, autumn

We asked 212 customers who returned a plant.

- 61% noticed the problem in the third week, after repotting.
- 48 people were refused because their 14 days had passed.
- Most said they would order again if the window were a month.`,
});
await call(priya.actor, "context.capture", {
    title: "Weekly review notes", duplicate: "new-source", provenance: { originPath: "meetings/weekly-review.md", type: "meeting", conversionMethod: "Original markdown" },
    body: `# Weekly review

Present: Maya, Jonas, Priya.

- Gift orders ship without a price on the packing slip from now on.
- Frost holds confused two customers; the message needs a date.`,
});

// Work, goals and one open decision -------------------------------------------------------------------------------
const boards: Record<string, Row> = {};
for (const [key, name] of [["SHOP", "Storefront"], ["CARE", "Support"]]) boards[key] = await call(maya.actor, "boards.create", { key, name, timezone: "Europe/Amsterdam" });
const milestone = async (input: Row) => { const saved = await call(maya.actor, "milestones.save", { ownerId: maya.id, approvers: [jonas.id, priya.id], belongs: "", excludes: "", ...input }); return (saved.milestone ?? saved) as Row; };
const spring = await milestone({ title: "Ready for spring orders", outcome: "The shop can take four times its usual orders without anyone working late.", targetDate: day(34), checks: [{ text: "A guest can order on a phone in under two minutes" }, { text: "Refund rules match what customers are told" }, { text: "The order flow passes the accessibility standard" }] });
const gifts = await milestone({ title: "Plants as gifts", outcome: "People can send a plant to someone else, with a note and no price in the box.", targetDate: day(76), checks: [{ text: "A gift note prints on the packing slip" }, { text: "The buyer picks the delivery day" }] });

const decision = await call(researcher.actor, "context.update", {
    recordId: refunds.id, expectedRevision: refunds.revision ?? 1, owner: priya.id, approvers: [maya.id, jonas.id],
    changes: [{ startLine: 7, removed: ["Refunds are allowed within 14 days of delivery."], added: ["Refunds are allowed within 30 days of delivery."] }],
    rationale: `61% of people who returned a plant noticed the problem in week three, and 48 were refused for being late. A 30-day window covers both. See "${survey.title}".`,
    nextAction: "Maya and Jonas agree or object to the 30-day window.",
    provenance: { originPath: "research/returns-survey.md", type: "research", conversionMethod: "Written from the survey" },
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
await task("guest", { board: "SHOP", by: maya.actor, title: "Let guests check out without an account", status: "in-progress", priority: "high", to: builder.id, due: 5, goal: spring, text: "Follow the Checkout rules. Offer an account after the order, never before.", list: [["Basket works signed out", true], ["Confirmation email reaches guests", true], ["Offer an account on the thank-you page", false]] });
await task("refund", { board: "SHOP", by: priya.actor, title: "Show the refund window at checkout", status: "waiting-on-decision", priority: "high", to: builder.id, due: 9, goal: spring, text: "Use the wording from Refunds and returns, once the window is settled.", more: { decisions: [{ decision: proposal.id, blocking: true }] } });
await task("keyboard", { board: "SHOP", by: tester.actor, title: "Delivery date picker cannot be used with a keyboard", status: "in-review", type: "bug", priority: "urgent", to: jonas.id, due: 1, goal: spring, text: "Arrow keys scroll the page instead of moving between days." });
await task("frost", { board: "SHOP", by: priya.actor, title: "Say when a frost hold ends", status: "todo", to: maya.id, due: 12, goal: spring, text: "Two customers thought their order was canceled. Show the next date we expect to ship." });
await task("photos", { board: "SHOP", by: jonas.actor, title: "Serve smaller plant photos on phones", status: "in-progress", to: maya.id, due: 3, goal: spring });
await task("ideal", { board: "SHOP", by: maya.actor, title: "Add iDEAL for Dutch customers", status: "done", to: builder.id, goal: spring });
await task("basket", { board: "SHOP", by: jonas.actor, title: "Keep the basket after signing in", status: "done", type: "bug", to: builder.id, goal: spring });
await task("audit", { board: "SHOP", by: jonas.actor, title: "Run the order flow with a screen reader", status: "done", type: "request", to: tester.id, goal: spring });
await task("note", { board: "SHOP", by: priya.actor, title: "Print a gift note on the packing slip", status: "backlog", due: 48, goal: gifts });
await task("price", { board: "SHOP", by: priya.actor, title: "Leave the price off gift orders", status: "backlog", due: 52, goal: gifts });
await task("replies", { board: "CARE", by: priya.actor, title: "Rewrite the refund replies", status: "waiting-on-decision", type: "to-do", to: priya.id, due: 11, goal: spring, text: "They still quote the old window.", more: { decisions: [{ decision: proposal.id, blocking: true }] } });
await task("late", { board: "CARE", by: researcher.actor, title: "Contact the 48 people we refused", status: "todo", type: "request", priority: "high", to: priya.id, due: 14 });
await task("care", { board: "CARE", by: priya.actor, title: "Write care cards for five new plants", status: "in-progress", type: "to-do", to: researcher.id, due: 7 });

const comment = (by: Actor, name: string, body: string) => call(by, "tasks.comment", { boardId: tasks[name].board_id, taskId: tasks[name].id, body });
await comment(builder.actor, "guest", "The basket and the email both work signed out. The account offer is next. @maya, should it sit above or below the delivery date?");
await comment(maya.actor, "guest", "Below. The date is what people look for first.");
await comment(tester.actor, "keyboard", "Fixed in the latest build. I placed an order with only the keyboard, on a phone size and a laptop size. @jonas, ready for you to check.");
await comment(builder.actor, "refund", "I have the layout ready. I will add the wording when the refund decision is settled.");

const current = (await read(maya.actor, "milestones.get", { milestoneId: spring.id })) as Row, goal = current.milestone ?? current;
await call(maya.actor, "milestones.activate", { milestoneId: goal.id, expectedVersion: goal.version, reason: "Spring orders start in five weeks." });
for (const voter of [jonas, priya]) {
    const open = ((await read(voter.actor, "milestones.get", { milestoneId: spring.id })) as Row).requests.find((r: Row) => r.state === "open");
    if (open) await call(voter.actor, "milestones.vote", { requestId: open.id, vote: "approve" });
}
// Jonas has agreed. Maya has not, so signing in as Maya shows a decision waiting for her.
await call(jonas.actor, "context.vote", { proposalId: proposal.id, revision: proposal.revision, policyRevision: proposal.policy_revision ?? proposal.policyRevision, baseRevision: proposal.base_revision ?? proposal.baseRevision, decision: "approve", reason: "A month is easy to explain, and we already refund most of these anyway." });

if (process.env.POC_STORAGE_DRIVER === "local") {
    const poc = await call(priya.actor, "pocs.create", { boardId: boards.SHOP.id, title: "Gift checkout", description: "One extra step: who it is for, a note and a delivery day." });
    const page = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Send as a gift</title><style>body{margin:0;font:17px/1.5 system-ui;background:#f1f5ee;color:#1f3527}main{max-width:460px;margin:7vh auto;background:#fff;padding:32px;border-radius:18px}h1{margin:0 0 6px;font-size:30px}label{display:block;margin-top:18px;font-weight:600}input,textarea{box-sizing:border-box;width:100%;margin-top:6px;padding:11px;font:inherit;border:1px solid #a9bba9;border-radius:9px}button{margin-top:24px;width:100%;padding:14px;font:inherit;font-weight:700;border:0;border-radius:9px;background:#2f6b45;color:#fff}</style><main><h1>Send it as a gift</h1><p>We leave the price out of the box.</p><label>Who is it for?<input value="Noor"></label><label>Your note<textarea rows="3">Happy new home! Water me on Sundays.</textarea></label><label>Delivery day<input type="date" value="${day(8)}"></label><button>Continue to payment</button></main></html>`;
    await checkin(priya.actor, poc.id, await pack([{ path: "index.html", bytes: Buffer.from(page) }]), { baseRevision: 0, summary: "First version", idempotencyKey: randomUUID() });
}
console.log("Sample project ready. Sign in as maya@juniper.example, jonas@juniper.example or priya@juniper.example.");
await database().end();
process.exit(0);
