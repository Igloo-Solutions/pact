import { describe, expect, it } from "vitest";
import { runningBuild } from "./build";
import { CURRENT_VERSION } from "./catalog";

describe("running build label", () => {
    it("reports the catalog version and the host's short commit", () => {
        expect(runningBuild({ RAILWAY_GIT_COMMIT_SHA: "ABCDEF0123456789abcdef0123456789abcdef01" })).toEqual({ version: CURRENT_VERSION, commit: "abcdef0" });
        expect(runningBuild({ RAILWAY_GIT_COMMIT_SHA: " 1234567 " })).toEqual({ version: CURRENT_VERSION, commit: "1234567" });
    });
    it("shows no commit when the host exposes none or the value is not a git SHA", () => {
        for (const value of [undefined, "", "   ", "123456", "not-a-commit", "abcdef0 extra", "g".repeat(40), "a".repeat(41), "<script>"])
            expect(runningBuild({ RAILWAY_GIT_COMMIT_SHA: value })).toEqual({ version: CURRENT_VERSION, commit: null });
        expect(runningBuild({ DATABASE_URL: "postgresql://secret", PACT_SESSION_SECRET: "not-a-commit" }).commit).toBeNull();
    });
});
