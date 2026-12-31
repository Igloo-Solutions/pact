import { operations, readOperations } from "@/modules/operations";
import { SIDE_EFFECT_READS, toolMetadata } from "./tool-metadata";
import { describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { WikiBackend } from "./backend";
import { GlobalsBackend } from "./globals-backend";
import { MAX_TOOL_INPUT_ELEMENTS, createMcpServer } from "./tools";
import { compactSchema } from "./tool-list";
import { inputSchemas } from "./input-schemas";
import { outputSchemas } from "./output-schemas";
import { DomainError } from "@/modules/db";

// Calls here reach stubbed handlers, never a database.
vi.mock("@/modules/rate-limit", async original => ({ ...await original<typeof import("@/modules/rate-limit")>(), rateLimit: async () => undefined }));

describe("MCP tool listing", () => {
    it("has metadata for exactly the registered operations", () => {
        expect(Object.keys(toolMetadata).sort()).toEqual(Object.keys(operations).sort());
        const reads = Object.entries(toolMetadata).filter(([, metadata]) => metadata.readOnlyHint).map(([name]) => name);
        expect(reads.sort()).toEqual([...readOperations].filter(name => !SIDE_EFFECT_READS.includes(name)).sort());
        for (const name of SIDE_EFFECT_READS) expect(toolMetadata[name as keyof typeof toolMetadata].readOnlyHint, name).toBe(false);
    });

    it("advertises the parameters of every tool, and no legacy wiki collection tools", async () => {
        const server = createMcpServer({} as WikiBackend);
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "tools-test", version: "0" });
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

        const { tools } = await client.listTools();
        const parameters = Object.fromEntries(tools.map((tool) => [
            tool.name,
            Object.keys(tool.inputSchema.properties ?? {}),
        ]));

        expect(tools.length).toBeGreaterThan(0);
        for (const [name, keys] of Object.entries(parameters)) {
            expect(keys, `${name} lists no parameters`).not.toEqual([]);
        }
        expect(parameters["wiki.get_global"]).toEqual(["global"]);
        expect(parameters["wiki.update_global"]).toEqual(["global", "data"]);
        for (const removed of ["wiki.search", "wiki.get", "wiki.ingest", "wiki.publish", "wiki.list_content", "wiki.save_content", "wiki.delete_content"]) {
            expect(parameters[removed], `${removed} is still advertised`).toBeUndefined();
        }
    });
    it("publishes the real parameters of an operation instead of an open object", async () => {
        const server = createMcpServer({} as WikiBackend, { userId: "1", role: "admin", scopes: [], sectionScopes: [] });
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "schema-test", version: "0" });
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

        const tools = (await client.listTools()).tools;
        expect(client.getServerVersion()).toMatchObject({ title: "PACT", websiteUrl: expect.any(String), icons: [
            { src: expect.stringMatching(/\/pact-icon-32\.png$/) }, { src: expect.stringMatching(/\/pact-mark\.svg$/) },
        ] });
        for (const tool of tools) {
            expect(tool.title, tool.name).toBeTruthy();
            expect(tool.annotations).toMatchObject({ readOnlyHint: expect.any(Boolean), destructiveHint: expect.any(Boolean), idempotentHint: expect.any(Boolean), openWorldHint: expect.any(Boolean) });
        }
        expect(tools.find(tool => tool.name === "milestones.drop")).toMatchObject({ title: "Drop milestone", annotations: { destructiveHint: true, readOnlyHint: false } });
        expect(tools.find(tool => tool.name === "milestones.check")?.annotations?.idempotentHint).toBe(false);
        expect(tools.find(tool => tool.name === "repositories.refresh")?.annotations?.openWorldHint).toBe(true);
        const input = (name: string) => {
            const schema = tools.find(tool => tool.name === name)!.inputSchema as { properties?: Record<string, { properties?: Record<string, unknown>; required?: string[] }> };
            return schema.properties!.input;
        };
        // The four keys a caller was rejected for guessing are now advertised where they belong.
        expect(Object.keys(input("tasks.list").properties ?? {})).toEqual(["boardId", "query", "nested", "forMember", "summary"]);
        // limit and cursor are published inside query, which is where the handler wants them.
        const query = input("tasks.list").properties!.query as { properties?: Record<string, unknown> };
        expect(Object.keys(query.properties ?? {})).toEqual(expect.arrayContaining(["limit", "cursor"]));
        expect(input("tasks.update").required).toEqual(expect.arrayContaining(["boardId", "taskId", "expectedVersion", "schemaVersion"]));
        const patch = input("tasks.update").properties!.patch as { properties?: Record<string, unknown> };
        expect(Object.keys(patch.properties ?? {})).toContain("statusId");
        expect(Object.keys(patch.properties ?? {})).not.toContain("completedAt");
        // What a task waits on is a top-level set beside decisions, optional on both writes, never inside patch.
        for (const name of ["tasks.create", "tasks.update"]) {
            expect(Object.keys(input(name).properties ?? {})).toContain("blockedBy");
            expect(input(name).required ?? []).not.toContain("blockedBy");
        }
        expect(Object.keys(patch.properties ?? {})).not.toContain("blockedBy");
        expect(Object.keys(input("context.read").properties ?? {})).toContain("area");
        // slug became a real selector on 2026-09-20, and the published schema says so.
        expect(Object.keys(input("context.read").properties ?? {})).toContain("slug");
        expect(Object.keys(input("notifications.feed").properties ?? {})).toEqual(["filter", "category", "cursor", "limit"]);
        expect(input("notifications.update").required).toEqual(["action"]);
        expect(input("notifications.configure_in_app").required).toEqual(["expectedVersion"]);
        expect(Object.keys(input("notifications.configure_in_app").properties ?? {})).toContain("releases");
        expect(Object.keys(input("releases.list").properties ?? {})).toEqual(["version", "offset", "limit"]);
        for (const name of ["notifications.feed", "notifications.in_app_settings", "releases.list"]) expect(tools.find(tool => tool.name === name)?.annotations?.readOnlyHint).toBe(true);
        expect(tools.find(tool => tool.name === "notifications.update")?.annotations?.readOnlyHint).toBe(false);
        expect(input("context.propose").required).toContain("documentMode");
        expect(input("context.update").required).toContain("expectedRevision");
        expect(input("context.rename").required).toEqual(["recordId", "title", "expectedMetadataVersion", "idempotencyKey"]);
        expect(input("context.rename_preflight").required).toEqual(["recordId", "title", "expectedMetadataVersion"]);
        expect(input("context.organize").required).toEqual(["recordId", "category", "idempotencyKey"]);
        expect(Object.keys(input("context.organize").properties ?? {})).toContain("expectedMetadataVersion");
        expect(tools.find(tool => tool.name === "context.rename_preflight")?.annotations?.readOnlyHint).toBe(true);
        expect(tools.find(tool => tool.name === "context.rename")?.annotations?.readOnlyHint).toBe(false);
        expect(input("context.preflight").required).toEqual(expect.arrayContaining(["documentMode", "baseRevision"]));
        expect(input("context.review_brief").required).toEqual(["proposalId"]);
        expect(input("context.review_report").required).toEqual(expect.arrayContaining(["proposalId", "expectedRevision", "summary", "recommendation", "humanChoices", "comparisons", "idempotencyKey"]));
        expect(tools.find(tool => tool.name === "context.review_brief")?.annotations?.readOnlyHint).toBe(true);
        expect(tools.find(tool => tool.name === "context.review_report")?.annotations?.readOnlyHint).toBe(false);
        expect(Object.keys(input("context.revise").properties ?? {})).toContain("reviewReportId");
        for (const name of ["context.propose", "context.update", "context.revise", "context.preflight"]) {
            expect(Object.keys(input(name).properties ?? {})).toContain("changes");
            expect(input(name).required ?? []).not.toContain("body");
        }
        expect(Object.keys(input("context.search").properties ?? {})).toEqual(["query", "filter", "history", "offset", "limit"]);
        expect(Object.keys(input("agents.changes").properties ?? {})).toContain("after");
        // context.revise used to be an open object, so a caller learned its ten required fields from rejections.
        expect(input("context.revise").required).toEqual(expect.arrayContaining(["proposalId", "expectedRevision", "baseRevision", "sources", "owner", "nextAction", "reviewOn", "reason", "idempotencyKey"]));
        for (const name of ["context.propose", "context.update", "context.triage", "context.state", "context.apply", "context.capture"]) expect(input(name).required, `${name} publishes no required fields`).toContain("idempotencyKey");
        const view = input("views.save").properties!.definition as { properties?: Record<string, unknown> };
        expect(Object.keys(view.properties ?? {})).toEqual(["query", "columns"]);
    });
    it("names every missing required field in one rejection", async () => {
        const { reviseInput } = await import("@/modules/context/service");
        const result = reviseInput.safeParse({});
        expect(result.success).toBe(false);
        expect(Object.keys(result.error!.flatten().fieldErrors).sort()).toEqual(["baseRevision", "expectedRevision", "idempotencyKey", "nextAction", "owner", "proposalId", "reason", "reviewOn", "sources"]);
    });
    it("offers delegated votes over MCP with the exact revision fields and permission contract", async () => {
        const server = createMcpServer({} as WikiBackend, { userId: "1", role: "admin", scopes: [], sectionScopes: [] });
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "pact-tools-test", version: "0" });
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

        const tools = (await client.listTools()).tools;
        const names = tools.map((tool) => tool.name);
        expect(names).toContain("context.triage");
        expect(names).toContain("context.vote");
        const tool = tools.find(tool => tool.name === "context.vote")!;
        expect(tool.description).toContain("wiki:approve");
        const schema = tool.inputSchema.properties!.input as { required: string[]; additionalProperties: boolean };
        expect(schema.required).toEqual(expect.arrayContaining(["proposalId", "revision", "policyRevision", "baseRevision", "decision", "reason", "idempotencyKey"]));
        expect(schema.additionalProperties).toBe(false);
        await client.close(); await server.close();
    });
    it("describes every milestone tool as acting with the sponsor's rights, never as browser-only", async () => {
        const server = createMcpServer({} as WikiBackend, { userId: "1", role: "editor", scopes: [], sectionScopes: [] });
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "milestone-tools-test", version: "0" });
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
        const tools = (await client.listTools()).tools.filter(tool => tool.name.startsWith("milestones."));
        const writes = ["milestones.save", "milestones.move", "milestones.check", "milestones.activate", "milestones.reach", "milestones.drop", "milestones.resolve", "milestones.place", "milestones.configure", "milestones.withdraw"];
        for (const name of [...writes, "milestones.vote"]) expect(tools.map(tool => tool.name), name).toContain(name);
        for (const tool of tools) {
            expect(tool.description, tool.name).not.toMatch(/browser session only|cannot save them|only people decide/i);
            expect(tool.description, tool.name).not.toContain("PACT milestones.");
        }
        for (const name of writes) expect(tools.find(tool => tool.name === name)!.description, name).toContain("as your sponsor");
        const vote = tools.find(tool => tool.name === "milestones.vote")!;
        expect(vote.description).toContain("your sponsor's own vote");
        expect(vote.description).toContain("never vote for anyone else");
        // Placing takes task keys and a null milestone that sends work back to Triage.
        const place = tools.find(tool => tool.name === "milestones.place")!.inputSchema.properties!.input as { properties: { milestoneId: unknown; items: { items: { properties: Record<string, { type?: string }> } } } };
        expect(JSON.stringify(place.properties.milestoneId)).toContain("null");
        expect(place.properties.items.items.properties.taskId.type).toBe("string");
        const required = (name: string) => (tools.find(tool => tool.name === name)!.inputSchema.properties!.input as { properties: { items: { items: { required?: string[] }; maxItems?: number } } }).properties.items;
        // Bulk forms: tasks by key alone, up to 500, and votes on up to 100 requests at once.
        expect(required("milestones.place").items.required).toEqual(["taskId"]);
        expect(required("milestones.place").maxItems).toBe(500);
        expect(required("milestones.resolve").items.required).toEqual(expect.arrayContaining(["taskId", "action"]));
        expect(required("milestones.resolve").items.required).not.toContain("suggestionId");
        expect(required("milestones.vote").maxItems).toBe(100);
        await client.close(); await server.close();
    });
});

describe("MCP tool contracts", () => {
    const connect = async () => {
        const server = createMcpServer({} as WikiBackend, { userId: "1", role: "admin", scopes: [], sectionScopes: [] });
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "contract-test", version: "0" });
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
        return client;
    };
    const stub = async (name: string, handler: (input: unknown) => unknown, run: (client: Client) => Promise<void>) => {
        const original = operations[name];
        operations[name] = async (_actor, input) => handler(input);
        try { await run(await connect()); } finally { operations[name] = original; }
    };

    it("publishes the schema every operation validates with", () => {
        expect(Object.keys(operations).filter(name => !inputSchemas[name])).toEqual([]);
    });
    it("lists without converter noise and keeps meaningful patterns and bounds", async () => {
        const { tools } = await (await connect()).listTools(), text = JSON.stringify(tools);
        expect(text).not.toContain("[89abAB]");
        expect(text).not.toContain(String(Number.MAX_SAFE_INTEGER));
        const search = tools.find(tool => tool.name === "context.search")!.inputSchema.properties!.input as { properties: Record<string, unknown> };
        expect(search.properties.limit).toMatchObject({ minimum: 1, maximum: 100 });
        expect(compactSchema({ properties: { pattern: { type: "string", pattern: "^a$" }, format: { type: "string", format: "uuid", pattern: "x" } } }))
            .toEqual({ properties: { pattern: { type: "string", pattern: "^a$" }, format: { type: "string", format: "uuid" } } });
        // Some clients load the whole list before every conversation. Raise this knowingly.
        expect(text.length).toBeLessThan(215_000);
    });
    it("accepts a call with no arguments when nothing is required, and a task key where a task is named", async () => {
        await stub("boards.list", input => ({ input }), async client => {
            const result = await client.callTool({ name: "boards.list", arguments: {} });
            expect(result.isError).toBeFalsy();
        });
        await stub("tasks.events", input => ({ input }), async client => {
            const boardId = "3f2b8c1e-5a7d-4e2f-9b1a-0c4d5e6f7a8b";
            for (const input of [{ boardId, taskId: "PACT-40" }, { boardId, taskKey: "PACT-40" }, { boardId }])
                expect((await client.callTool({ name: "tasks.events", arguments: { input } })).isError, JSON.stringify(input)).toBeFalsy();
            const refused = await client.callTool({ name: "tasks.events", arguments: { input: {} } });
            expect(refused.isError).toBe(true);
            expect((refused.content as { text: string }[])[0].text).toMatch(/^MCP error.*Input validation error[\s\S]*boardId/);
        });
    });
    it("returns the same result as text and as structured content, and leaves lists alone", async () => {
        const page = { data: [], total: 0, nextCursor: null, schemaVersion: 3, consistency: "Live" };
        await stub("tasks.list", () => page, async client => {
            await client.listTools(); // The client validates results against the schemas it has listed.
            const result = await client.callTool({ name: "tasks.list", arguments: { input: { boardId: "3f2b8c1e-5a7d-4e2f-9b1a-0c4d5e6f7a8b" } } });
            expect(result.structuredContent).toEqual(page);
            expect(JSON.parse((result.content as { text: string }[])[0].text)).toEqual(page);
        });
        await stub("boards.list", () => [{ id: "a" }], async client => {
            expect((await client.callTool({ name: "boards.list", arguments: {} })).structuredContent).toBeUndefined();
        });
    });
    it("still lists a task whose stored data is incomplete", async () => {
        const row = { id: "a", version: 1, archived: false, created_at: "2026-01-01", updated_at: "2026-01-01" };
        const page = (task: object) => ({ data: [task], total: 1, nextCursor: null, schemaVersion: 1 });
        for (const task of [{ ...row, task_key: "P-1", data: {} }, { ...row, task_key: "P-1", data: { title: null, statusId: null } },
            { id: "a", key: "P-1", version: 1, priorityId: null, assigneeId: null, availableTo: [], dueDate: null, parentKey: null }])
            expect(outputSchemas["tasks.list"].safeParse(page(task)).error, JSON.stringify(task)).toBeUndefined();
    });
    it("gives a structured tool's refusal as an error rather than a schema failure", async () => {
        await stub("context.search", () => { throw new DomainError("NOT_FOUND", "Gone"); }, async client => {
            await client.listTools();
            const result = await client.callTool({ name: "context.search", arguments: {} });
            expect(result.isError).toBe(true);
            expect(JSON.parse((result.content as { text: string }[])[0].text)).toMatchObject({ error: { code: "NOT_FOUND" } });
        });
    });
});

describe("presentation settings tools", () => {
    it("answer a refusal and an unexpected failure like every PACT tool, without the raw error", async () => {
        const call = async (backend: Partial<WikiBackend>, name: string) => {
            const server = createMcpServer(backend as WikiBackend), [serverSide, clientSide] = InMemoryTransport.createLinkedPair(), client = new Client({ name: "settings-test", version: "0" });
            await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
            const result = await client.callTool({ name, arguments: { global: "overview", data: {} } });
            return { isError: result.isError, ...JSON.parse((result.content as { text: string }[])[0].text) };
        };
        const reader = new GlobalsBackend({ userId: "1", keyId: "k", role: "reader", scopes: ["wiki:read"], sectionScopes: [] });
        expect(await call(reader, "wiki.get_global")).toMatchObject({ isError: true, error: { code: "FORBIDDEN", message: 'You do not have access to section "overview"' } });
        expect(await call(reader, "wiki.update_global")).toMatchObject({ isError: true, error: { code: "FORBIDDEN", message: "Missing scope: wiki:write" } });
        const failed = await call({ getGlobal: async () => { throw new Error('relation "private_table" does not exist'); } }, "wiki.get_global");
        expect(failed).toMatchObject({ isError: true, error: { code: "DEPENDENCY_UNAVAILABLE" } }); expect(JSON.stringify(failed)).not.toContain("private_table");
    });
});

describe("MCP input size guard", () => {
    const connect = async (backend: Partial<WikiBackend>) => {
        const server = createMcpServer(backend as WikiBackend);
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "limit-test", version: "0" });
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
        return client;
    };
    const outcome = async (client: Client, elements: number) => {
        try {
            const result = await client.callTool({ name: "wiki.update_global", arguments: { global: "overview", data: { lines: Array(elements).fill(0) } } });
            return result.isError ? String((result.content as { text: string }[])[0]?.text) : "ok";
        } catch (error) { return error instanceof Error ? error.message : String(error); }
    };

    it("refuses a dense call before validation and keeps the largest legitimate inputs", async () => {
        let reached = 0;
        const client = await connect({ updateGlobal: async () => { reached++; return { updated: true }; } });
        expect(await outcome(client, MAX_TOOL_INPUT_ELEMENTS + 1)).toContain(`maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`);
        expect(reached).toBe(0);
        // One amendment replacing 50,000 lines with 50,000 lines is about 100,000 elements.
        expect(await outcome(client, 100_010)).toBe("ok");
        expect(reached).toBe(1);
    });

    it("counts every change of a multi-change amendment together", async () => {
        const server = createMcpServer({} as WikiBackend, { userId: "1", role: "admin", scopes: ["wiki:read"], sectionScopes: ["documentation"] } as never);
        const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "amend-limit-test", version: "0" });
        await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
        const preflight = async (perChange: number) => {
            const lines = Array(perChange).fill("x");
            const changes = [{ startLine: 1, removed: lines, added: lines }, { startLine: perChange + 2, removed: lines, added: lines }];
            const input = { recordId: "00000000-0000-4000-8000-000000000000", documentMode: "amend", baseRevision: 1, changes };
            // The same call must fit the 1.1 MB body limit, so only the element guard can refuse it.
            const request = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "context.preflight", arguments: { input } } };
            expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThan(1_100_000);
            try {
                const result = await client.callTool({ name: "context.preflight", arguments: { input } });
                return String((result.content as { text: string }[])[0]?.text);
            } catch (error) { return error instanceof Error ? error.message : String(error); }
        };
        // Two changes of 40,000 removed and 40,000 added lines are 160,000 line entries: refused as a whole.
        expect(await preflight(40_000)).toContain(`maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`);
        // Two changes of 25,000 and 25,000 lines, 100,000 entries, pass the guard and reach the operation.
        const accepted = await preflight(25_000);
        expect(accepted).not.toContain("maximum of");
        expect(accepted).not.toContain("Input validation error");
    });
});
