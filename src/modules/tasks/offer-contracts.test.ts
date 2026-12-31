import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { registerPactTools } from "../../mcp/pact-tools";
import { DEFAULT_EMAIL_PREFERENCES } from "../notifications/preferences";

it("describes offer email defaults and admin schedule access in MCP", () => {
    const descriptions = new Map<string, string>();
    registerPactTools({ registerTool(name: string, config: { description: string }) {
        descriptions.set(name, config.description);
    } } as unknown as Parameters<typeof registerPactTools>[0], { userId: "1", role: "admin", scopes: [], sectionScopes: [] });
    expect(DEFAULT_EMAIL_PREFERENCES.offered).toBe(false);
    expect.soft(descriptions.get("notifications.email_settings")).toContain("offer emails start off");
    expect.soft(descriptions.get("schedules.save")).toContain("tasks:write");
    expect.soft(descriptions.get("tasks.update")).toContain("Removing recipients alone keeps the holder");
});

it("invalidates the cached Alpine runtime package layer on refresh", () => {
    const runtime = readFileSync("Dockerfile", "utf8").split(" AS runtime")[1];
    expect(runtime).toMatch(/ARG ALPINE_REFRESH=\d{4}-\d{2}-\d{2}\s+RUN .*ALPINE_REFRESH.*apk upgrade --no-cache .*busybox busybox-binsh ssl_client/);
});
