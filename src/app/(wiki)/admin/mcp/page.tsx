import { WikiShell } from "@/components/WikiShell";
import { McpAdminClient } from "@/components/admin/McpAdminClient";
import { mcpHttpUrl } from "@/lib/env";
import { requireWikiUser } from "@/lib/private-access";
import { findGlobal, safeLink } from "@/modules/site-globals/repository";

export const dynamic = "force-dynamic";

/** Agent access. Every member sees the install steps and their own keys; administrators also manage
 *  every key, agent identities and usage. The address is unchanged so documentation, MCP resource
 *  metadata and existing links keep working. The team's setup guide is an instance setting, so each
 *  deployment links its own. */
export default async function McpAdminPage() {
    const user = await requireWikiUser();
    const setupGuideUrl = safeLink((await findGlobal("site-settings")).setupGuideUrl);
    return <WikiShell currentPath="/admin/mcp"><McpAdminClient mcpUrl={mcpHttpUrl()} admin={user.role === "admin"} role={user.role} userId={String(user.id)} setupGuideUrl={setupGuideUrl} /></WikiShell>;
}
