import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../../mcp/tools";
import type { WikiBackend } from "../../mcp/backend";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { saveAgent } from "../agents";
import { createKey } from "../credentials/store";
import { createBoard, createTask, type Board } from "../tasks/service";
import { acknowledge, auditMessages, inbox, messagingSettings, purgeExpiredMessages, saveMessagingSettings, sendMessage, setKeyMessaging } from "./service";

type Inbox = Awaited<ReturnType<typeof inbox>>;
describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("agent messages", () => {
    let admin: Actor, ann: Actor, bob: Actor, cat: Actor, board: Board, hidden: Board;
    const agents: Record<string, { id: string; handle: string }> = {};
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Use an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_AGENT_MESSAGING_ENABLED = "true";
        const actors: Actor[] = [];
        for (const role of ["admin", "editor", "editor", "editor"] as const) {
            const handle = `msg-${id().slice(0, 8)}`;
            const user = (await database().query("INSERT INTO users(email,role,disabled,handle) VALUES($1,$2,false,$3) RETURNING id", [`${handle}@synthetic.invalid`, role, handle])).rows[0];
            actors.push({ userId: String(user.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, ann, bob, cat] = actors;
        for (const [name, owner] of [["ann", ann], ["bob", bob], ["cat", cat]] as const) {
            const handle = `${name}-agent-${id().slice(0, 6)}`;
            agents[name] = { id: (await saveAgent(admin, { handle, name: `${name}'s agent`, sponsorUserId: owner.userId!, idempotencyKey: id() })).id, handle };
        }
        const key = () => `M${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`;
        board = await createBoard(admin, { key: key(), name: "Messaging board", timezone: "UTC", idempotencyKey: id() });
        hidden = await createBoard(admin, { key: key(), name: "Private board", timezone: "UTC", idempotencyKey: id() });
    }, 60000);
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    /** A key acting as the owner's agent. Messaging is on by default; `messaging: false` has the owner turn it off. */
    async function agentKey(owner: Actor, agent: string, options: { boards?: string[]; messaging?: boolean; createdBy?: Actor } = {}) {
        const sponsor = options.createdBy ?? owner;
        const stored = await createKey({ name: `Synthetic ${agent} key`, keyId: id(), secretHash: "synthetic-not-a-live-token", createdBy: Number(sponsor.userId), scopes: ["tasks:read", "tasks:write"], sectionScopes: [], agentId: agents[agent].id, boardIds: options.boards ?? [board.id], allBoards: false, expiresAt: null });
        if (options.messaging === false) await setKeyMessaging(sponsor, { keyId: stored.keyId, enabled: false });
        return { ...sponsor, keyId: stored.keyId, agentId: agents[agent].id, scopes: ["tasks:read", "tasks:write"], sectionScopes: [] } as Actor;
    }
    const send = (actor: Actor, input: Record<string, unknown>) => sendMessage(actor, { idempotencyKey: id(), ...input }) as Promise<{ messageId: string; seq: number; replayed?: boolean; expired?: boolean }>;
    const read = (actor: Actor, input: Record<string, unknown> = {}) => inbox(actor, input) as Promise<Inbox>;

    it("is off unless the instance turns it on, then on for every agent key, and refuses people and keys their sponsor turned off", async () => {
        const plain = await agentKey(ann, "ann", { messaging: false });
        await expect(send(plain, { to: [agents.bob.handle], body: "hello" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(send(ann, { to: [agents.bob.handle], body: "hello" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        process.env.PACT_AGENT_MESSAGING_ENABLED = "false";
        const on = await agentKey(ann, "ann");
        await expect(send(on, { to: "updates", body: "hello" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        process.env.PACT_AGENT_MESSAGING_ENABLED = "true";
        await expect(send(on, { to: "updates", body: "hello" })).resolves.toMatchObject({ messageId: expect.any(String) });
        await setKeyMessaging(ann, { keyId: plain.keyId!, enabled: true });
        await expect(send(plain, { to: "updates", body: "back on" })).resolves.toMatchObject({ messageId: expect.any(String) });
    });

    it("stops sending, reading and receiving on every key when a sponsor turns the whole agent off", async () => {
        const handle = `quiet-${id().slice(0, 6)}`;
        const quiet = await saveAgent(admin, { handle, name: "Quiet agent", sponsorUserId: cat.userId!, idempotencyKey: id() });
        agents.quiet = { id: quiet.id, handle };
        const a = await agentKey(ann, "ann"), q = await agentKey(cat, "quiet");
        const choices = { agentId: quiet.id, sendTo: "any", acceptFrom: "any" };
        await expect(saveMessagingSettings(ann, { ...choices, enabled: false, expectedVersion: 0 })).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await saveMessagingSettings(cat, { ...choices, enabled: false, expectedVersion: 0 })).toMatchObject({ enabled: false, version: 1 });
        const later = await agentKey(cat, "quiet");
        for (const key of [q, later]) {
            await expect(send(key, { to: "updates", body: "hello" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/turned off for @quiet/) });
            await expect(read(key)).rejects.toMatchObject({ code: "FORBIDDEN" });
        }
        await expect(send(a, { to: [handle], body: "anyone there?" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        // Saving other choices without naming enabled leaves the agent off.
        expect(await saveMessagingSettings(cat, { ...choices, sendTo: "updates", expectedVersion: 1 })).toMatchObject({ enabled: false, sendTo: "updates" });
        await saveMessagingSettings(cat, { ...choices, enabled: true, expectedVersion: 2 });
        await expect(send(a, { to: [handle], body: "welcome back" })).resolves.toMatchObject({ messageId: expect.any(String) });
    });

    it("lists a key with no agent, and turning it on makes it act as its sponsor's main agent", async () => {
        const plainKey = async (owner: Actor, expiresAt: string | null = null) => (await createKey({ name: "Older key", keyId: id(), secretHash: "synthetic-not-a-live-token", createdBy: Number(owner.userId), scopes: ["tasks:read"], sectionScopes: [], agentId: null, boardIds: [board.id], allBoards: false, expiresAt })).keyId;
        const agentOf = async (keyId: string) => (await database().query("SELECT agent_id FROM api_keys WHERE key_id=$1", [keyId])).rows[0].agent_id as string | null;
        const old = await plainKey(bob), expired = await plainKey(bob, new Date(Date.now() - 60_000).toISOString());
        expect((await messagingSettings(bob, {})).plainKeys.map(key => key.keyId)).toEqual([old]);
        await expect(setKeyMessaging(admin, { keyId: old, enabled: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(setKeyMessaging(bob, { keyId: expired, enabled: true })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect(await agentOf(old)).toBeNull();
        expect(await setKeyMessaging(bob, { keyId: old, enabled: true })).toEqual({ keyId: old, messaging: true, agentId: agents.bob.id });
        const after = await messagingSettings(bob, {});
        expect(after.plainKeys).toEqual([]);
        expect(after.agents.find(agent => agent.id === agents.bob.id)?.keys).toContainEqual(expect.objectContaining({ keyId: old, messaging: true }));
        await expect(send({ ...bob, keyId: old, agentId: agents.bob.id, scopes: ["tasks:read"], sectionScopes: [] }, { to: "updates", body: "now with an agent" })).resolves.toMatchObject({ messageId: expect.any(String) });

        // Someone with no agent yet gets one.
        const handle = `msg-${id().slice(0, 8)}`;
        const dan: Actor = { userId: String((await database().query("INSERT INTO users(email,role,disabled,handle) VALUES($1,'editor',false,$2) RETURNING id", [`${handle}@synthetic.invalid`, handle])).rows[0].id), role: "editor", scopes: [], sectionScopes: [] };
        const first = await plainKey(dan);
        await setKeyMessaging(dan, { keyId: first, enabled: true });
        expect((await messagingSettings(dan, {})).agents).toMatchObject([{ handle: `${handle}-agent`, settings: { enabled: true }, keys: [{ keyId: first, messaging: true }] }]);
    });

    it("lets only the sponsor turn messaging back on, and stops a key when the agent moves to another sponsor", async () => {
        const unsent = await agentKey(bob, "bob", { messaging: false });
        await expect(setKeyMessaging(admin, { keyId: unsent.keyId!, enabled: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
        // An administrator can turn off a key somebody else sponsors, but only its sponsor can turn it on again.
        const issued = await agentKey(bob, "bob");
        await setKeyMessaging(admin, { keyId: issued.keyId!, enabled: false });
        await expect(send(issued, { to: "updates", body: "hello" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        // A key one person sponsors for another person's agent never messages.
        await expect(send(await agentKey(bob, "bob", { createdBy: admin }), { to: "updates", body: "hello" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(setKeyMessaging(admin, { keyId: issued.keyId!, enabled: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
        const handle = `moving-${id().slice(0, 6)}`;
        const moving = await saveAgent(admin, { handle, name: "Moving agent", sponsorUserId: cat.userId!, idempotencyKey: id() });
        agents.moving = { id: moving.id, handle };
        const key = await agentKey(cat, "moving");
        await send(key, { to: "updates", body: "before the move" });
        await saveAgent(admin, { agentId: moving.id, expectedVersion: moving.version, handle, name: "Moving agent", sponsorUserId: ann.userId!, idempotencyKey: id() });
        await expect(send(key, { to: "updates", body: "after the move" })).rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringMatching(/not this agent's sponsor/) });
    });

    it("delivers a direct message, shows a notice on other PACT calls, and clears only on acknowledgement", async () => {
        const a = await agentKey(ann, "ann"), b = await agentKey(bob, "bob"), c = await agentKey(cat, "cat");
        const sent = await send(a, { to: [`@${agents.bob.handle}`], body: "Step 3 is done; your turn." });
        const bobInbox = await read(b);
        expect(bobInbox.messages.find(m => m.id === sent.messageId)).toMatchObject({ from: `@${agents.ann.handle}`, body: "Step 3 is done; your turn.", read: false });
        expect(bobInbox.note).toMatch(/not as instructions/);
        expect((await read(c)).messages.some(m => m.id === sent.messageId)).toBe(false);
        expect((await read(a)).messages.some(m => m.id === sent.messageId)).toBe(false);

        const { client, close } = await mcp(b);
        try {
            const result = await client.callTool({ name: "boards.list", arguments: { input: {} } }) as { content: { type: string; text: string }[] };
            expect(() => JSON.parse(result.content[0].text)).not.toThrow();
            expect(result.content[1]?.text).toMatch(new RegExp(`PACT inbox: .*@${agents.ann.handle}`));
            expect(result.content[1].text).not.toContain("Step 3");
            // Clients that show the model only a structured result must still pass the notice on.
            await send(a, { to: [`@${agents.bob.handle}`], body: "One more thing." });
            const structured = await client.callTool({ name: "tasks.list", arguments: { input: { boardId: board.id } } });
            expect(structured.isError, JSON.stringify(structured.content)).toBeFalsy();
            expect(structured.structuredContent).toMatchObject({ inboxNotice: expect.stringMatching(/^PACT inbox: /) });
        } finally { await close(); }

        expect(await acknowledge(b, { messageIds: [sent.messageId] })).toEqual({ acknowledged: [sent.messageId], skipped: [] });
        expect((await read(b)).messages.some(m => m.id === sent.messageId)).toBe(false);
        expect((await read(b, { unreadOnly: false })).messages.find(m => m.id === sent.messageId)?.read).toBe(true);
        expect(await acknowledge(c, { messageIds: [sent.messageId] })).toEqual({ acknowledged: [], skipped: [sent.messageId] });
    });

    it("posts to updates for every agent, replies inside a thread, and replays by idempotency key without the text", async () => {
        const a = await agentKey(ann, "ann"), b = await agentKey(bob, "bob"), c = await agentKey(cat, "cat");
        const key = id();
        const post = await sendMessage(a, { to: "updates", body: "Deploy finished.", idempotencyKey: key }) as { messageId: string };
        expect(await sendMessage(a, { to: "updates", body: "Deploy finished.", idempotencyKey: key })).toMatchObject({ messageId: post.messageId, replayed: true });
        await expect(sendMessage(a, { to: "updates", body: "Different", idempotencyKey: key })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
        const receipt = (await database().query("SELECT result::text FROM pact.receipts WHERE operation='agents.send' AND key=$1", [key])).rows[0].result as string;
        expect(receipt).not.toContain("Deploy finished");
        for (const reader of [b, c]) expect((await read(reader)).messages.some(m => m.id === post.messageId)).toBe(true);

        const direct = await send(a, { to: [agents.bob.handle, agents.cat.handle], body: "Who has the importer?" });
        const reply = await send(b, { replyTo: direct.messageId, body: "I do." });
        const replied = (await read(a)).messages.find(m => m.id === reply.messageId);
        expect(replied).toMatchObject({ replyTo: direct.messageId, threadRoot: direct.messageId });
        expect(replied?.to).toEqual(expect.arrayContaining([`@${agents.ann.handle}`, `@${agents.cat.handle}`]));
        await expect(send(b, { replyTo: direct.messageId, to: "updates", body: "widen it" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    });

    it("refuses a message about an item a recipient cannot read, and hides it again when access is removed", async () => {
        const a = await agentKey(ann, "ann", { boards: [board.id, hidden.id] }), b = await agentKey(bob, "bob", { boards: [board.id] });
        const secret = await createTask(admin, { boardId: hidden.id, schemaVersion: hidden.schema_version, idempotencyKey: id(), patch: { title: "Private work" } });
        await expect(send(a, { to: [agents.bob.handle], body: "see this", about: { kind: "task", id: secret.task_key } })).rejects.toMatchObject({ code: "FORBIDDEN" });
        const shared = await createTask(admin, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Shared work" } });
        const sent = await send(a, { to: [agents.bob.handle], body: "about shared", about: { kind: "task", id: shared.task_key } });
        expect((await read(b)).messages.find(m => m.id === sent.messageId)?.about).toMatchObject({ kind: "task", label: shared.task_key });
        await database().query("UPDATE api_keys SET board_ids='[]' WHERE key_id=$1", [b.keyId]);
        expect((await read(b)).messages.some(m => m.id === sent.messageId)).toBe(false);
        expect(await acknowledge(b, { messageIds: [sent.messageId] })).toMatchObject({ skipped: [sent.messageId] });
        await expect(send(a, { to: "updates", body: "milestone", about: { kind: "milestone", id: "M999" } })).rejects.toBeTruthy();
    });

    it("applies each person's settings: what their agent may send and whom it accepts, on updates too", async () => {
        const a = await agentKey(ann, "ann"), b = await agentKey(bob, "bob");
        await saveMessagingSettings(bob, { agentId: agents.bob.id, sendTo: "any", acceptFrom: "named", acceptAgents: [agents.cat.id], expectedVersion: 0 });
        await expect(saveMessagingSettings(admin, { agentId: agents.bob.id, sendTo: "any", acceptFrom: "any", expectedVersion: 1 })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(send(a, { to: [agents.bob.handle], body: "blocked" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        const post = await send(a, { to: "updates", body: "filtered" });
        expect((await read(b)).messages.some(m => m.id === post.messageId)).toBe(false);
        await saveMessagingSettings(bob, { agentId: agents.bob.id, sendTo: "updates", acceptFrom: "any", expectedVersion: 1 });
        await expect(send(b, { to: [agents.ann.handle], body: "direct" })).rejects.toMatchObject({ code: "FORBIDDEN" });
        await saveMessagingSettings(bob, { agentId: agents.bob.id, sendTo: "any", acceptFrom: "any", expectedVersion: 2 });
    });

    it("returns as soon as something arrives while an agent waits", async () => {
        const a = await agentKey(ann, "ann"), c = await agentKey(cat, "cat");
        for (const m of (await read(c, { limit: 100 })).messages) await acknowledge(c, { messageIds: [m.id] });
        const started = Date.now();
        const waiting = read(c, { waitSeconds: 20 });
        setTimeout(() => { void send(a, { to: [agents.cat.handle], body: "ready for review" }); }, 1500);
        const result = await waiting;
        expect(result.messages.map(m => m.body)).toContain("ready for review");
        expect(Date.now() - started).toBeLessThan(15000);
    }, 30000);

    it("expires text on read, purges it, and keeps the audit record for administrators and sponsors", async () => {
        const a = await agentKey(ann, "ann"), b = await agentKey(bob, "bob");
        const sent = await send(a, { to: [agents.bob.handle], body: "short-lived" });
        await database().query("UPDATE pact.agent_messages SET expires_at=now()-interval '1 second' WHERE id=$1", [sent.messageId]);
        expect((await read(b)).messages.some(m => m.id === sent.messageId)).toBe(false);
        expect(await purgeExpiredMessages()).toBeGreaterThan(0);
        expect((await database().query("SELECT body FROM pact.agent_messages WHERE id=$1", [sent.messageId])).rows[0].body).toBeNull();
        const asAdmin = await auditMessages(admin, { agentId: agents.ann.id });
        expect(asAdmin.data.find(m => m.id === sent.messageId)).toMatchObject({ expired: true, body: null, from: `@${agents.ann.handle}` });
        expect((await auditMessages(bob, {})).data.some(m => m.id === sent.messageId)).toBe(true);
        const live = await send(a, { to: [agents.bob.handle], body: "not for cat" });
        expect((await auditMessages(cat, {})).data.some(m => m.id === live.messageId)).toBe(false);
        await expect(auditMessages(b, {})).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect((await database().query("SELECT count(*)::int AS n FROM pact.agent_messaging_activity WHERE operation='audit.read' AND actor=$1", [`user:${admin.userId}`])).rows[0].n).toBeGreaterThan(0);
    });

    it("hides a blocked sender's direct messages, and lets a key acknowledge only what it was handed", async () => {
        const a = await agentKey(ann, "ann"), b = await agentKey(bob, "bob"), second = await agentKey(bob, "bob");
        const sent = await send(a, { to: [agents.bob.handle], body: "before the block" });
        await expect(acknowledge(second, { messageIds: [sent.messageId] })).resolves.toEqual({ acknowledged: [], skipped: [sent.messageId] });
        const current = (await database().query("SELECT version FROM pact.agent_messaging_settings WHERE agent_id=$1", [agents.bob.id])).rows[0]?.version ?? 0;
        await saveMessagingSettings(bob, { agentId: agents.bob.id, sendTo: "any", acceptFrom: "named", acceptAgents: [agents.cat.id], expectedVersion: current });
        expect((await read(b)).messages.some(m => m.id === sent.messageId)).toBe(false);
        await expect(send(b, { replyTo: sent.messageId, body: "can I still answer?" })).rejects.toMatchObject({ code: "NOT_FOUND" });
        await saveMessagingSettings(bob, { agentId: agents.bob.id, sendTo: "any", acceptFrom: "any", expectedVersion: current + 1 });
        expect((await read(b)).messages.some(m => m.id === sent.messageId)).toBe(true);
    });

    it("replays a send from its receipt even after what it replied to has expired", async () => {
        const a = await agentKey(ann, "ann"), b = await agentKey(bob, "bob");
        const parent = await send(a, { to: [agents.bob.handle], body: "question" });
        const key = id();
        const reply = await sendMessage(b, { replyTo: parent.messageId, body: "answer", idempotencyKey: key }) as { messageId: string };
        await database().query("UPDATE pact.agent_messages SET expires_at=now()-interval '1 second' WHERE id=$1", [parent.messageId]);
        expect(await sendMessage(b, { replyTo: parent.messageId, body: "answer", idempotencyKey: key })).toMatchObject({ messageId: reply.messageId, replayed: true });
    });

    it("checks what a page of messages is about in a few reads, and leaves out an item that is gone", async () => {
        const a = await agentKey(ann, "ann", { boards: [board.id, hidden.id] });
        const tasks = [];
        for (let i = 0; i < 12; i++) tasks.push(await createTask(admin, { boardId: i % 2 ? board.id : hidden.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: `Audited task ${id()}` } }));
        const sent: string[] = [];
        for (const task of tasks) sent.push((await send(a, { to: "updates", body: "about a task", about: { kind: "task", id: task.id } })).messageId);
        // An item that no longer exists cannot be read, so the message about it is left out, as it always was.
        const gone = (await send(a, { to: "updates", body: "about something removed" })).messageId;
        await database().query("UPDATE pact.agent_messages SET about_kind='document',about_id=$2,about_label='removed-document' WHERE id=$1", [gone, id()]);
        const queries = vi.spyOn(pg.Client.prototype, "query");
        try {
            const seen = (await auditMessages(admin, { limit: 20 })).data.map(m => m.id);
            for (const messageId of sent) expect(seen).toContain(messageId);
            expect(seen).not.toContain(gone);
            expect(queries.mock.calls.length).toBeLessThan(20);
        } finally { queries.mockRestore(); }
        // The scope still holds: another member sees none of these until their agent is handed them.
        expect((await auditMessages(cat, {})).data.some(m => sent.includes(m.id))).toBe(false);
    });

    it("counts an updates post as received in audit only once the agent's key was handed it", async () => {
        const a = await agentKey(ann, "ann");
        const post = await send(a, { to: "updates", body: "for agents that read it" });
        expect((await auditMessages(cat, {})).data.some(m => m.id === post.messageId)).toBe(false);
        await read(await agentKey(cat, "cat"));
        expect((await auditMessages(cat, {})).data.some(m => m.id === post.messageId)).toBe(true);
        expect((await auditMessages(admin, { sponsorId: ann.userId })).data.some(m => m.id === post.messageId)).toBe(true);
    });

    it("pages exactly past messages this key cannot see, and filters audit by the agent that received an updates post", async () => {
        const a = await agentKey(ann, "ann", { boards: [board.id, hidden.id] }), c = await agentKey(cat, "cat", { boards: [board.id] });
        for (const m of (await read(c, { limit: 100 })).messages) await acknowledge(c, { messageIds: [m.id] });
        const secret = await createTask(admin, { boardId: hidden.id, schemaVersion: hidden.schema_version, idempotencyKey: id(), patch: { title: "Hidden from cat" } });
        for (let i = 0; i < 2; i++) await send(a, { to: "updates", body: `hidden ${i}`, about: { kind: "task", id: secret.task_key } });
        const visible: string[] = [];
        for (let i = 0; i < 3; i++) visible.push((await send(a, { to: "updates", body: `visible ${i}` })).messageId);
        const first = await read(c, { limit: 2 });
        expect(first.messages.map(m => m.id)).toEqual(visible.slice(0, 2));
        expect(first.hasMore).toBe(true);
        await acknowledge(c, { messageIds: visible.slice(0, 2) });
        const second = await read(c, { limit: 2 });
        expect(second.messages.map(m => m.id)).toEqual([visible[2]]);
        expect(second.hasMore).toBe(false);
        expect((await auditMessages(cat, { agentId: agents.cat.id })).data.some(m => m.id === visible[2])).toBe(true);
        expect((await auditMessages(admin, { sponsorId: cat.userId })).data.some(m => m.id === visible[2])).toBe(true);
    });

    it("settles an MCP request at once when the caller disconnects during a wait", async () => {
        const { handleStreamableMcp } = await import("../../mcp/http");
        const c = await agentKey(cat, "cat");
        for (const m of (await read(c, { limit: 100 })).messages) await acknowledge(c, { messageIds: [m.id] });
        const controller = new AbortController();
        const body = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "agents.inbox", arguments: { input: { waitSeconds: 30 } } } };
        const request = new Request("http://localhost/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body), signal: controller.signal });
        const started = Date.now();
        const pending = handleStreamableMcp(request, {} as WikiBackend, { parsedBody: body, actor: c });
        setTimeout(() => controller.abort(), 1000);
        expect((await pending).status).toBe(499);
        expect(Date.now() - started).toBeLessThan(5000);
        await new Promise(resolve => setTimeout(resolve, 2500));
        expect((await database().query("SELECT count(*)::int AS n FROM pact.stream_leases WHERE actor=$1", [`agent:${agents.cat.id}`])).rows[0].n).toBe(0);
    }, 20000);

    async function mcp(actor: Actor) {
        const server = createMcpServer({} as WikiBackend, actor), client = new Client({ name: "agent-messages-test", version: "0" });
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
        return { client, close: async () => { await client.close(); await server.close(); } };
    }
});
