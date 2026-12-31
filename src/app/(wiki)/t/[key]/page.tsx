import { notFound, redirect } from "next/navigation";
import { requireWikiUser } from "@/lib/private-access";
import { sessionPrincipalFromRole } from "@/lib/security";
import { taskDestination } from "@/modules/tasks/references";

export default async function TaskPermalink({ params }: { params: Promise<{ key: string }> }) {
    const viewer = sessionPrincipalFromRole(await requireWikiUser());
    const destination = await taskDestination(viewer, (await params).key);
    if (!destination) notFound();
    redirect(destination);
}
