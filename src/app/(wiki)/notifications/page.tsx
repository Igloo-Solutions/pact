import { WikiShell } from "@/components/WikiShell";
import { NotificationsClient } from "@/components/pact/NotificationsClient";
export default function NotificationsPage() {
    return <WikiShell currentPath="/notifications"><NotificationsClient /></WikiShell>;
}
