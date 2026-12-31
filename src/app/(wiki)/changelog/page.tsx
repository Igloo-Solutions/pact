import { WikiShell } from "@/components/WikiShell";
import { ChangelogClient } from "@/components/pact/ChangelogClient";
export default function ChangelogPage() {
    return <WikiShell currentPath="/changelog"><ChangelogClient /></WikiShell>;
}
