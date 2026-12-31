/** What a key may do, in the words a person would use, and the rules that tie one permission to another.
 *  The server checks every request again; this keeps the form from offering something it will refuse. */
export type Role = "admin" | "editor" | "contributor" | "reader";
type Permission = { scope: string; label: string; hint?: string; needs?: "editor" | "admin" };
export const ACCESS_GROUPS: readonly { id: string; label: string; permissions: readonly Permission[] }[] = [
    { id: "wiki", label: "Wiki and decisions", permissions: [
        { scope: "wiki:read", label: "Read documents, sources and decisions" },
        { scope: "wiki:write", label: "Add sources and propose changes", needs: "editor" },
        { scope: "wiki:decide", label: "Choose who decides a change", hint: "Names the deciders. It never agrees for anyone.", needs: "admin" },
        { scope: "wiki:approve", label: "Record my approvals and objections", hint: "Your agent answers in your name, only on decisions that name you and only when you tell it to." },
    ] },
    { id: "tasks", label: "Tasks and milestones", permissions: [
        { scope: "tasks:read", label: "Read boards, tasks and milestones" },
        { scope: "tasks:write", label: "Create, update and comment", needs: "editor" },
    ] },
    { id: "pocs", label: "POCs", permissions: [
        { scope: "pocs:read", label: "Open and check out prototypes" },
        { scope: "pocs:write", label: "Create prototypes and check in versions", needs: "editor" },
    ] },
    { id: "manage", label: "Administration", permissions: [
        { scope: "boards:manage", label: "Create and configure boards", needs: "admin" },
        { scope: "email:manage", label: "Run email intake", hint: "Also needs the task permissions and every board.", needs: "admin" },
    ] },
];
export const SECTIONS = [
    { value: "documentation", label: "Documents, sources and decisions" },
    { value: "overview", label: "Project overview" },
    { value: "branding", label: "Branding" },
] as const;
export const offeredSections = (role: Role) => SECTIONS.filter(section => section.value === "documentation" || role === "admin" || role === "reader");
const RANK: Record<Role, number> = { reader: 0, contributor: 1, editor: 1, admin: 2 };

/** The permissions a sponsor in this role can hand to a key. Only the sponsor can hand over their own approvals. */
export function offeredScopes(role: Role, own: boolean, held: readonly string[] = []): string[] {
    return ACCESS_GROUPS.flatMap(group => group.permissions)
        .filter(p => RANK[role] >= (p.needs === "admin" ? 2 : p.needs === "editor" ? 1 : 0) && (p.scope !== "wiki:approve" || own || held.includes(p.scope)))
        .map(p => p.scope);
}

export type Access = { scopes: string[]; sections: string[]; allBoards: boolean; boardIds: string[] };
const area = (scope: string) => scope.split(":")[0];
const unique = (values: string[]) => [...new Set(values)];

/** Turning a permission on brings what it cannot work without; turning one off takes what depends on it. */
export function setScopes(access: Access, scopes: readonly string[], on: boolean): Access {
    if (!on) {
        const gone = new Set(scopes);
        let kept = access.scopes.filter(scope => !gone.has(scope) && !(scope !== `${area(scope)}:read` && gone.has(`${area(scope)}:read`)));
        if (gone.has("tasks:read") || gone.has("tasks:write")) kept = kept.filter(scope => scope !== "email:manage");
        return { ...access, scopes: kept };
    }
    const added = scopes.flatMap(scope => scope === "email:manage" ? ["tasks:read", "tasks:write", scope] : area(scope) === "boards" ? [scope] : [`${area(scope)}:read`, scope]);
    const next = unique([...access.scopes, ...added]);
    return {
        ...access, scopes: next,
        sections: scopes.some(scope => area(scope) === "wiki") && !access.scopes.some(scope => area(scope) === "wiki") || next.includes("wiki:approve") ? unique([...access.sections, "documentation"]) : access.sections,
        allBoards: scopes.includes("email:manage") || access.allBoards,
    };
}
export function setSection(access: Access, section: string, on: boolean): Access {
    const sections = on ? unique([...access.sections, section]) : access.sections.filter(value => value !== section);
    return { ...access, sections, scopes: !on && section === "documentation" ? access.scopes.filter(scope => scope !== "wiki:approve") : access.scopes };
}

export type Preset = "read" | "write" | "all";
export const PRESETS: readonly { value: Preset; label: string }[] = [{ value: "read", label: "Read only" }, { value: "write", label: "Read and write" }, { value: "all", label: "Everything" }];
export function presetScopes(preset: Preset, offered: readonly string[]): string[] {
    return offered.filter(scope => preset === "all" || scope.endsWith(":read") || (preset === "write" && scope.endsWith(":write")));
}
export function matchPreset(scopes: readonly string[], offered: readonly string[]): Preset | null {
    const same = (preset: Preset) => { const want = presetScopes(preset, offered); return want.length === scopes.length && want.every(scope => scopes.includes(scope)); };
    // For a reader the first two are the same list, so the plainer name wins.
    return PRESETS.map(p => p.value).find(same) ?? null;
}
/** How a key's reach reads in a list. */
export function accessSummary(scopes: readonly string[], role: Role): string {
    const preset = matchPreset(scopes, offeredScopes(role, true)) ?? matchPreset(scopes, offeredScopes(role, false));
    if (preset) return PRESETS.find(p => p.value === preset)!.label;
    return `${scopes.length} permission${scopes.length === 1 ? "" : "s"}`;
}

export type Expiry = "keep" | "30" | "90" | "365" | "never" | "custom";
const DAY = 86_400_000;
/** The end date a choice means. A chosen day runs to its end in the reader's own timezone. */
export function expiryDate(choice: Expiry, custom: string, now = Date.now()): Date | null {
    if (choice === "keep" || choice === "never") return null;
    if (choice === "custom") { const date = new Date(`${custom}T23:59:59`); return Number.isNaN(date.getTime()) ? null : date; }
    return new Date(now + Number(choice) * DAY);
}
export type KeyState = "revoked" | "expired" | "soon" | "active" | "never";
export function keyState(key: { expiresAt: string | null; revokedAt: string | null }, now = Date.now()): KeyState {
    if (key.revokedAt) return "revoked";
    if (!key.expiresAt) return "never";
    const left = new Date(key.expiresAt).getTime() - now;
    return left <= 0 ? "expired" : left <= 7 * DAY ? "soon" : "active";
}
export function expiryLabel(key: { expiresAt: string | null; revokedAt: string | null }, now = Date.now()): string {
    if (!key.expiresAt) return "Never";
    const left = new Date(key.expiresAt).getTime() - now, days = Math.ceil(Math.abs(left) / DAY), date = new Date(key.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    if (left <= 0) return `Ended ${date}`;
    return days <= 1 ? "Within a day" : days <= 60 ? `In ${days} days` : date;
}
