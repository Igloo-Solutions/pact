import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compareVersions, CURRENT_VERSION, RELEASES, releaseDefinition, releaseVersion } from "./catalog";

describe("PACT product release contract", () => {
    it("keeps valid, unique, newest-first notes aligned with both package versions", () => {
        const manifest = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
        const lock = JSON.parse(readFileSync(new URL("../../../package-lock.json", import.meta.url), "utf8"));
        expect([manifest.version, lock.version, lock.packages[""].version]).toEqual([CURRENT_VERSION, CURRENT_VERSION, CURRENT_VERSION]);
        for (const release of RELEASES) expect(releaseDefinition.parse(release)).toEqual(release);
        const versions = RELEASES.map(release => release.version);
        expect(new Set(versions).size).toBe(versions.length);
        expect(versions).toEqual([...versions].sort((a, b) => compareVersions(b, a)));
    });
    it("compares components numerically and rejects unstable or ambiguous identifiers", () => {
        expect(compareVersions("0.10.0", "0.9.100")).toBeGreaterThan(0);
        expect(compareVersions("1.0.0", "0.999999.999999")).toBeGreaterThan(0);
        expect(compareVersions("0.2.0", "0.2.0")).toBe(0);
        for (const version of ["01.2.3", "1.2", "1.2.3-beta", "1.2.3+build", "1000000.0.0", "1.-2.3"]) expect(releaseVersion.safeParse(version).success).toBe(false);
    });
});
