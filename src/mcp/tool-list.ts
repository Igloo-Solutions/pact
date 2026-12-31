import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ListToolsRequestSchema, type ListToolsResult } from "@modelcontextprotocol/sdk/types.js";

const NAMED_FORMATS = new Set(["uuid", "date", "date-time", "email"]);

/** Drop what the schema converter adds and a reader gains nothing from: the regular expression behind a format that is
 *  already named, and the largest-safe-integer bounds of a plain integer. Together they were a quarter of the tool
 *  list, which some clients load whole. Handlers still validate with the full schema. */
export function compactSchema<T>(value: T): T {
    if (Array.isArray(value)) return value.map(compactSchema) as T;
    if (!value || typeof value !== "object") return value;
    const schema = value as Record<string, unknown>;
    return Object.fromEntries(Object.entries(schema).filter(([key, item]) =>
        !(key === "pattern" && typeof item === "string" && NAMED_FORMATS.has(String(schema.format)))
        && !((key === "maximum" || key === "minimum") && Math.abs(Number(item)) === Number.MAX_SAFE_INTEGER),
    ).map(([key, item]) => [key, compactSchema(item)])) as T;
}

type Lister = (request: unknown, extra: unknown) => ListToolsResult | Promise<ListToolsResult>;
const lists = new Map<string, ListToolsResult>();

/** Serve the SDK's own tool list, compacted. The server is rebuilt for every request but its tools are fixed by the
 *  release, so each variant is converted once per process. */
export function compactToolList(server: McpServer, variant: string) {
    const handlers = (server.server as unknown as { _requestHandlers: Map<string, Lister> })._requestHandlers;
    const original = handlers.get("tools/list");
    // If a future SDK moves its handlers, the uncompacted list is still correct; the size test reports it.
    if (!original) return;
    server.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
        const known = lists.get(variant);
        if (known) return known;
        const result = compactSchema(await original(request, extra));
        lists.set(variant, result);
        return result;
    });
}
