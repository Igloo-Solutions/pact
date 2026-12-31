import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Access is read when an operation starts and again when it returns. This file makes the second read report that the
// sponsor lost documentation access while the operation ran.
const access = vi.hoisted(() => ({ answers: [] as boolean[] }));
vi.mock("../agent-access", async original => {
    const real = await original<typeof import("../agent-access")>();
    return { ...real, actorReadsDocuments: async (...args: Parameters<typeof real.actorReadsDocuments>) => access.answers.length ? access.answers.shift()! : real.actorReadsDocuments(...args) };
});

import { database, id } from "../db";
import type { Actor } from "../identity";
import { operations } from "../operations";
import { createBoard, type Board } from "./service";
import { fixtureCapture as capture, fixturePropose as propose } from "../context/test-fixtures";

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("documentation access lost while an operation runs", () => {
    let admin: Actor, editor: Actor, reader: Actor, board: Board, source: { id: string };
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Isolated local *_test database required");
        process.env.DATABASE_URL = uri.toString(); process.env.PACT_SESSION_SECRET = id() + id();
        const actors: Actor[] = [];
        for (const role of ["admin", "editor"] as const) {
            const row = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`${id()}@synthetic.invalid`, role])).rows[0];
            actors.push({ userId: String(row.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, editor] = actors;
        const keyId = `rev_${id().replaceAll("-", "").slice(0, 16)}`;
        const key = (await database().query("INSERT INTO api_keys(name,key_id,secret_hash,created_by_id,all_boards) VALUES('Synthetic revocation key',$1,'synthetic-unusable',$2,true) RETURNING id", [keyId, Number(editor.userId)])).rows[0];
        for (const [index, value] of ["tasks:read", "tasks:write", "wiki:read"].entries()) await database().query("INSERT INTO api_keys_scopes(\"order\",parent_id,value) VALUES($1,$2,$3)", [index + 1, key.id, value]);
        await database().query("INSERT INTO api_keys_section_scopes(\"order\",parent_id,value) VALUES(1,$1,'documentation')", [key.id]);
        reader = { ...editor, keyId, scopes: ["tasks:read", "tasks:write", "wiki:read"], sectionScopes: ["documentation"] } as Actor;
        board = await createBoard(admin, { key: `R${id().replaceAll("-", "").slice(0, 10).toUpperCase()}`, name: "Revocation", timezone: "UTC", idempotencyKey: id() });
        source = await capture(editor, { title: `Revocation evidence ${id()}`, body: "Synthetic source only", provenance: { originPath: `test/${id()}`, type: "test", conversionMethod: "fixture" }, idempotencyKey: id() });
    }, 30000);
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    it("runs a read again under the reduced grant, so a CSV export and a named filter carry nothing", async () => {
        const ruling = await propose(admin, { title: `Revocation ruling ${id()}`, slug: `revocation-${id()}`, baseRevision: 0, kind: "ordinary", body: "Synthetic ruling.", sources: [{ sourceId: source.id, revision: 1 }], owner: admin.userId, approvers: [admin.userId], rationale: "Synthetic", nextAction: "Review", reviewOn: null, idempotencyKey: id() }) as { id: string; decision_key: string };
        await operations["tasks.create"](editor, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Exported during revocation" }, decisions: [{ decision: ruling.decision_key, blocking: true }] });
        // Allowed when the export starts, gone when it returns.
        access.answers.push(true, false);
        const csv = await operations["tasks.export"](reader, { boardId: board.id, format: "csv" }) as { content: string };
        expect(csv.content).toContain("Exported during revocation");
        expect(csv.content).not.toContain(ruling.id);
        access.answers.push(true, false);
        await expect(operations["tasks.list"](reader, { boardId: board.id, query: { filters: [{ field: "decisions", op: "eq", value: ruling.decision_key }] } })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("answers a failed read and a failed write without saying anything about the decision", async () => {
        const ruling = await propose(admin, { title: `Failure ruling ${id()}`, slug: `failure-${id()}`, baseRevision: 0, kind: "ordinary", body: "Synthetic ruling.", sources: [{ sourceId: source.id, revision: 1 }], owner: admin.userId, approvers: [admin.userId], rationale: "Synthetic", nextAction: "Review", reviewOn: null, idempotencyKey: id() }) as { id: string; decision_key: string };
        for (const title of ["Quarterly ledger reconciliation", "Warehouse barcode printing"]) await operations["tasks.create"](editor, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title }, decisions: [{ decision: ruling.decision_key, blocking: true }] });
        // The export runs over its limit under the old grant; the answer must not reveal that the decision matched that much.
        process.env.PACT_EXPORT_TASK_LIMIT = "1";
        try {
            access.answers.push(true, false);
            await expect(operations["tasks.export"](reader, { boardId: board.id, format: "csv", query: { filters: [{ field: "decisions", op: "eq", value: ruling.decision_key }] } })).rejects.toMatchObject({ code: "FORBIDDEN" });
        } finally { delete process.env.PACT_EXPORT_TASK_LIMIT; }
        // A create that would match a task tracking the same decision fails after access is lost: it is only refused.
        await operations["tasks.create"](editor, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Get the linked decision agreed" }, decisions: [{ decision: ruling.decision_key, blocking: true }] });
        access.answers.push(true, true, false);
        const refused = await operations["tasks.create"](reader, { boardId: board.id, schemaVersion: board.schema_version, idempotencyKey: id(), patch: { title: "Get the linked decision agreed" }, decisions: [{ decision: ruling.decision_key, blocking: true }] }).catch((error: { code?: string; details?: unknown }) => error) as { code?: string; details?: unknown };
        expect(refused).toMatchObject({ code: "FORBIDDEN" });
        expect(JSON.stringify(refused.details ?? null)).not.toContain("sameDecision");
    });
});
