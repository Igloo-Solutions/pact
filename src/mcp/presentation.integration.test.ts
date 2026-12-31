import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { database, id } from "@/modules/db";
import { operations } from "@/modules/operations";
import { createBoard, type Board, type Task } from "@/modules/tasks/service";
import { taskDestination } from "@/modules/tasks/references";
import { usageReport } from "@/modules/credentials/store";
import type { Actor } from "@/modules/identity";
import { handleMcpRequest } from "@/lib/mcp-http";
import { publicOrigin } from "@/lib/env";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { redactTaskContext } from "@/modules/visibility";
import { outputSchemas } from "./output-schemas";
import { createMcpServer } from "./tools";
import type { WikiBackend } from "./backend";
import TaskPermalink from "@/app/(wiki)/t/[key]/page";

const viewer = vi.hoisted(() => ({ id: "", role: "admin" }));
vi.mock("@/lib/private-access", () => ({ requireWikiUser: async () => viewer }));
vi.mock("@/lib/authenticate", () => ({ authenticateRequest: async () => ({ userId: viewer.id, keyId: "presentation-" + viewer.id }) }));
vi.mock("@/mcp/http", () => ({ handleStreamableMcp: async () => Response.json({}) }));

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("MCP presentation", () => {
    let actor: Actor, board: Board;
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Isolated local *_test database required");
        vi.stubEnv("DATABASE_URL", uri.toString());
        vi.stubEnv("PACT_SESSION_SECRET", id() + id());
        vi.stubEnv("WIKI_PUBLIC_ORIGIN", "https://pact.test");
        viewer.id = String((await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'admin',false) RETURNING id", [id() + "@synthetic.invalid"])).rows[0].id);
        actor = { userId: viewer.id, role: "admin", scopes: [], sectionScopes: [] };
        board = await createBoard(actor, { key: "P" + id().slice(0, 8).toUpperCase(), name: "Presentation", timezone: "UTC", idempotencyKey: id() });
    });
    afterAll(async () => {
        await database().end();
        delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool;
        vi.unstubAllEnvs();
    });

    it("links replays at the current origin and keeps nested summaries compact", async () => {
        const input = { boardId: board.id, schemaVersion: board.schema_version, patch: { title: "Presentation parent" }, idempotencyKey: id() };
        const parent = await operations["tasks.create"](actor, input) as Task;
        vi.stubEnv("WIKI_PUBLIC_ORIGIN", "https://changed.test/");
        expect(await operations["tasks.create"](actor, input)).toMatchObject({ webUrl: "https://changed.test/t/" + parent.task_key });
        vi.stubEnv("WIKI_PUBLIC_ORIGIN", "https://pact.test");
        const child = await operations["tasks.create"](actor, { ...input, patch: { title: "Nested example", parentId: parent.id }, idempotencyKey: id() }) as Task;
        const webUrl = publicOrigin() + "/t/" + child.task_key;
        expect(await operations["tasks.get"](actor, { boardId: board.id, taskId: parent.id })).toMatchObject({ subtasks: [{ webUrl }] });
        const page = await operations["tasks.list"](actor, { boardId: board.id, forMember: viewer.id, summary: true, nested: true }) as { nestedSubtasks: object[] };
        expect(page).toMatchObject({ summary: true, total: 1, matchTotal: 2, data: [{ key: parent.task_key }], nestedSubtasks: [{ key: child.task_key, parentKey: parent.task_key, webUrl }] });
        expect(Object.keys(page.nestedSubtasks[0]).sort()).toEqual(["assigneeId", "availableTo", "dueDate", "id", "key", "parentKey", "priorityId", "statusId", "title", "version", "webUrl"]);
    });

    it("returns real results that match the schemas it publishes, for full and restricted readers", async () => {
        const write = (patch: object) => operations["tasks.create"](actor, { boardId: board.id, schemaVersion: board.schema_version, patch, idempotencyKey: id() }) as Promise<Task>;
        const parent = await write({ title: "Contract parent" });
        await write({ title: "Contract child", parentId: parent.id });
        await operations["tasks.comment"](actor, { boardId: board.id, taskId: parent.id, body: "A comment", idempotencyKey: id() });
        await operations["context.capture"](actor, { title: "Contract source", body: "Structured contract evidence", provenance: { originPath: "synthetic/contract.md", type: "test", conversionMethod: "Synthetic text" }, idempotencyKey: id() });
        const server = createMcpServer({} as WikiBackend, actor), [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "structured-test", version: "0" });
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
        await client.listTools(); // Makes the client check each result against its published schema too.
        const task = { boardId: board.id, taskId: parent.task_key };
        const calls: [string, object][] = [
            ["tasks.list", { boardId: board.id }], ["tasks.list", { boardId: board.id, nested: true }], ["tasks.list", { boardId: board.id, summary: true, nested: true }],
            ["tasks.get", task], ["tasks.history", { ...task, kind: "comments" }], ["tasks.history", { ...task, kind: "activity" }], ["context.search", { query: "contract" }],
        ];
        for (const [name, input] of calls) {
            const result = await client.callTool({ name, arguments: { input } }), text = (result.content as { text: string }[])[0].text;
            expect(result.isError, name + " " + text).toBeFalsy();
            expect(result.structuredContent, name).toEqual(JSON.parse(text));
            // Readers without documentation access get the same shape with knowledge cut out of it.
            expect(outputSchemas[name].safeParse(redactTaskContext(JSON.parse(text))).error, name).toBeUndefined();
        }
        await client.close(); await server.close();
    });

    it("redirects a signed-in reader and hides both unknown and inaccessible keys", async () => {
        const task = await operations["tasks.create"](actor, { boardId: board.id, schemaVersion: board.schema_version, patch: { title: "Permalink example" }, idempotencyKey: id() }) as Task;
        const open = (key: string) => TaskPermalink({ params: Promise.resolve({ key }) });
        await expect(open(task.task_key)).rejects.toMatchObject({ digest: expect.stringContaining("/tasks?boardId=" + board.id + "&taskId=" + task.id) });
        await expect(open("MISSING-99999999")).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
        const keyId = id();
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,all_boards) VALUES('Restricted',$1,'unusable',$2,false) RETURNING id", [keyId, viewer.id])).rows[0];
        await database().query('INSERT INTO api_keys_scopes("order",parent_id,value) VALUES(1,$1,\'tasks:read\')', [key.id]);
        expect(await taskDestination({ ...actor, keyId }, task.task_key)).toBeNull();
        await database().query("UPDATE users SET disabled=true WHERE id=$1", [viewer.id]);
        try { await expect(open(task.task_key)).rejects.toMatchObject({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }); }
        finally { await database().query("UPDATE users SET disabled=false WHERE id=$1", [viewer.id]); }
    });

    it("persists bounded initialization and per-request metadata", async () => {
        const client = id() + "x".repeat(120);
        const request = (method: string) => handleMcpRequest(new Request("https://pact.test/mcp", {
            method: "POST", headers: { authorization: "Bearer synthetic", "user-agent": "a".repeat(250), "mcp-protocol-version": "2025-11-25" },
            body: JSON.stringify({ method, params: { clientInfo: { name: client, version: "3" }, protocolVersion: "2025-06-18",
                capabilities: { elicitation: { form: {}, url: {} }, extensions: { "io.modelcontextprotocol/ui": {} }, sampling: {}, roots: {} } } }),
        }));
        await request("initialize");
        await request("tools/list");
        const { apps, events } = await usageReport();
        expect(apps).toContainEqual(expect.objectContaining({ name: client.slice(0, 100), version: "3", protocol: "2025-06-18", ui: true }));
        const mine = events.filter(event => event.keyId === "presentation-" + viewer.id);
        expect(mine).toHaveLength(2);
        expect(mine[0]).toMatchObject({ clientName: undefined, userAgent: "a".repeat(200), protocolVersion: "2025-11-25" });
        expect(mine[1]).toMatchObject({ clientName: client.slice(0, 100), capabilities: ["form", "url", "ui", "sampling", "roots"] });
    });
});
