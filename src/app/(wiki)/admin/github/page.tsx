import { WikiShell } from "@/components/WikiShell";
import { GithubAdminClient } from "@/components/admin/GithubAdminClient";
import { requireWikiAdmin } from "@/lib/private-access";

export const dynamic = "force-dynamic";

export default async function GithubAdminPage() {
    await requireWikiAdmin();
    return <WikiShell currentPath="/admin/github"><GithubAdminClient /></WikiShell>;
}
