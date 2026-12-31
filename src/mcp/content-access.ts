import { z } from "zod";
import type { SectionScope } from "@/lib/auth-types";

/** The project's presentation settings are the only content the MCP server edits outside the PACT
 *  tools. Knowledge lives in documents and sources, reached through context.*. */
export const editableGlobalSchema = z.enum(["overview", "site-settings"]);
export type EditableGlobal = z.infer<typeof editableGlobalSchema>;

export const SYSTEM_FIELDS = new Set(["id", "createdAt", "updatedAt", "globalType"]);

export function editableGlobalToSection(global: EditableGlobal): SectionScope {
    return global === "overview" ? "overview" : "branding";
}

export function sanitizeContentData(data: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(data).filter(([key]) => !SYSTEM_FIELDS.has(key)),
    );
}
