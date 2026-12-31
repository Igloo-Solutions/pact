import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { database } from "../db";
import { findGlobal, updateGlobal } from "./repository";

const enabled = !!process.env.PACT_TEST_DATABASE_URL;

describe.skipIf(!enabled)("the team setup guide setting", () => {
    let previous: unknown, ready = false;
    beforeAll(async () => {
        const uri = new URL(process.env.PACT_TEST_DATABASE_URL!);
        if (!["localhost", "127.0.0.1"].includes(uri.hostname) || !uri.pathname.endsWith("_test")) throw new Error("Tests require an isolated local *_test database");
        process.env.DATABASE_URL = uri.toString();
        previous = (await findGlobal("site-settings")).setupGuideUrl;
        ready = true;
    });
    // Vitest runs afterAll even when setup failed; only restore what this suite read from the test database.
    afterAll(async () => {
        if (!ready) return;
        try { await updateGlobal("site-settings", { setupGuideUrl: previous ?? null }); }
        finally { await database().end(); delete (globalThis as typeof globalThis & { pactPool?: unknown }).pactPool; }
    });

    it("stores a normalized link, refuses unsafe ones and never blocks later branding saves", async () => {
        expect((await updateGlobal("site-settings", { setupGuideUrl: " https://wiki.example/knowledge?id=1 " })).setupGuideUrl).toBe("https://wiki.example/knowledge?id=1");
        await expect(updateGlobal("site-settings", { setupGuideUrl: "javascript:alert(1)" })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        // Percent-encoding makes this longer than 2000 characters once normalized, so it is refused rather than stored.
        await expect(updateGlobal("site-settings", { setupGuideUrl: `https://wiki.example/${"é".repeat(400)}` })).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
        const renamed = await updateGlobal("site-settings", { subtitle: "Knowledge Wiki" });
        expect(renamed.setupGuideUrl).toBe("https://wiki.example/knowledge?id=1");
        expect((await updateGlobal("site-settings", { setupGuideUrl: "" })).setupGuideUrl).toBe("");
    });
});
