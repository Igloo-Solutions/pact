import { WikiShell } from "@/components/WikiShell";
import { CodeContextClient } from "@/components/pact/CodeContextClient";
export default function Page(){return <WikiShell currentPath="/code"><CodeContextClient/></WikiShell>;}
