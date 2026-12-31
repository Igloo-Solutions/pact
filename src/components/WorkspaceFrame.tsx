"use client";
import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { GitPullRequest, Activity, ArrowUpRight, BookOpen, Boxes, ChevronRight, FileText, Flag, FolderGit2, Inbox, House, LayoutGrid, ListTodo, Mail, Menu, MessagesSquare, Network, Palette, Plug, Scale, Settings2, SlidersHorizontal, UserRound, UsersRound } from "lucide-react";
import { PactLogo } from "./PactLogo";
import { ThemeToggle } from "./ThemeProvider";
import { SignOut } from "./pact/SignOut";
import { Avatar } from "./pact/Avatar";
import { ProfileDialog } from "./pact/ProfileDialog";
import { Button } from "./ui/button";
import { WorkspaceSearch } from "./WorkspaceSearch";
import { PageOutline } from "./PageOutline";
import { NotificationBell } from "./pact/NotificationBell";
import { Sheet, SheetContent, SheetTitle, SheetDescription, SheetTrigger } from "./ui/sheet";
import type { RunningBuild } from "@/modules/releases/build";

type Sidebar = { label: string; items: { href: string; label: string; group: string }[] };
type NavItem = { href: string; label: string; icon: typeof House; adminOnly?: boolean; external?: boolean; indent?: boolean; boardId?: string };
type BoardLink = { id: string; name: string; archived: boolean };
type NavGroup = { label: string; items: NavItem[] };
const FOLD_KEY = "pact.nav.folded";
// Members can drag the menu wider or narrower; the width stays with them on this device.
const WIDTH_KEY = "pact.nav.width", DEFAULT_WIDTH = 240, MIN_WIDTH = 180, MAX_WIDTH = 420;
const clampWidth = (width: number) => Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, width)));

function SidebarResizer({ width, onResize, onDone }: { width: number; onResize: (width: number) => void; onDone: (width: number) => void }) {
    const drag = (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const handle = event.currentTarget;
        handle.setPointerCapture(event.pointerId);
        document.body.classList.add("is-resizing-sidebar");
        let last = width;
        const move = (e: PointerEvent) => { last = clampWidth(e.clientX); onResize(last); };
        const end = () => {
            handle.removeEventListener("pointermove", move);
            handle.removeEventListener("pointerup", end);
            handle.removeEventListener("pointercancel", end);
            document.body.classList.remove("is-resizing-sidebar");
            onDone(last);
        };
        handle.addEventListener("pointermove", move);
        handle.addEventListener("pointerup", end);
        handle.addEventListener("pointercancel", end);
    };
    const key = (event: React.KeyboardEvent<HTMLDivElement>) => {
        const next = { ArrowLeft: width - 16, ArrowRight: width + 16, Home: MIN_WIDTH, End: MAX_WIDTH }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        onDone(clampWidth(next));
    };
    return <div className="sidebar-resizer" role="separator" aria-orientation="vertical" aria-label="Resize menu" aria-valuemin={MIN_WIDTH} aria-valuemax={MAX_WIDTH} aria-valuenow={width} tabIndex={0} title="Drag to resize. Double-click to reset." onPointerDown={drag} onKeyDown={key} onDoubleClick={() => onDone(DEFAULT_WIDTH)} />;
}

const settingsIcons: Record<string, typeof House> = { "/settings": SlidersHorizontal, "/admin/settings": Palette, "/admin/members": UserRound, "/admin/teams": UsersRound, "/admin/mcp": Plug, "/admin/github": FolderGit2, "/admin/inbound-email": Mail };

/** The sections of Settings, grouped in a rail beside the page. On narrow screens the rail is one scrollable row,
 *  so the open section is brought into view. */
function SettingsNav({ sidebar, currentPath }: { sidebar: Sidebar; currentPath: string }) {
    const nav = useRef<HTMLElement>(null);
    useEffect(() => {
        const row = nav.current, here = row?.querySelector<HTMLElement>('[aria-current="page"]');
        if (row && here && row.scrollWidth > row.clientWidth) row.scrollLeft = here.offsetLeft - (row.clientWidth - here.offsetWidth) / 2;
    }, [currentPath]);
    const groups = [...new Set(sidebar.items.map(item => item.group))];
    return <nav ref={nav} className="settings-nav" aria-label={`${sidebar.label} sections`}>{groups.map(group => <div key={group}><p>{group}</p>
        {sidebar.items.filter(item => item.group === group).map(({ href, label }) => { const Icon = settingsIcons[href] ?? Settings2; return <Link key={href} href={href} aria-current={currentPath === href ? "page" : undefined}><Icon size={16} strokeWidth={1.7} aria-hidden="true" />{label}</Link>; })}
    </div>)}</nav>;
}

/** Reader-first navigation. The workspace holds the work someone is doing: tasks, the
 *  decisions waiting for agreement, and POCs. Knowledge holds the wiki and the frozen
 *  sources it was built from. Resources is what you consult rather than work in — the
 *  audit log, what PACT is, and settings. Developer pages stay reachable by URL and from
 *  Settings, not from the menu; every member reaches agent access from the bottom slot. Routes are unchanged. Each board is listed by
 *  name under Boards and opens its tasks; Tasks stands in only when no board is listed. */
const sections: NavGroup[] = [
    { label: "Workspace", items: [{ href: "/", label: "Overview", icon: House }, { href: "/boards", label: "Boards", icon: LayoutGrid }, { href: "/tasks", label: "Tasks", icon: ListTodo, indent: true }, { href: "/milestones", label: "Milestones", icon: Flag }, { href: "/milestones/triage", label: "Triage", icon: Inbox, indent: true }, { href: "/decisions", label: "Decisions", icon: Scale }, { href: "/pocs", label: "POCs", icon: Boxes }] },
    { label: "Knowledge", items: [{ href: "/knowledge", label: "Wiki", icon: BookOpen }, { href: "/sources", label: "Sources", icon: FileText }] },
    { label: "Resources", items: [{ href: "/activity", label: "Activity", icon: Activity }, { href: "/agent-messages", label: "Agent messages", icon: MessagesSquare }, { href: "/architecture", label: "Architecture", icon: Network }, { href: "/repositories", label: "Repositories", icon: GitPullRequest }] },
];
const pageTitles: Record<string, string> = { "/settings": "General", "/admin": "Settings", "/admin/members": "Members", "/admin/teams": "Teams", "/admin/mcp": "MCP", "/admin/github": "GitHub", "/admin/inbound-email": "Email intake", "/admin/settings": "Branding", "/explore": "Relationships and impact", "/learn": "Guided walkthrough", "/keys": "Admin", "/search": "Search", "/context-guide": "Context guide", "/code": "Code context" };
const documentPaths = ["/knowledge", "/sources", "/search", "/explore", "/learn", "/code", "/context-guide"];
pageTitles["/notifications"] = "Notifications";
pageTitles["/agent-messages"] = "Agent messages";
pageTitles["/account/notifications"] = "Notification settings";
pageTitles["/changelog"] = "Changelog";
pageTitles["/about"] = "About PACT";

export function WorkspaceFrame({ children, currentPath = "/", siteName, email, admin, sidebar, boards = [], userId, displayName, avatar, build }: { children: React.ReactNode; currentPath?: string; siteName: string; email: string; admin: boolean; sidebar?: Sidebar; boards?: BoardLink[]; userId: string; displayName?: string | null; avatar?: string | null; build?: RunningBuild }) {
    const versionLabel = build && `Version ${build.version}${build.commit ? ` · build ${build.commit}` : ""}`;
    const [open, setOpen] = useState(false);
    const openBoard = useSearchParams().get("boardId");
    // An archived board stays off the menu unless it is the one being read.
    const boardItems: NavItem[] = boards.filter(b => !b.archived || (currentPath === "/tasks" && b.id === openBoard)).map(b => ({ href: `/tasks?boardId=${encodeURIComponent(b.id)}&view=my-open`, label: b.name, icon: ListTodo, indent: true, boardId: b.id }));
    const menu = boardItems.length ? sections.map(s => ({ ...s, items: s.items.flatMap(item => item.href === "/tasks" ? boardItems : [item]) })) : sections;
    const matches = (href: string) => href === "/" ? currentPath === "/" : currentPath === href || currentPath.startsWith(href + "/");
    // A page under another menu item, such as Triage under Milestones, marks only its own item.
    const active = (href: string) => matches(href) && !sections.some(s => s.items.some(item => item.href.length > href.length && item.href.startsWith(href + "/") && matches(item.href)));
    const within = (paths: string[]) => paths.some(active);
    // A board is named by its own name, one step under Boards.
    const openedBoard = currentPath === "/tasks" ? boards.find(b => b.id === openBoard) : undefined;
    const title = openedBoard?.name ?? sections.flatMap(s => s.items).find(item => active(item.href))?.label ?? pageTitles[currentPath] ?? sidebar?.label ?? "Workspace";
    const area = sections.find(s => s.items.some(item => active(item.href)))?.label ?? (within(documentPaths) ? "Knowledge" : undefined);
    // Every group starts open. A member can fold any of them, and the menu remembers which; the group holding the current page always shows it.
    const [foldedGroups, setFoldedGroups] = useState<string[]>([]);
    useEffect(() => { try { const saved: unknown = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]"); if (Array.isArray(saved)) setFoldedGroups(saved.filter((label): label is string => typeof label === "string")); } catch { localStorage.removeItem(FOLD_KEY); } }, []);
    const toggleFold = (label: string) => setFoldedGroups(now => { const next = now.includes(label) ? now.filter(l => l !== label) : [...now, label]; if (next.length) localStorage.setItem(FOLD_KEY, JSON.stringify(next)); else localStorage.removeItem(FOLD_KEY); return next; });
    const [width, setWidth] = useState(DEFAULT_WIDTH);
    useLayoutEffect(() => { const saved = Number(localStorage.getItem(WIDTH_KEY)); if (saved) setWidth(clampWidth(saved)); }, []);
    const saveWidth = (next: number) => { setWidth(next); if (next === DEFAULT_WIDTH) localStorage.removeItem(WIDTH_KEY); else localStorage.setItem(WIDTH_KEY, String(next)); };
    // The logo and the bottom link stay put; only the menu between them scrolls, and its scrollbar shows as a thin pill only while it moves.
    const scrollTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const showScrollbar = (event: React.UIEvent<HTMLElement>) => {
        const menu = event.currentTarget;
        menu.dataset.scrolling = "true";
        clearTimeout(scrollTimer.current);
        scrollTimer.current = setTimeout(() => { delete menu.dataset.scrolling; }, 900);
    };
    useEffect(() => () => clearTimeout(scrollTimer.current), []);
    const brand = <Link href="/" className="workspace-brand" aria-label="PACT home" onClick={() => setOpen(false)}><PactLogo /><span className="brand-expansion">Project Agent Context Tracker</span></Link>;
    const navigation = <>
        {brand}
        <nav aria-label="Primary" className="workspace-nav" onScroll={showScrollbar}>
            {menu.map(section => {
                const items = section.items.filter(item => admin || !item.adminOnly);
                if (!items.length) return null;
                const folded = foldedGroups.includes(section.label) && area !== section.label;
                const heading = <button type="button" className="nav-group-toggle" aria-expanded={!folded} onClick={() => toggleFold(section.label)}><span>{section.label}</span><ChevronRight size={13} aria-hidden="true" /></button>;
                return <div className="nav-group" key={section.label}>{heading}{!folded && items.map(({ href, label, icon: Icon, external, indent, boardId }) => { const here = boardId ? currentPath === "/tasks" && boardId === openBoard : active(href); return <Link key={href} href={href} className={indent ? "nav-indent" : undefined} aria-current={here ? "page" : undefined} title={label} onClick={() => setOpen(false)}>{!indent && <Icon size={17} strokeWidth={1.7} />}<span className="nav-label">{label}</span>{external && <ArrowUpRight size={13} />}</Link>; })}</div>;
            })}
        </nav>
        {/* Administrators reach agent access through Settings; every other member connects their agents here. */}
        <div className="workspace-sidebar-bottom">{admin
            ? <Link href="/settings" aria-current={active("/settings") || active("/admin") ? "page" : undefined} onClick={() => setOpen(false)}><Settings2 size={17} strokeWidth={1.6} /><span>Settings</span></Link>
            : <Link href="/admin/mcp" aria-current={active("/admin/mcp") ? "page" : undefined} onClick={() => setOpen(false)}><Plug size={17} strokeWidth={1.6} /><span>Connect an agent</span></Link>}</div>
    </>;
    const breadcrumb = <nav className="workspace-breadcrumb" aria-label="Breadcrumb">
        <Link href="/">{siteName}</Link><ChevronRight size={13} aria-hidden="true" />
        {openedBoard ? <><Link href="/boards">Boards</Link><ChevronRight size={13} /></> : area && area !== title && <><span>{area}</span><ChevronRight size={13} /></>}
        {sidebar && sidebar.label !== title && sidebar.label !== area && <><Link href="/settings">{sidebar.label}</Link><ChevronRight size={13} /></>}
        <strong aria-current="page">{title}</strong>
    </nav>;
    return <div className="app-shell" style={{ "--sidebar-width": `${width}px` } as React.CSSProperties}>
        <a className="skip-to-content" href="#workspace-content">Skip to content</a>
        <aside className="workspace-sidebar">{navigation}</aside>
        <SidebarResizer width={width} onResize={setWidth} onDone={saveWidth} />
        <header className="workspace-topbar">
                <Sheet open={open} onOpenChange={setOpen}><SheetTrigger asChild><Button variant="ghost" size="icon" className="mobile-menu" aria-label="Open navigation"><Menu size={20} /></Button></SheetTrigger>
                    <SheetContent side="left" className="mobile-sidebar"><SheetTitle className="sr-only">Workspace navigation</SheetTitle><SheetDescription className="sr-only">Navigate your PACT workspace.</SheetDescription>{navigation}</SheetContent>
                </Sheet>
                {brand}
                {breadcrumb}
                <div className="workspace-topbar-actions"><WorkspaceSearch /><NotificationBell /><ThemeToggle />
                    <details className="user-menu"><summary aria-label={`Account menu for ${email}`}><Avatar person={{ id: userId, email, displayName, avatar }} size={32} /></summary>
                        <div className="user-menu-panel"><strong>{displayName?.trim() || email}</strong><span>{displayName?.trim() ? `${email} · ` : ""}{admin ? "Administrator" : "Workspace member"}</span>
                            <ProfileDialog userId={userId} email={email} displayName={displayName} avatar={avatar} />
                            <Link href="/account/notifications">Notification settings</Link>
                            <Link href="/admin/mcp">Connect an agent</Link>
                            {admin && <Link href="/settings">Settings</Link>}
                            <hr />
                            <Link href="/changelog">Changelog</Link>
                            <Link href="/about">About PACT</Link>
                            <hr />
                            <SignOut variant="text" />
                        </div>
                    </details>
                </div>
        </header>
        <div className="workspace-main">
            {sidebar
                ? <div className="settings-layout"><SettingsNav sidebar={sidebar} currentPath={currentPath} /><div id="workspace-content" tabIndex={-1}>{children}</div></div>
                : <div className="workspace-reading-grid"><div id="workspace-content" tabIndex={-1}>{children}</div><PageOutline /></div>}
            <footer className="workspace-footer"><span>PACT<span className="footer-dot">·</span>Project Agent Context Tracker</span><span className="workspace-footer-links">{versionLabel && <Link href="/changelog" className="workspace-version" title="See what changed in this version">{versionLabel}</Link>}<Link href="/about">About PACT<ArrowUpRight size={12} /></Link></span></footer>
        </div>
    </div>;
}
