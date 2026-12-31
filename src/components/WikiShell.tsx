import { WorkspaceFrame } from "./WorkspaceFrame";
import { requireWikiUser, wikiSiteSettings, wikiWorkspace } from "@/lib/private-access";
import { WorkspaceDataProvider, type WorkspaceSeed } from "@/components/pact/workspace-data";
import { runningBuild } from "@/modules/releases/build";

type Section = "admin";

type SidebarItem = {
    href: string;
    label: string;
    /** The heading this section sits under in the settings rail. */
    group: string;
};

const SIDEBAR_NAV: Record<Section, { label: string; items: SidebarItem[] }> = {
    admin: {
        label: "Settings",
        items: [
            { href: "/settings", label: "General", group: "Project" },
            { href: "/admin/settings", label: "Branding", group: "Project" },
            { href: "/admin/members", label: "Members", group: "People and agents" },
            { href: "/admin/teams", label: "Teams", group: "People and agents" },
            { href: "/admin/mcp", label: "MCP", group: "People and agents" },
            { href: "/admin/github", label: "GitHub", group: "Connections" },
            { href: "/admin/inbound-email", label: "Email intake", group: "Connections" },
        ],
    },
};

function sectionForPath(currentPath?: string): Section | undefined {
    if (!currentPath || currentPath === "/") return undefined;
    if (currentPath.startsWith("/admin") || currentPath.startsWith("/keys") || currentPath === "/settings") return "admin";
    return undefined;
}

export async function WikiShell({
    children,
    currentPath,
}: {
    children: React.ReactNode;
    currentPath?: string;
}) {
    const user = await requireWikiUser();
    const [settings, { boards, members, agents, teams }] = await Promise.all([wikiSiteSettings(), wikiWorkspace()]);
    const siteName = settings.siteName || "PACT";
    const currentSection = sectionForPath(currentPath);
    // Settings pages other than agent access are administrator-only, so members see no settings menu.
    const sidebar = currentSection && user.role === "admin" ? SIDEBAR_NAV[currentSection] : undefined;
    // The menu names each board the reader can open; if they cannot be read it keeps a plain Tasks link.
    const boardLinks = (boards ?? []).map(b => ({ id: b.id, name: b.name, archived: b.archived }));
    // Through JSON, so dates reach the page as the text the API sends.
    const seed = JSON.parse(JSON.stringify({ me: { id: String(user.id), role: user.role, email: user.email, displayName: user.displayName }, boards, members, teams, agents: agents?.map(({ id, handle, name, disabled }) => ({ id, handle, name, disabled })) })) as WorkspaceSeed;

    return <WorkspaceDataProvider seed={seed}><WorkspaceFrame currentPath={currentPath} siteName={siteName} email={user.email} admin={user.role === "admin"} sidebar={sidebar} boards={boardLinks} userId={String(user.id)} displayName={user.displayName} avatar={user.avatar} build={runningBuild()}>{children}</WorkspaceFrame></WorkspaceDataProvider>;
}
