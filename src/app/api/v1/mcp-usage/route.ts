import { authenticateRequest } from "@/lib/authenticate";
import { HttpError } from "@/lib/errors";
import { requireAdmin } from "@/lib/security";
import { listKeys, usageReport } from "@/modules/credentials/store";

function errorResponse(error: unknown) {
    if (error instanceof HttpError) {
        return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status });
    }
    return Response.json({ error: { code: "INTERNAL", message: "Unexpected error" } }, { status: 500 });
}

export async function GET(request: Request) {
    try {
        const principal = await authenticateRequest(request);
        requireAdmin(principal);
        const [report, keys] = await Promise.all([usageReport(100), listKeys(1000)]);
        const keyNames = new Map(keys.map((key) => [key.keyId, key.name]));
        return Response.json({
            data: {
                summary: report.summary,
                apps: report.apps,
                events: report.events.map((event) => ({ ...event, keyName: keyNames.get(event.keyId) ?? (event.keyId === "interactive-session" ? "Browser session" : "Unknown key") })),
            },
            error: null,
        });
    } catch (error) {
        return errorResponse(error);
    }
}
