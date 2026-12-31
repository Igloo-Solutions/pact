import type { Role } from "./key-access";

export type ApiKey = {
    id: string; keyId: string; name: string; scopes: string[]; sectionScopes: string[]; boardIds?: string[]; allBoards?: boolean;
    agentId?: string | null; agentHandle?: string | null; sponsorId?: string | null;
    expiresAt: string | null; lastUsedAt: string | null; revokedAt: string | null; createdAt: string; masked?: string;
};
export type AgentIdentity = { id: string; handle: string; name: string; description: string; sponsor_user_id: string; webhook_url: string | null; webhook_configured: boolean; disabled: boolean; version: number; created_at: string };
export type Member = { id: number | string; email: string; displayName?: string | null; role?: Role; disabled?: boolean | null };
export type BoardOption = { id: string; name: string; key: string };

export async function responseMessage(response: Response): Promise<string> {
    try { const body = await response.json() as { error?: { message?: string } }; return body.error?.message ?? `Request failed (${response.status})`; }
    catch { return `Request failed (${response.status})`; }
}
export async function send<T>(url: string, method: "POST" | "PATCH" | "DELETE", body?: unknown): Promise<T> {
    const response = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
    if (!response.ok) throw new Error(await responseMessage(response));
    return response.status === 204 ? undefined as T : (await response.json() as { data: T }).data;
}
export const problem = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;

export function when(value: string | null | undefined, never = "Never"): string {
    if (!value) return never;
    return new Date(value).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}
export function ago(value: string | null | undefined, never = "Never"): string {
    if (!value) return never;
    const s = (Date.now() - new Date(value).getTime()) / 1000;
    if (s < 60) return "Just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    if (s < 86400 * 30) { const days = Math.floor(s / 86400); return `${days} day${days === 1 ? "" : "s"} ago`; }
    return new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
