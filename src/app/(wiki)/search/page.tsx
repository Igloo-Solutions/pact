import { WikiShell } from "@/components/WikiShell";
import { DiscoverClient } from "@/components/pact/DiscoverClient";
export default function Page(){return <WikiShell currentPath="/search"><DiscoverClient mode="search"/></WikiShell>;}
