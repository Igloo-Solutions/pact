import { mcpResourceMetadata } from "@/lib/mcp-http";
import { publicOrigin } from "@/lib/env";

export async function GET() {
    const origin = publicOrigin();
    return Response.json(mcpResourceMetadata(origin), {
        headers: { "Cache-Control": "public, max-age=300" },
    });
}
