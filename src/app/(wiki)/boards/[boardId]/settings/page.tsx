import { WikiShell } from "@/components/WikiShell";
import { BoardSettingsClient } from "@/components/pact/BoardSettingsClient";
import { requireWikiAdmin } from "@/lib/private-access";

export const dynamic = "force-dynamic";

/** Everything specific to one board: its key and timezone, archive state, custom fields and status
 *  labels. Project-wide settings stay under Settings. */
export default async function BoardSettingsPage({ params }: { params: Promise<{ boardId: string }> }) {
    await requireWikiAdmin();
    const { boardId } = await params;
    return <WikiShell currentPath={`/boards/${boardId}/settings`}><BoardSettingsClient boardId={boardId} /></WikiShell>;
}
