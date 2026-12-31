import type { Metadata } from "next";
import { publicOrigin } from "@/lib/env";

export { LoginScreen as default } from "@/components/LoginScreen";

/** Keeps the sign-in page out of search results and names one address for it, taken from this workspace's own setting. */
export function generateMetadata(): Metadata {
    return { robots: { index: false, follow: true }, alternates: { canonical: `${publicOrigin()}/login` } };
}
