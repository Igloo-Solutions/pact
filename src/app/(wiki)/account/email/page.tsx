import { redirect } from "next/navigation";

// Keep preference links in previously sent emails working.
export default function EmailSettingsPage() {
    redirect("/account/notifications#email");
}
