import { readBoundedBody } from "./request-body";
import { handleStreamableMcp } from "@/mcp/http";
import { GlobalsBackend } from "@/mcp/globals-backend";
import { authenticateRequest } from "@/lib/authenticate";
import { publicOrigin } from "@/lib/env";
import { recordUsageEvent, type ClientInfo } from "@/modules/credentials/store";

const CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, mcp-session-id, mcp-protocol-version",
    "Access-Control-Expose-Headers": "mcp-session-id, mcp-protocol-version",
};

function withCors(response: Response): Response {
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(CORS_HEADERS)) headers.set(name, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function unauthorized(origin: string): Response {
    return withCors(
        new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: {
                "Content-Type": "application/json",
                "WWW-Authenticate": `Bearer realm="PACT", resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
            },
        }),
    );
}

const object = (value: unknown): Record<string, unknown> =>
    value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const bounded = (value: unknown, limit = 100) => {
    const text = typeof value === "string" ? value.replaceAll("\0", "").trim().slice(0, limit) : "";
    return text || undefined;
};

type McpRequestMetadata = ClientInfo & {
    rpcMethod: string;
    toolName?: string;
};

export function metadataFromBody(body: unknown): McpRequestMetadata {
    if (Array.isArray(body)) return { rpcMethod: "batch" };
    if (!body || typeof body !== "object") return { rpcMethod: "unknown" };

    const message = body as Record<string, unknown>;
    const rpcMethod = typeof message.method === "string" ? message.method : "unknown";
    const params = message.params;
    const toolName = rpcMethod === "tools/call"
        && params
        && typeof params === "object"
        && typeof (params as Record<string, unknown>).name === "string"
        ? String((params as Record<string, unknown>).name)
        : undefined;

    if (rpcMethod !== "initialize") return { rpcMethod, toolName };
    const init = object(params), client = object(init.clientInfo), caps = object(init.capabilities);
    const elicitation = object(caps.elicitation);
    const flags = {
        form: !!elicitation.form || (!!caps.elicitation && !Object.keys(elicitation).length),
        url: !!elicitation.url,
        ui: !!object(caps.extensions)["io.modelcontextprotocol/ui"],
        sampling: !!caps.sampling,
        roots: !!caps.roots,
    };
    return {
        rpcMethod, clientName: bounded(client.name), clientVersion: bounded(client.version),
        requestedProtocol: bounded(init.protocolVersion),
        capabilities: Object.entries(flags).filter(([, enabled]) => enabled).map(([flag]) => flag),
    };
}

async function recordUsage(
    keyId: string,
    metadata: McpRequestMetadata,
    headers: Headers,
    response: Response,
    startedAt: number,
): Promise<void> {
    try {
        let outcome: "success" | "error" = response.ok ? "success" : "error";
        if (response.ok) {
            try {
                const body: unknown = await response.clone().json();
                const messages = Array.isArray(body) ? body : [body];
                const hasToolError = messages.some((message) => {
                    if (!message || typeof message !== "object") return false;
                    const result = (message as Record<string, unknown>).result;
                    return Boolean(
                        result
                        && typeof result === "object"
                        && (result as Record<string, unknown>).isError === true,
                    );
                });
                if (hasToolError) outcome = "error";
            } catch {
                // Some MCP responses do not have JSON bodies.
            }
        }

        await recordUsageEvent({
            keyId,
            ...metadata,
            userAgent: bounded(headers.get("user-agent"), 200),
            protocolVersion: bounded(headers.get("mcp-protocol-version")),
            outcome,
            statusCode: response.status,
            durationMs: Date.now() - startedAt,
        });
    } catch {
        // Usage telemetry must never make a valid MCP request fail.
    }
}

export function mcpResourceMetadata(origin: string) {
    return {
        resource: `${origin}/mcp`,
        bearer_methods_supported: ["header"],
        resource_documentation: `${origin}/admin/mcp`,
        resource_name: "PACT",
    };
}

export async function handleMcpRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return withCors(new Response(null, { status: 204 }));

    const startedAt = Date.now();
    const origin = publicOrigin();
    if (!request.headers.get("authorization")) return unauthorized(origin);

    const principal = await authenticateRequest(request);
    if (!principal) return unauthorized(origin);

    // PACT answers each call on its own and has nothing to push, so it offers no standalone stream. 405 is how MCP says
    // that, and a client stops asking. An empty stream that closes at once makes it reconnect every second instead.
    if (request.method === "GET" || request.method === "HEAD") {
        return withCors(new Response(null, { status: 405, headers: { Allow: "POST, DELETE, OPTIONS" } }));
    }

    // Read the body exactly once. Reading it twice — a clone for telemetry while the
    // transport read the original — raced: the transport intermittently saw an empty
    // body and answered a valid call with 400 "Parse error: Invalid JSON".
    let metadata: McpRequestMetadata = { rpcMethod: request.method };
    let mcpRequest = request;
    let parsedBody: unknown;

    if (request.method === "POST") {
        let rawBody: string;
        try { rawBody = await readBoundedBody(request); } catch { return new Response("Request body too large", { status: 413 }); }
        mcpRequest = new Request(request.url, {
            method: request.method,
            headers: request.headers,
            body: rawBody,
            // A tool that waits (agents.inbox with waitSeconds) stops when the caller disconnects.
            signal: request.signal,
        });

        try {
            parsedBody = JSON.parse(rawBody);
            metadata = metadataFromBody(parsedBody);
        } catch {
            // Leave parsedBody undefined so the transport reads rawBody back and
            // returns its own JSON-RPC parse error, exactly as it did before.
            metadata = { rpcMethod: "unknown" };
        }
    }

    const response = withCors(
        await handleStreamableMcp(mcpRequest, new GlobalsBackend(principal), { parsedBody, actor: principal }),
    );
    await recordUsage(principal.keyId ?? "interactive-session", metadata, request.headers, response, startedAt);
    return response;
}
