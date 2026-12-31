import { WikiShell } from "@/components/WikiShell";
import { AgentMessagesClient } from "@/components/pact/AgentMessagesClient";
export default function AgentMessagesPage() {
    return <WikiShell currentPath="/agent-messages"><AgentMessagesClient /></WikiShell>;
}
