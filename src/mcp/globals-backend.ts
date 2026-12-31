import { HttpError } from "@/lib/errors";
import { checkSectionAccess, requireScope, type Principal } from "@/lib/security";
import { findGlobal, updateGlobal } from "@/modules/site-globals/repository";
import { editableGlobalToSection, sanitizeContentData, type EditableGlobal } from "./content-access";
import type { WikiBackend } from "./backend";

/** Serves the two presentation globals to MCP under the same scope and section checks a browser
 *  session gets. Everything else an agent reads or writes goes through the PACT tools. */
export class GlobalsBackend implements WikiBackend {
    constructor(private readonly principal: Principal) {}

    async getGlobal({ global }: { global: EditableGlobal }) {
        requireScope(this.principal, "wiki:read");
        const access = checkSectionAccess(this.principal, editableGlobalToSection(global));
        if (!access.allowed) throw new HttpError(403, access.code, access.message);
        return { global, doc: await findGlobal(global) };
    }

    async updateGlobal({ global, data }: { global: EditableGlobal; data: Record<string, unknown> }) {
        requireScope(this.principal, "wiki:write");
        const access = checkSectionAccess(this.principal, editableGlobalToSection(global));
        if (!access.allowed) throw new HttpError(403, access.code, access.message);
        return { updated: true, global, doc: await updateGlobal(global, sanitizeContentData(data)) };
    }
}
