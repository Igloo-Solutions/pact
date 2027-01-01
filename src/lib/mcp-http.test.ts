import { beforeEach, describe, expect, it, vi } from "vitest";

type StreamableArgs = [Request, unknown, { parsedBody?: unknown }?];

const handleStreamableMcp = vi.fn(async (..._args: StreamableArgs) => new Response("{}", { status: 200 }));
const recordedUsage: unknown[] = [];

vi.mock("@/mcp/http", () => ({
    handleStreamableMcp: (...args: StreamableArgs) => handleStreamableMcp(...args),
}));
vi.mock("@/mcp/globals-backend", () => ({ GlobalsBackend: class {} }));
vi.mock("@/lib/authenticate", () => ({
    authenticateRequest: async () => ({ keyId: "test-key" }),
}));
vi.mock("@/lib/env", () => ({ publicOrigin: () => "https://wiki.test" }));
vi.mock("@/modules/credentials/store", () => ({
    recordUsageEvent: async (data: unknown) => { recordedUsage.push(data); },
}));

const { handleMcpRequest, metadataFromBody } = await import("./mcp-http");

function post(body: string): Request {
    return new Request("https://wiki.test/mcp", {
        method: "POST",
        headers: {
            authorization: "Bearer test",
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
        },
        body,
    });
}

describe("metadataFromBody", () => {
    it("reads the RPC method and the tool name off a tools/call message", () => {
        expect(metadataFromBody({ jsonrpc: "2.0", method: "tools/call", params: { name: "wiki.publish" } }))
            .toEqual({ rpcMethod: "tools/call", toolName: "wiki.publish" });
    });

    it("labels batches and unrecognisable payloads without throwing", () => {
        expect(metadataFromBody([{ method: "initialize" }])).toEqual({ rpcMethod: "batch" });
        expect(metadataFromBody("not an object")).toEqual({ rpcMethod: "unknown" });
        expect(metadataFromBody(null)).toEqual({ rpcMethod: "unknown" });
    });
});

describe("handleMcpRequest body handling", () => {
    beforeEach(() => {
        handleStreamableMcp.mockClear();
        recordedUsage.length = 0;
    });

    // Regression: the handler used to read the body twice — request.clone().json() for
    // telemetry, racing the transport's own read of the original. The transport
    // intermittently got an empty body and answered valid calls with
    // 400 "Parse error: Invalid JSON". The body must now be read exactly once and
    // handed to the transport already parsed.
    it("parses the body once and passes it to the transport", async () => {
        const message = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "wiki.get" } };
        await handleMcpRequest(post(JSON.stringify(message)));

        expect(handleStreamableMcp).toHaveBeenCalledTimes(1);
        const [forwarded, , options] = handleStreamableMcp.mock.calls[0];
        expect(options?.parsedBody).toEqual(message);

        // The forwarded request still carries the raw bytes, so nothing downstream
        // is handed a spent stream.
        expect(forwarded.bodyUsed).toBe(false);
        expect(await forwarded.json()).toEqual(message);
    });

    it("still records telemetry for the call", async () => {
        await handleMcpRequest(post(JSON.stringify({ method: "tools/call", params: { name: "wiki.save_content" } })));
        expect(recordedUsage).toEqual([
            expect.objectContaining({ rpcMethod: "tools/call", toolName: "wiki.save_content" }),
        ]);
    });

    it("leaves an unparseable body for the transport to reject itself", async () => {
        await handleMcpRequest(post("not json"));

        const [forwarded, , options] = handleStreamableMcp.mock.calls[0];
        expect(options?.parsedBody).toBeUndefined();
        await expect(forwarded.json()).rejects.toThrow();
        expect(recordedUsage).toEqual([expect.objectContaining({ rpcMethod: "unknown" })]);
    });

    it("passes a DELETE through untouched", async () => {
        await handleMcpRequest(new Request("https://wiki.test/mcp", {
            method: "DELETE",
            headers: { authorization: "Bearer test" },
        }));

        const [forwarded, , options] = handleStreamableMcp.mock.calls[0];
        expect(forwarded.method).toBe("DELETE");
        expect(options?.parsedBody).toBeUndefined();
        expect(recordedUsage).toEqual([expect.objectContaining({ rpcMethod: "DELETE" })]);
    });

    // Regression: GET used to open a stream and close it at once. Clients reconnected every second, all day, and
    // each try became a usage row.
    it("says it offers no standalone stream, and leaves no usage row", async () => {
        const response = await handleMcpRequest(new Request("https://wiki.test/mcp", {
            headers: { authorization: "Bearer test", accept: "text/event-stream" },
        }));
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("POST, DELETE, OPTIONS");
        expect(handleStreamableMcp).not.toHaveBeenCalled();
        expect(recordedUsage).toEqual([]);
    });

    it("still asks a GET without a key to sign in", async () => {
        const response = await handleMcpRequest(new Request("https://wiki.test/mcp"));
        expect(response.status).toBe(401);
        expect(response.headers.get("www-authenticate")).toContain("resource_metadata");
    });
});
