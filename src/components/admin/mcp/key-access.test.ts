import { describe, expect, it } from "vitest";
import { roleScopes, roleSectionScopes } from "../../../lib/auth-types";
import { ACCESS_GROUPS, SECTIONS, accessSummary, expiryDate, expiryLabel, keyState, matchPreset, offeredScopes, offeredSections, presetScopes, setScopes, setSection, type Access, type Role } from "./key-access";

const roles: Role[] = ["admin", "editor", "contributor", "reader"];
const none: Access = { scopes: [], sections: [], allBoards: false, boardIds: [] };

describe("permissions a key form offers", () => {
    it.each(roles)("offers a sponsor who is %s only what the server will keep", role => {
        const listed = ACCESS_GROUPS.flatMap(group => group.permissions.map(p => p.scope));
        expect(offeredScopes(role, true).sort()).toEqual(listed.filter(scope => (roleScopes[role] as readonly string[]).includes(scope)).sort());
    });
    it.each(roles)("offers a sponsor who is %s only sections they hold", role => {
        expect(offeredSections(role)).toEqual(SECTIONS.filter(section => (roleSectionScopes[role] as readonly string[]).includes(section.value)));
    });
    it("leaves approvals to their sponsor, and lets an administrator see one already given", () => {
        expect(offeredScopes("admin", false)).not.toContain("wiki:approve");
        expect(offeredScopes("editor", false, ["wiki:approve"])).toContain("wiki:approve");
    });
});

describe("ticking permissions", () => {
    it("brings reading along with writing, and the documents section with the wiki", () => {
        expect(setScopes(none, ["wiki:write"], true)).toMatchObject({ scopes: ["wiki:read", "wiki:write"], sections: ["documentation"] });
        expect(setScopes(none, ["email:manage"], true)).toMatchObject({ scopes: ["tasks:read", "tasks:write", "email:manage"], allBoards: true });
        expect(setScopes(none, ["boards:manage"], true).scopes).toEqual(["boards:manage"]);
    });
    it("takes what depends on a permission when it goes", () => {
        const all = setScopes(none, offeredScopes("admin", true), true);
        expect(setScopes(all, ["wiki:read"], false).scopes.filter(scope => scope.startsWith("wiki:"))).toEqual([]);
        expect(setScopes(all, ["tasks:write"], false).scopes).not.toContain("email:manage");
        expect(setSection(all, "documentation", false).scopes).not.toContain("wiki:approve");
    });
    it("does not put a section back that someone took off", () => {
        const chosen = setSection(setScopes(none, ["wiki:read"], true), "documentation", false);
        expect(setScopes(chosen, ["wiki:write"], true).sections).toEqual([]);
    });
});

describe("presets", () => {
    it.each(roles)("recognizes each preset for a sponsor who is %s", role => {
        const offered = offeredScopes(role, true);
        expect(presetScopes("all", offered)).toEqual(offered);
        expect(matchPreset(presetScopes("read", offered), offered)).toBe("read");
        expect(accessSummary(offered, role)).toBe("Everything");
    });
    it("counts anything else", () => {
        expect(accessSummary(["wiki:read"], "admin")).toBe("1 permission");
        expect(accessSummary(["wiki:read", "tasks:write"], "editor")).toBe("2 permissions");
    });
});

describe("expiry", () => {
    const now = new Date("2026-12-25T12:00:00Z").getTime(), at = (days: number) => ({ expiresAt: new Date(now + days * 86_400_000).toISOString(), revokedAt: null });
    it("turns a choice into a date and keeps never and unchanged apart from one", () => {
        expect(expiryDate("90", "", now)?.toISOString()).toBe("2027-03-25T12:00:00.000Z");
        expect(expiryDate("never", "", now)).toBeNull();
        expect(expiryDate("custom", "not a date", now)).toBeNull();
        expect(expiryDate("custom", "2027-01-31", now)?.getDate()).toBe(31);
    });
    it("names each state a key can be in", () => {
        expect(keyState({ expiresAt: null, revokedAt: null }, now)).toBe("never");
        expect([keyState(at(-1), now), keyState(at(3), now), keyState(at(40), now)]).toEqual(["expired", "soon", "active"]);
        expect(keyState({ expiresAt: null, revokedAt: "2026-12-01T00:00:00Z" }, now)).toBe("revoked");
        expect(expiryLabel({ expiresAt: null, revokedAt: null }, now)).toBe("Never");
        expect(expiryLabel(at(12), now)).toBe("In 12 days");
        expect(expiryLabel(at(.2), now)).toBe("Within a day");
        expect(expiryLabel(at(-3), now)).toMatch(/^Ended Dec 2\d, 2026$/);
    });
});
