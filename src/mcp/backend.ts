import type { WikiScope } from "@/lib/auth-types";
import type { EditableGlobal } from "./content-access";

/** What the MCP server reaches outside the PACT tools. Knowledge, decisions, tasks and POCs are
 *  served by the PACT tools themselves; the only thing left here is the project's presentation
 *  settings, which are configuration rather than reviewed content. */
export interface WikiBackend {
    getGlobal(args: { global: EditableGlobal }): Promise<unknown>;
    updateGlobal(args: { global: EditableGlobal; data: Record<string, unknown> }): Promise<unknown>;
}

export interface PrincipalLike {
    userId?: string;
    keyId?: string;
    role: string;
    scopes: readonly WikiScope[];
}
