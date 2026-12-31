import { randomBytes } from "node:crypto";
import { HttpError } from "@/lib/errors";
import { database, transaction, type Transaction } from "../db";

/** The project's presentation settings: the name shown in the shell and the headline block on the
 *  overview. These are single-row configuration documents, not content, so they have no drafts,
 *  versions or review workflow. They live on the two `public` tables the earlier content layer
 *  created, which is why every table reference here is schema-qualified. */

export type FieldSchema = { name: string; type: "text" | "textarea" | "url"; required?: boolean; defaultValue?: string; maxLength?: number };
export type ArraySchema = { name: string; table: string; fields: FieldSchema[] };
export type GlobalSchema = { slug: string; table: string; label: string; description: string; fields: FieldSchema[]; arrays?: ArraySchema[] };

export const GLOBALS: Record<string, GlobalSchema> = {
    "overview": {
        slug: "overview", table: "overview", label: "Overview", description: "Headline content for the workspace overview.",
        fields: [{ name: "eyebrow", type: "text", defaultValue: "Company knowledge" }, { name: "headline", type: "text", required: true }, { name: "lede", type: "textarea" }],
        arrays: [{ name: "repositories", table: "overview_repositories", fields: [{ name: "name", type: "text", required: true }, { name: "scope", type: "text", required: true }, { name: "url", type: "text" }] }],
    },
    "site-settings": {
        slug: "site-settings", table: "site_settings", label: "Site settings", description: "Project name and description shown in the shell and browser tab, and the team's own guide to connecting an agent.",
        fields: [{ name: "siteName", type: "text", required: true, defaultValue: "PACT" }, { name: "shortName", type: "text", required: true, defaultValue: "PACT" }, { name: "subtitle", type: "text", defaultValue: "Knowledge Wiki" },
            { name: "description", type: "textarea", defaultValue: "A presentation layer for a living PRD stored in the database." },
            { name: "setupGuideUrl", type: "url", maxLength: 2000 }],
    },
};

export const GLOBAL_SLUGS = Object.keys(GLOBALS);

type Queryable = Pick<Transaction, "query">;
const q = (identifier: string) => `"${identifier.replaceAll('"', '""')}"`;
const t = (table: string): string => `public.${q(table)}`;
const snake = (name: string) => name.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : value == null ? null : String(value);
const invalid = (message: string) => new HttpError(400, "VALIDATION_ERROR", message);

/** A link every member follows from the MCP page, so it must be a web address or a path on this
 *  instance. Anything else, javascript: included, is refused when saved and never rendered. */
export function safeLink(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const text = value.trim();
    // Browsers drop tabs and newlines from addresses and read a backslash as a slash, so either could turn
    // a local path into //other.host.
    if (text.startsWith("/")) return /^\/(?![/\\])[^\s\\]*$/.test(text) ? text : null;
    try { const url = new URL(text); return url.protocol === "https:" || url.protocol === "http:" ? url.href : null; }
    catch { return null; }
}

export function globalSchema(slug: string): GlobalSchema {
    const schema = GLOBALS[slug];
    if (!schema) throw new HttpError(404, "NOT_FOUND", `Unknown global: ${slug}`);
    return schema;
}

function writeValue(field: FieldSchema, value: unknown): unknown {
    if (value === undefined) return undefined;
    if (value === null || value === "") return value === "" ? "" : null;
    let text = String(value);
    if (field.type === "url" && text.trim()) {
        // Normalizing can percent-encode characters, so the length limit applies to what is stored.
        const link = safeLink(text);
        if (!link) throw invalid(`${field.name} must be an http or https address, or a path on this site starting with /`);
        text = link;
    } else if (field.type === "url") text = "";
    if (field.maxLength && text.length > field.maxLength) throw invalid(`${field.name} must be at most ${field.maxLength} characters`);
    return text;
}

export async function findGlobal(slug: string, client: Queryable = database()): Promise<Record<string, unknown>> {
    const schema = globalSchema(slug);
    const row = (await client.query(`SELECT * FROM ${t(schema.table)} ORDER BY id LIMIT 1`)).rows[0];
    const doc: Record<string, unknown> = {};
    for (const field of schema.fields) doc[field.name] = row ? (row[snake(field.name)] ?? null) : field.defaultValue ?? null;
    for (const array of schema.arrays ?? []) {
        doc[array.name] = row ? (await client.query(`SELECT * FROM ${t(array.table)} WHERE _parent_id=$1 ORDER BY _order,id`, [row.id])).rows.map(entry => {
            const item: Record<string, unknown> = { id: entry.id };
            for (const field of array.fields) item[field.name] = entry[snake(field.name)] ?? null;
            return item;
        }) : [];
    }
    if (row) { doc.id = Number(row.id); doc.createdAt = iso(row.created_at); doc.updatedAt = iso(row.updated_at); }
    doc.globalType = slug;
    return doc;
}

export async function updateGlobal(slug: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
    const schema = globalSchema(slug);
    return transaction(async tx => {
        await tx.query(`LOCK TABLE ${t(schema.table)} IN SHARE ROW EXCLUSIVE MODE`);
        const current = await findGlobal(slug, tx);
        const next: Record<string, unknown> = {};
        for (const field of schema.fields) next[field.name] = field.name in data ? data[field.name] : current[field.name];
        for (const field of schema.fields) if (field.required && (next[field.name] == null || next[field.name] === "")) throw invalid(`${field.name} is required`);
        const columns: string[] = [], values: unknown[] = [];
        for (const field of schema.fields) { const value = writeValue(field, next[field.name]); columns.push(snake(field.name)); values.push(value === undefined ? null : value); }
        let rowId = current.id as number | undefined;
        const now = new Date().toISOString();
        if (rowId) {
            columns.push("updated_at"); values.push(now); values.push(rowId);
            await tx.query(`UPDATE ${t(schema.table)} SET ${columns.map((column, index) => `${q(column)}=$${index + 1}`).join(",")} WHERE id=$${values.length}`, values);
        } else {
            columns.push("created_at", "updated_at"); values.push(now, now);
            rowId = Number((await tx.query(`INSERT INTO ${t(schema.table)}(${columns.map(q).join(",")}) VALUES(${values.map((_, index) => `$${index + 1}`).join(",")}) RETURNING id`, values)).rows[0].id);
        }
        for (const array of schema.arrays ?? []) {
            if (!(array.name in data)) continue;
            const items = data[array.name];
            if (!Array.isArray(items)) throw invalid(`${array.name} must be a list`);
            await tx.query(`DELETE FROM ${t(array.table)} WHERE _parent_id=$1`, [rowId]);
            for (const [index, item] of items.entries()) {
                const entry = (item ?? {}) as Record<string, unknown>;
                const itemColumns = ["_order", "_parent_id", "id"], itemValues: unknown[] = [index + 1, rowId, typeof entry.id === "string" && /^[0-9a-f]{24}$/.test(entry.id) ? entry.id : randomBytes(12).toString("hex")];
                for (const field of array.fields) {
                    const value = writeValue(field, entry[field.name]);
                    if (field.required && (value == null || value === "")) throw invalid(`${array.name}.${field.name} is required`);
                    itemColumns.push(snake(field.name)); itemValues.push(value === undefined ? null : value);
                }
                await tx.query(`INSERT INTO ${t(array.table)}(${itemColumns.map(q).join(",")}) VALUES(${itemValues.map((_, position) => `$${position + 1}`).join(",")})`, itemValues);
            }
        }
        return findGlobal(slug, tx);
    });
}
