import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { updateApiKeySchema, createApiKeySchema, type SectionScope, type WikiScope } from "../../lib/auth-types";
import { database, id } from "../db";
import type { Actor } from "../identity";
import { createKey, findActiveKey, updateKey } from "./store";

describe("key requests", () => {
    it("keeps a missing or empty expiry on the default and takes never only by name", () => {
        expect(createApiKeySchema.parse({ name: "Synthetic", expiresAt: null })).toMatchObject({ expiresAt: null, neverExpires: false });
        expect(createApiKeySchema.parse({ name: "Synthetic", neverExpires: true }).neverExpires).toBe(true);
        expect(createApiKeySchema.safeParse({ name: "Synthetic", neverExpires: true, expiresAt: "2030-01-01T00:00:00Z" }).success).toBe(false);
    });
    it("refuses a change that says nothing, mixes end dates or half a board list", () => {
        expect(updateApiKeySchema.safeParse({}).success).toBe(false);
        expect(updateApiKeySchema.safeParse({ neverExpires: true, expiresAt: "2030-01-01T00:00:00Z" }).success).toBe(false);
        expect(updateApiKeySchema.safeParse({ expiresAt: null }).success).toBe(false);
        expect(updateApiKeySchema.safeParse({ boardIds: [] }).success).toBe(false);
        expect(updateApiKeySchema.safeParse({ boardIds: [], allBoards: true }).success).toBe(true);
    });
});

describe.skipIf(!process.env.PACT_TEST_DATABASE_URL)("changing a key in place", () => {
    let admin: Actor, reader: Actor, editor: Actor;
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Use an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString();
        const actors: Actor[] = [];
        for (const role of ["admin", "reader", "editor"] as const) {
            const user = (await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id", [`key-change-${id()}@synthetic.invalid`, role])).rows[0];
            actors.push({ userId: String(user.id), role, scopes: [], sectionScopes: [] });
        }
        [admin, reader, editor] = actors;
    });
    afterAll(async () => { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; });

    const inDays = (days: number) => new Date(Date.now() + days * 86400000).toISOString();
    const key = (owner: Actor, scopes: WikiScope[] = ["wiki:read"], sectionScopes: SectionScope[] = ["documentation"], expiresAt: string | null = inDays(30)) =>
        createKey({ name: "Synthetic key", keyId: id(), secretHash: "synthetic-not-a-live-token", createdBy: Number(owner.userId), scopes, sectionScopes, agentId: null, boardIds: [], allBoards: true, expiresAt, approvalDelegatedBy: owner.userId! });

    it("removes and restores an end date without touching the secret or the grants", async () => {
        const stored = await key(editor);
        const forever = await updateKey(stored.id, { neverExpires: true }, editor);
        expect(forever).toMatchObject({ expiresAt: null, secretHash: stored.secretHash, scopes: stored.scopes, allBoards: true });
        const until = inDays(90), renewed = await updateKey(stored.id, { expiresAt: until, name: "Renamed" }, editor);
        expect(renewed).toMatchObject({ expiresAt: until, name: "Renamed", secretHash: stored.secretHash });
        await expect(updateKey(stored.id, { expiresAt: inDays(-1) }, editor)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect((await findActiveKey(stored.keyId))?.expiresAt).toBe(until);
    });

    it("lets an expired key be renewed but never a revoked one", async () => {
        const stored = await key(editor, ["tasks:read"], [], inDays(-2));
        expect((await updateKey(stored.id, { expiresAt: inDays(30) }, editor))?.expiresAt).not.toBeNull();
        await database().query("UPDATE public.api_keys SET revoked_at=now() WHERE id=$1", [stored.id]);
        expect(await updateKey(stored.id, { neverExpires: true }, editor)).toBeNull();
    });

    it("changes permissions within the sponsor's own rights", async () => {
        const stored = await key(reader);
        const changed = await updateKey(stored.id, { scopes: ["wiki:read", "wiki:write", "tasks:read", "tasks:write", "keys:manage", "boards:manage"] }, admin);
        expect(changed?.scopes).toEqual(["wiki:read", "tasks:read"]);
        await expect(updateKey(stored.id, { scopes: ["wiki:write"] }, reader)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect((await findActiveKey(stored.keyId))?.scopes).toEqual(["wiki:read", "tasks:read"]);
    });

    it("keeps decision approval with the sponsor and records each change of it", async () => {
        const stored = await key(editor);
        await expect(updateKey(stored.id, { scopes: ["wiki:read", "wiki:approve"] }, admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(updateKey(stored.id, { scopes: ["wiki:approve"] }, editor)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect((await updateKey(stored.id, { scopes: ["wiki:read", "wiki:approve"] }, editor))?.scopes).toContain("wiki:approve");
        // An administrator may change the rest of a key that already has it, and may take it away.
        expect((await updateKey(stored.id, { scopes: ["wiki:read", "wiki:approve", "tasks:read"] }, admin))?.scopes).toContain("wiki:approve");
        await expect(updateKey(stored.id, { sectionScopes: [] }, editor)).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        expect((await updateKey(stored.id, { scopes: ["wiki:read"] }, admin))?.scopes).toEqual(["wiki:read"]);
        const audit = (await database().query("SELECT actor,data->>'enabled' AS enabled FROM pact.context_activity WHERE operation='credentials.approval_access' AND data->>'keyId'=$1 ORDER BY created_at", [stored.keyId])).rows;
        expect(audit).toEqual([{ actor: `user:${editor.userId}`, enabled: "true" }, { actor: `user:${admin.userId}`, enabled: "false" }]);
    });

    it("refuses other members, agents and unknown boards", async () => {
        const stored = await key(editor);
        await expect(updateKey(stored.id, { name: "Taken" }, reader)).rejects.toMatchObject({ code: "FORBIDDEN" });
        await expect(updateKey(stored.id, { name: "Taken" }, { ...editor, keyId: stored.keyId })).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await updateKey(stored.id, { allBoards: false, boardIds: [id()] }, editor)).toMatchObject({ allBoards: false, boardIds: [], name: "Synthetic key" });
    });
});
