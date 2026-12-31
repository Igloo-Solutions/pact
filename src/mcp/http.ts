import type { Actor } from "@/modules/identity";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createMcpServer } from "./tools";
import type { WikiBackend } from "./backend";

export async function handleStreamableMcp(
    request: Request,
    backend: WikiBackend,
    options?: { parsedBody?: unknown; actor?:Actor },
): Promise<Response> {
    const server = createMcpServer(backend,options?.actor);
    const transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
    });
    await server.connect(transport);
    // When the caller disconnects, closing the transport aborts in-flight tool handlers (so a tool that waits stops),
    // and the request settles at once: the JSON transport would otherwise leave its response pending.
    let disconnect = () => {};
    const disconnected = new Promise<Response>(resolve => {
        disconnect = () => { void transport.close().catch(() => undefined); resolve(new Response(null, { status: 499 })); };
        if (request.signal.aborted) disconnect();
        else request.signal.addEventListener("abort", disconnect, { once: true });
    });
    try {
        return await Promise.race([transport.handleRequest(request, options), disconnected]);
    } finally {
        request.signal.removeEventListener("abort", disconnect);
        await transport.close().catch(() => undefined);
        await server.close().catch(() => undefined);
    }
}
