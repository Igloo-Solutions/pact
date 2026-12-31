import type { Transaction } from "./db";
import { legacyFormText } from "./visibility";
import { roleScopes, roleSectionScopes, type UserRole } from "@/lib/auth-types";

/**
 * Can this agent read documents now? True when the agent is enabled and holds at least one live key with wiki:read and
 * the documentation section whose sponsor is enabled and still has both. This is the same intersection authenticate.ts
 * applies to a key on each request, evaluated for a webhook that has no request: decision and document details leave
 * PACT only for an agent that could have read them through its key at that moment.
 */
export async function agentReadsDocuments(client: Pick<Transaction, "query">, agentId: string): Promise<boolean> {
    return readsDocuments(client, "k.agent_id=$1::text AND NOT a.disabled", agentId);
}
/** Can this one key read documents now: wiki:read and the documentation section on the key, both still held by an
 *  enabled sponsor, and the key live (and its agent enabled, when it has one). */
export async function keyReadsDocuments(client: Pick<Transaction, "query">, keyId: string): Promise<boolean> {
    return keyHasDocumentation(client, keyId, "wiki:read");
}
/** The same check for a given wiki scope: a write to documents needs wiki:write and the documentation section, held
 *  by the key and its enabled sponsor now. */
export async function keyHasDocumentation(client: Pick<Transaction, "query">, keyId: string, scope: "wiki:read" | "wiki:write"): Promise<boolean> {
    return readsDocuments(client, "k.key_id=$1 AND (k.agent_id IS NULL OR NOT a.disabled)", keyId, scope);
}
async function readsDocuments(client: Pick<Transaction, "query">, where: string, value: string, scope: "wiki:read" | "wiki:write" = "wiki:read"): Promise<boolean> {
    const keys = (await client.query(`SELECT u.role,
            ARRAY(SELECT s.value::text FROM api_keys_scopes s WHERE s.parent_id=k.id AND s.value IS NOT NULL) AS scopes,
            ARRAY(SELECT s.value::text FROM api_keys_section_scopes s WHERE s.parent_id=k.id AND s.value IS NOT NULL) AS sections,
            ARRAY(SELECT s.value::text FROM users_section_scopes s WHERE s.parent_id=u.id AND s.value IS NOT NULL) AS sponsor_sections
        FROM api_keys k JOIN users u ON u.id=k.created_by_id LEFT JOIN pact.agents a ON a.id::text=k.agent_id
        WHERE ${where} AND NOT COALESCE(u.disabled,false) AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>now())`, [value])).rows as { role: string | null; scopes: string[]; sections: string[]; sponsor_sections: string[] }[];
    return keys.some(key => {
        const role = (key.role ?? "reader") as UserRole;
        const sponsorSections: readonly string[] = key.sponsor_sections.length ? key.sponsor_sections : roleSectionScopes[role] ?? [];
        return key.scopes.includes(scope) && (roleScopes[role] ?? []).includes(scope) && key.sections.includes("documentation") && sponsorSections.includes("documentation");
    });
}
/** Does this caller read documents right now? A browser session follows its member's role; a key must hold the grant
 *  and its sponsor must still hold it, read live rather than from the principal built when the request arrived. */
export async function actorReadsDocuments(client: Pick<Transaction, "query">, actor: { keyId?: string; scopes: readonly string[]; sectionScopes: readonly string[] }) {
    if (!actor.keyId) return true;
    if (!actor.scopes.includes("wiki:read") || !actor.sectionScopes.includes("documentation")) return false;
    return keyReadsDocuments(client, actor.keyId);
}
const isCsv = (item: unknown) => !!item && typeof item === "object" && (item as { format?: unknown }).format === "csv" && typeof (item as { content?: unknown }).content === "string";
type Recorded = { task_id: string; task_key: string; title: string; generic: string; address: string | null; generic_description: string; recorded_at: unknown };
const CALLER_TEXT = new Set(["definition", "customValues", "query", "patch"]);
const isObject = (item: unknown): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item) && !(item instanceof Date);
const timeOf = (value: unknown) => value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : NaN;
/** A history record: an event, feed entry or notice, which carries the time it was written and an operation. */
const historyRecord = (item: Record<string, unknown>) => !Number.isNaN(timeOf(item.created_at)) && (typeof item.operation === "string" || (isObject(item.data) && typeof item.data.operation === "string"));
const taskOf = (item: Record<string, unknown>) => {
    const data = isObject(item.data) ? item.data : {};
    const pick = (...values: unknown[]) => values.find((v): v is string => typeof v === "string");
    return { id: pick(item.task_id, item.taskId, data.taskId)?.toLowerCase(), key: pick(item.taskKey, data.taskKey)?.toUpperCase() };
};
/**
 * Show history written before upgrade 0043 the way a reader without documentation access may see it. Current task text
 * is never changed here: the upgrade rewrote what the old decision forms left in tasks, and everyone sees a task's text
 * as stored. History is different: events, notices and queued webhooks written before the upgrade can still carry a
 * form's generated title, description, decision address and rationale.
 *
 * A history record of a task recorded by the upgrade, written no later than that task was recorded, has the recorded
 * title replaced by the generic title, and any string naming the recorded decision address replaced by the generic
 * description. A history record written before the upgrade has form-shaped title and description snapshots replaced as
 * well. Text written after the upgrade is never matched against the record, so what a caller writes now cannot be used
 * to test what was recorded. `at` treats the whole value as one record written then (a queued webhook payload).
 * Fields joined from the task as it is now (task_title, task_key) are left as they are.
 */
export async function projectLegacyTitles(client: Pick<Transaction, "query">, value: unknown, at?: unknown): Promise<unknown> {
    const records: Record<string, unknown>[] = [];
    const rootRecord = at !== undefined && isObject(value) ? value : undefined;
    const collect = (item: unknown) => {
        if (Array.isArray(item)) { item.forEach(collect); return; }
        if (!isObject(item) || isCsv(item)) return;
        if (item === rootRecord || historyRecord(item)) { records.push(item); return; }
        // Text a caller supplies and gets back as it wrote it (a saved view's definition, a board's custom values) is
        // never history, so nothing inside it is matched against the record.
        for (const [key, entry] of Object.entries(item)) if (!CALLER_TEXT.has(key)) collect(entry);
    };
    collect(value);
    if (!records.length) return value;
    const upgrade = (await client.query("SELECT at FROM pact.decision_form_upgrade")).rows[0]?.at as Date | undefined;
    if (!upgrade) return value;
    const written = (record: Record<string, unknown>) => timeOf(record === rootRecord ? at : record.created_at);
    const ids = [...new Set(records.map(r => taskOf(r).id).filter((v): v is string => !!v))], keys = [...new Set(records.map(r => taskOf(r).key).filter((v): v is string => !!v))];
    const recorded = ids.length || keys.length ? (await client.query(`SELECT l.task_id::text,t.task_key,l.title,l.generic,l.address,l.generic_description,l.recorded_at
        FROM pact.legacy_decision_titles l JOIN pact.tasks t ON t.id=l.task_id WHERE l.task_id::text=ANY($1::text[]) OR upper(t.task_key)=ANY($2::text[])`, [ids, keys])).rows as Recorded[] : [];
    const project = (item: unknown, own: Recorded | undefined, shapes: boolean, key?: string): unknown => {
        if (typeof item === "string") {
            if (!own || key === "task_title" || key === "task_key") return item;
            if (own.address && item.toLowerCase().includes(own.address)) return own.generic_description;
            return item.split(own.title).join(own.generic);
        }
        if (Array.isArray(item)) return item.map(entry => project(entry, own, shapes));
        if (!isObject(item) || isCsv(item)) return item;
        const form = shapes ? legacyFormText(item) : undefined;
        return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, form && (k === "title" || k === "description") && form[k] !== undefined ? form[k] : project(v, own, shapes, k)]));
    };
    const shown = new Map<Record<string, unknown>, unknown>();
    for (const record of records) {
        const when = written(record), task = taskOf(record);
        const own = recorded.find(r => (task.id && r.task_id === task.id) || (task.key && r.task_key.toUpperCase() === task.key));
        const ownApplies = !!own && when <= timeOf(own.recorded_at);
        const shapes = when <= upgrade.getTime();
        if (ownApplies || shapes) shown.set(record, project(record, ownApplies ? own : undefined, shapes));
    }
    if (!shown.size) return value;
    const rebuild = (item: unknown): unknown => {
        if (Array.isArray(item)) return item.map(rebuild);
        if (!isObject(item) || isCsv(item)) return item;
        if (shown.has(item)) return shown.get(item);
        if (records.includes(item)) return item;
        return Object.fromEntries(Object.entries(item).map(([k, v]) => [k, rebuild(v)]));
    };
    return rebuild(value);
}
/** Operations that carry nothing but knowledge: an agent that cannot read documents is not told of them at all. */
export const KNOWLEDGE_ONLY = new Set(["record.published", "decision.applied"]);

/** A task webhook needs one credential that can itself read this board. */
export async function agentReadsBoard(client: Pick<Transaction, "query">, agentId: string, boardId: string) {
    return !!(await client.query(`SELECT 1 FROM api_keys k JOIN users u ON u.id=k.created_by_id
        JOIN pact.agents a ON a.id::text=k.agent_id AND a.sponsor_user_id::text=u.id::text
        JOIN api_keys_scopes s ON s.parent_id=k.id
        WHERE k.agent_id=$1 AND NOT a.disabled AND NOT COALESCE(u.disabled,false)
        AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at>now())
        AND s.value='tasks:read' AND (k.all_boards OR k.board_ids ? $2::text) LIMIT 1`, [agentId,boardId])).rowCount;
}
