import { describe, expect, it } from "vitest";
import { SECTION_SCOPES } from "@/lib/auth-types";
import {
    editableGlobalSchema,
    editableGlobalToSection,
    sanitizeContentData,
} from "./content-access";
import { updateGlobalArgsSchema } from "./schemas";

describe("MCP presentation settings boundary", () => {
    it("exposes both editable globals and maps each to a real section", () => {
        expect(editableGlobalSchema.options).toEqual(["overview", "site-settings"]);
        for (const global of editableGlobalSchema.options) {
            expect(SECTION_SCOPES).toContain(editableGlobalToSection(global));
        }
    });

    it("cannot target members, API keys or any other table", () => {
        expect(editableGlobalSchema.safeParse("users").success).toBe(false);
        expect(editableGlobalSchema.safeParse("api-keys").success).toBe(false);
        expect(updateGlobalArgsSchema.safeParse({ global: "users", data: {} }).success).toBe(false);
    });

    it("drops system fields a caller tries to set", () => {
        expect(sanitizeContentData({ id: 9, createdAt: "2026-01-01", globalType: "overview", headline: "Kept" })).toEqual({ headline: "Kept" });
    });
});
