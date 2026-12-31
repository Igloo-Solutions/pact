"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Team } from "@/modules/teams";
import type { Board } from "@/modules/tasks/service";
import { api, onWorkspaceWrite } from "./api";

export type Viewer = { id: string; role: string; email: string; displayName: string | null };
export type WorkspaceMember = { id: string; email: string; handle: string | null; displayName?: string | null; avatar?: string | null; disabled: boolean };
export type WorkspaceAgent = { id: string; handle: string; name: string; disabled: boolean };
type Lists = { teams?: Team[]; boards?: Board[]; members?: WorkspaceMember[]; agents?: WorkspaceAgent[] };
/** What the server already read to draw the shell. A list it could not read is left out, and the browser asks for it. */
export type WorkspaceSeed = Lists & { me: Viewer };

type Workspace = {
    me: Viewer; teams: Team[]; boards?: Board[]; members: WorkspaceMember[];
    /** Agents in use, for pickers and names; `allAgents` also has disabled ones, for who did something earlier. */
    agents: WorkspaceAgent[]; allAgents: WorkspaceAgent[];
    /** Counts reads of the workspace that finished, so a page can read its own lists again when the workspace changed. */
    refreshed: number; error: string; reload: () => Promise<void>;
};
const Context = createContext<Workspace | null>(null);

/** Back and Forward can show a page the router kept, so lists older than this are read again behind it. */
const STALE_MS = 30_000;
const firstShown = new WeakMap<WorkspaceSeed, number>();
let lastWrite = 0;
const none: never[] = [];

/** The signed-in member as the server has them now: an administrator may just have changed their role or name. */
async function readViewer(): Promise<Viewer | undefined> {
    const { user } = await (await fetch("/api/users/me")).json() as { user: { id: string | number; role: string; email: string; displayName?: string | null } | null };
    return user ? { id: String(user.id), role: user.role, email: user.email, displayName: user.displayName ?? null } : undefined;
}

/** The signed-in member, boards, members and agents for every page, so a page starts with them instead of asking again. */
export function WorkspaceDataProvider({ seed, children }: { seed: WorkspaceSeed; children: ReactNode }) {
    const [read, setRead] = useState<{ seed: WorkspaceSeed; lists: Partial<WorkspaceSeed> }>(), [error, setError] = useState(""), [refreshed, setRefreshed] = useState(0);
    const started = useRef(0);
    const lists = useMemo<WorkspaceSeed>(() => read?.seed === seed ? { ...seed, ...read.lists } : seed, [read, seed]);
    const reload = useCallback(async () => {
        // Reads can overlap after quick writes. Only the newest one is used, so a slow older answer cannot replace a newer one.
        const generation = ++started.current;
        // Each part is read on its own, so one that fails leaves the others, and what the page already had, in use.
        const [boards, members, agents, me, teams] = await Promise.allSettled([api<Board[]>("boards.list"), api<WorkspaceMember[]>("members.list"), api<WorkspaceAgent[]>("agents.list", { includeDisabled: true }), readViewer(), api<Team[]>("teams.list", { includeArchived: true })]);
        if (generation !== started.current) return;
        const fresh: Partial<WorkspaceSeed> = {};
        if (boards.status === "fulfilled") fresh.boards = boards.value;
        if (members.status === "fulfilled") fresh.members = members.value;
        if (agents.status === "fulfilled") fresh.agents = agents.value;
        if (teams.status === "fulfilled") fresh.teams = teams.value;
        if (me.status === "fulfilled" && me.value) fresh.me = me.value;
        setRead(current => ({ seed, lists: { ...(current?.seed === seed ? current.lists : {}), ...fresh } }));
        // A page without its boards cannot work. A missing list of people or agents only costs names.
        setError(boards.status === "rejected" ? boards.reason instanceof Error ? boards.reason.message : "The workspace could not be loaded" : "");
        setRefreshed(count => count + 1);
    }, [seed]);
    useEffect(() => {
        const shown = firstShown.get(seed);
        if (shown === undefined) firstShown.set(seed, Date.now());
        if (!seed.boards || !seed.members || !seed.agents || !seed.teams || (shown !== undefined && (Date.now() - shown > STALE_MS || shown < lastWrite))) void reload();
        return onWorkspaceWrite(() => { lastWrite = Date.now(); void reload(); });
    }, [seed, reload]);
    const value = useMemo<Workspace>(() => {
        const allAgents = lists.agents ?? none;
        return { me: lists.me, teams: lists.teams ?? none, boards: lists.boards, members: lists.members ?? none, allAgents, agents: allAgents.filter(a => !a.disabled), refreshed, error, reload };
    }, [lists, refreshed, error, reload]);
    return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useWorkspace(): Workspace {
    const value = useContext(Context);
    if (!value) throw new Error("Workspace data requires the private workspace shell");
    return value;
}
