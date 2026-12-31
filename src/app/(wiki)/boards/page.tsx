import { WikiShell } from "@/components/WikiShell";
import { BoardsClient } from "@/components/pact/BoardsClient";
export default function BoardsPage() { return <WikiShell currentPath="/boards"><BoardsClient /></WikiShell>; }
