"use client";
import { workspaceChanged } from "@/components/pact/api";

/** Browser client for PACT's administration operations at /api/admin. Administrator sessions only. */
export class AdminError extends Error {
    constructor(message: string, public code: string, public details?: unknown) { super(message); }
}

const changesMembers = new Set(["members.create", "members.update", "members.delete"]);

export async function admin<T = unknown>(operation: string, input: unknown = {}): Promise<T> {
    const response = await fetch("/api/admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) });
    const body = await response.json().catch(() => ({})) as { data?: T; error?: { code?: string; message?: string; details?: unknown } };
    if (!response.ok || body.error) throw new AdminError(body.error?.message ?? `Request failed (${response.status})`, body.error?.code ?? "DEPENDENCY_UNAVAILABLE", body.error?.details);
    if (changesMembers.has(operation)) workspaceChanged();
    return body.data as T;
}

export function formatWhen(value: string | null | undefined): string {
    if (!value) return "Never";
    return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}
