import { WikiShell } from "@/components/WikiShell";
import { InboundEmailAdminClient } from "@/components/admin/InboundEmailAdminClient";
import { requireWikiAdmin } from "@/lib/private-access";

export const dynamic = "force-dynamic";

export default async function InboundEmailAdminPage() {
    await requireWikiAdmin();
    return <WikiShell currentPath="/admin/inbound-email"><InboundEmailAdminClient /></WikiShell>;
}
