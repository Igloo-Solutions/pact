import { WikiShell } from "@/components/WikiShell";
import { MembersClient } from "@/components/admin/MembersClient";
import { requireWikiAdmin } from "@/lib/private-access";

export const dynamic = "force-dynamic";

export default async function MembersPage() {
    const user = await requireWikiAdmin();
    return <WikiShell currentPath="/admin/members"><MembersClient currentUserId={user.id} /></WikiShell>;
}
