import { redirect } from "next/navigation";

/** Administration lives under Settings; the old address still resolves. */
export default function AdminPage() {
    redirect("/settings");
}
