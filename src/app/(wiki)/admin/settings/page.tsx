import { WikiShell } from "@/components/WikiShell";
import { GlobalsClient } from "@/components/admin/GlobalsClient";
import { requireWikiAdmin } from "@/lib/private-access";

export const dynamic = "force-dynamic";

export default async function BrandingPage() {
    await requireWikiAdmin();
    return <WikiShell currentPath="/admin/settings"><GlobalsClient /></WikiShell>;
}
