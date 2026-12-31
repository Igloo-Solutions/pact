import { WikiShell } from "@/components/WikiShell";
import { TeamSettings } from "@/components/pact/TeamSettings";
import { requireWikiAdmin } from "@/lib/private-access";

export const dynamic = "force-dynamic";

export default async function TeamsPage() {
    await requireWikiAdmin();
    return <WikiShell currentPath="/admin/teams"><TeamSettings /></WikiShell>;
}
