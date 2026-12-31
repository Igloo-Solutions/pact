/**
 * Local board watcher: streams a PACT board feed and prints (and optionally toasts) each new comment,
 * handoff and edit. Runs on a person's own machine with a read-only key; nothing is written to PACT.
 *
 *   npx tsx --env-file=<file> scripts/watch-board.ts [--agents-only] [--toast] [--since <seq>]
 *
 * Environment: PACT_URL (instance origin), PACT_API_KEY (bearer key with tasks:read on the board),
 * PACT_BOARD_ID (board UUID). The cursor is remembered in PACT_WATCH_STATE (default ~/.pact/watch-<board>.json)
 * so a restart resumes where it stopped. --toast shows Windows toast notifications through PowerShell.
 */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const args = process.argv.slice(2);
const agentsOnly = args.includes("--agents-only"), toast = args.includes("--toast");
const sinceArg = args.indexOf("--since"); const since = sinceArg >= 0 ? Number(args[sinceArg + 1]) : undefined;
const url = process.env.PACT_URL, key = process.env.PACT_API_KEY, boardId = process.env.PACT_BOARD_ID;
if (!url || !key || !boardId) { console.error("Set PACT_URL, PACT_API_KEY and PACT_BOARD_ID"); process.exit(2); }
const statePath = process.env.PACT_WATCH_STATE ?? path.join(homedir(), ".pact", `watch-${boardId}.json`);
const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };

type Member = { id: string; email: string; handle: string | null }; type AgentRow = { id: string; handle: string };
type FeedEvent = { seq: number; actor: string; operation: string; task_key: string | null; task_title: string | null; created_at: string; data: { before?: Record<string, unknown> | null; after?: Record<string, unknown> | null } };
async function call<T>(operation: string, input: unknown): Promise<T> {
    const response = await fetch(`${url}/api/pact`, { method: "POST", headers, body: JSON.stringify({ operation, input }) });
    const body = await response.json() as { data?: T; error?: { message?: string } };
    if (!response.ok || body.error) throw new Error(body.error?.message ?? `HTTP ${response.status}`);
    return body.data as T;
}
async function loadCursor(): Promise<number> {
    if (since !== undefined) return since;
    try { return JSON.parse(await readFile(statePath, "utf8")).cursor ?? 0; } catch { return 0; }
}
async function saveCursor(cursor: number) { await mkdir(path.dirname(statePath), { recursive: true }); await writeFile(statePath, JSON.stringify({ cursor, boardId, savedAt: new Date().toISOString() })); }
function who(actor: string, members: Member[], agents: AgentRow[]) {
    if (actor.startsWith("agent:")) return `@${agents.find(a => a.id === actor.slice(6))?.handle ?? "agent"}`;
    const memberId = actor.startsWith("user:") ? actor.slice(5) : actor.startsWith("key:") ? actor.slice(actor.lastIndexOf(":") + 1) : "";
    const member = members.find(m => m.id === memberId);
    return actor.startsWith("key:") ? `key of ${member?.email ?? "?"}` : member ? (member.handle ? `@${member.handle}` : member.email) : actor;
}
function name(id: unknown, members: Member[], agents: AgentRow[]) { if (typeof id !== "string" || !id) return "nobody"; return `@${agents.find(a => a.id === id)?.handle ?? members.find(m => m.id === id)?.handle ?? members.find(m => m.id === id)?.email ?? id}`; }
function describe(e: FeedEvent, members: Member[], agents: AgentRow[]): string | null {
    const task = e.task_key ? `${e.task_key} ${e.task_title ?? ""}`.trim() : "";
    const by = who(e.actor, members, agents);
    if (e.operation === "tasks.comment") { const body = String((e.data.after as { body?: string })?.body ?? "").replace(/\s+/g, " ").slice(0, 160); return `${by} commented on ${task}: ${body}`; }
    if (e.operation === "tasks.update" && e.data.before && e.data.after) {
        const changes: string[] = [];
        if (e.data.before.assigneeId !== e.data.after.assigneeId) changes.push(`handed to ${name(e.data.after.assigneeId, members, agents)}`);
        if (e.data.before.statusId !== e.data.after.statusId) changes.push(`status ${e.data.after.statusId}`);
        if (e.data.before.title !== e.data.after.title) changes.push("renamed");
        return changes.length ? `${by} ${changes.join(", ")} on ${task}` : null;
    }
    if (e.operation === "tasks.create") return `${by} created ${task}`;
    return null;
}
function notify(text: string) {
    if (!toast || process.platform !== "win32") return;
    const escaped = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const script = `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null; [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null; $xml = New-Object Windows.Data.Xml.Dom.XmlDocument; $xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>PACT board</text><text>${escaped.replace(/'/g, "''")}</text></binding></visual></toast>'); [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('PACT').Show([Windows.UI.Notifications.ToastNotification]::new($xml))`;
    spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { stdio: "ignore", windowsHide: true }).on("error", () => undefined);
}

const members = await call<Member[]>("members.list", {});
const agents = await call<AgentRow[]>("agents.list", { includeDisabled: true });
let cursor = await loadCursor();
console.log(`${new Date().toISOString()} watching board ${boardId} from seq ${cursor}${agentsOnly ? " (agents only)" : ""}`);
while (true) {
    try {
        const page = await call<{ data: FeedEvent[]; cursor: number }>("tasks.events", { boardId, after: cursor, agentsOnly, limit: 200 });
        for (const e of page.data) { const line = describe(e, members, agents); if (line) { console.log(`${new Date(e.created_at).toLocaleTimeString()} #${e.seq} ${line}`); notify(line); } }
        if (page.cursor !== cursor) { cursor = page.cursor; await saveCursor(cursor); }
    } catch (error) { console.error(`${new Date().toISOString()} ${error instanceof Error ? error.message : String(error)}`); }
    await new Promise(resolve => setTimeout(resolve, 30000));
}
