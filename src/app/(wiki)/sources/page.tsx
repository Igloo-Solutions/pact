import { WikiShell } from "@/components/WikiShell";
import { ContextClient } from "@/components/pact/ContextClient";
export default function Page(){return <WikiShell currentPath="/sources"><ContextClient area="sources"/></WikiShell>;}