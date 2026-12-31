import { redirect } from "next/navigation";
import { FirstAdminScreen } from "@/components/AccountRecovery";
import { countUsers } from "@/modules/accounts/service";

export const dynamic = "force-dynamic";

/** Bootstrap screen for an empty installation. Once any account exists it only redirects to sign-in. */
export default async function CreateFirstUserPage() {
    if (await countUsers()) redirect("/login");
    return <FirstAdminScreen />;
}
