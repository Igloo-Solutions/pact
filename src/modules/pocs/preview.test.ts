import { afterEach, expect, it, vi } from "vitest";
import { previewToken, readPreviewToken, PREVIEW_LIFETIME, PreviewExpiredError } from "./preview";
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
it("restricts preview links to signed versions and rejects tampering and expiry", () => {
    vi.stubEnv("PACT_SESSION_SECRET", "synthetic-preview-signing-test-only"); vi.useFakeTimers();
    const pocId = "d12a6c0f-9c84-4dab-a68d-a5773673d493";
    const token = previewToken({ userId: "12", keyId: "test-key", role: "editor", scopes: [], sectionScopes: [] }, pocId, 3);
    expect(readPreviewToken(token)).toMatchObject({ pocId, revision: 3, actor: { userId: "12", keyId: "test-key" } });
    const [body, signature] = token.split(".");
    const altered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), revision: 4 })).toString("base64url");
    expect(() => readPreviewToken(`${altered}.${signature}`)).toThrow("Invalid preview");
    expect(() => readPreviewToken("missing")).toThrow("Invalid preview");
    vi.advanceTimersByTime(PREVIEW_LIFETIME + 1);
    expect(() => readPreviewToken(token)).toThrow("Preview expired");
});
it("retains agent identity and verified version details for expiry recovery", () => {
    vi.stubEnv("PACT_SESSION_SECRET", "synthetic-preview-signing-test-only"); vi.useFakeTimers();
    const pocId = "d12a6c0f-9c84-4dab-a68d-a5773673d493", agentId = "e7ca2c0f-9c84-4dab-a68d-a5773673d493";
    const token = previewToken({ userId: "12", keyId: "agent-key", agentId, role: "editor", scopes: [], sectionScopes: [] }, pocId, 3);
    expect(readPreviewToken(token).actor).toMatchObject({ userId: "12", keyId: "agent-key", agentId });
    vi.advanceTimersByTime(PREVIEW_LIFETIME);
    try { readPreviewToken(token); expect.fail("Expired token accepted"); } catch (error) {
        expect(error).toBeInstanceOf(PreviewExpiredError);
        expect(error).toMatchObject({ preview: { pocId, revision: 3 } });
    }
    const [body, signature] = token.split(".");
    const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, "base64url").toString()), pocId: agentId })).toString("base64url");
    expect(() => readPreviewToken(`${tampered}.${signature}`)).toThrow("Invalid preview link");
});
