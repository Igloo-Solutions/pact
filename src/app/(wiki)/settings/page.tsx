import Link from "next/link";
import { WikiShell } from "@/components/WikiShell";
import { CopyValue, SettingsSection } from "@/components/settings/kit";
import { PageHeader } from "@/components/pact/PageHeader";
import { requireWikiAdmin, wikiSiteSettings } from "@/lib/private-access";
import { mcpHttpUrl } from "@/lib/env";
import { countUsers } from "@/modules/accounts/service";
import { database } from "@/modules/db";
import { InstanceKeySettings } from "@/components/pact/InstanceKeySettings";

export const dynamic = "force-dynamic";

/** General settings: the facts and the few choices that belong to the whole project. The settings menu
 *  beside it leads to each area; board-specific settings live with each board under Boards. */
export default async function SettingsPage() {
    await requireWikiAdmin();
    const count = (sql: string) => database().query(sql).then(result => Number(result.rows[0].n));
    const [site, members, keys, agents, boards, teams] = await Promise.all([
        wikiSiteSettings(),
        countUsers(),
        count("SELECT count(*)::int AS n FROM public.api_keys WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at>now())"),
        count("SELECT count(*)::int AS n FROM pact.agents WHERE NOT disabled"),
        database().query("SELECT min(task_prefix) FILTER (WHERE NOT archived) AS prefix FROM pact.boards").then(result => result.rows[0] as { prefix: string | null }),
        count("SELECT count(*)::int AS n FROM pact.teams WHERE NOT archived"),
    ]);
    const counts: [string, number, string][] = [["Members", members, "/admin/members"], ["Teams", teams, "/admin/teams"], ["Agents", agents, "/admin/mcp?tab=agents"], ["Working keys", keys, "/admin/mcp?tab=all&state=live"]];
    return <WikiShell currentPath="/settings">
        <main className="pact-page settings-page">
            <PageHeader title="General" lede="What the whole project shares. Each board keeps its own settings with the board." />
            <nav className="count-strip" aria-label="At a glance">{counts.map(([label, value, href]) => <Link key={label} href={href}><span>{label}</span><strong>{value}</strong></Link>)}</nav>
            <SettingsSection title="Project" description="The name people see in the menu, the browser tab and email.">
                <dl className="fact-list"><div><dt>Name</dt><dd>{site.siteName || "PACT"}</dd></div>{site.shortName && site.shortName !== site.siteName && <div><dt>Short name</dt><dd>{site.shortName}</dd></div>}</dl>
                <div className="set-actions"><Link className="text-link" href="/admin/settings">Change the name in Branding</Link></div>
            </SettingsSection>
            <SettingsSection title="Agent address" description="Where an agent or tool connects. It also needs a key.">
                <CopyValue label="MCP" value={mcpHttpUrl()} />
                <div className="set-actions"><Link className="text-link" href="/admin/mcp">Set up an agent</Link></div>
            </SettingsSection>
            <SettingsSection title="Key prefix" description="Every task and decision key starts with this, so a key read on its own says which project it came from.">
                <InstanceKeySettings boardPrefix={boards.prefix ?? "TASK"} />
            </SettingsSection>
            <p className="form-note">The database, file storage and secrets are set by whoever runs this instance, in private configuration. They are never shown here.</p>
        </main>
    </WikiShell>;
}
