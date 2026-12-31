import { Client } from "pg";
export const dynamic = "force-dynamic";
/** Separate readiness from process liveness. No schema names, errors or project data in responses. */
export async function GET() {
    const headers = { "Cache-Control": "no-store" };
    const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 1000, query_timeout: 1000, statement_timeout: 1000 });
    try {
        await client.connect();
        await client.query("SELECT 1");
        return Response.json({ status: "ready" }, { headers });
    } catch {
        return Response.json({ status: "unavailable" }, { status: 503, headers });
    } finally { await client.end().catch(() => {}); }
}
