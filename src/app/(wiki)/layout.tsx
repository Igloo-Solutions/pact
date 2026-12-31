import type { Metadata } from "next";
import { headers } from "next/headers";
import { requireWikiUser, currentWikiUser, wikiSiteSettings } from "@/lib/private-access";
import "../globals.css";
import "../pact.css";
import "../design.css";
import "../admin.css";
import "../notifications.css";
import "../milestones.css";
import "../reviews.css";
import "../architecture.css";
import "../settings.css";
import "../overview.css";
import "../documents.css";
import "../shell.css";
import { fontVariables } from "../fonts";
import { ThemeProvider } from "@/components/ThemeProvider";
import { SessionRefresh } from "@/components/SessionRefresh";
import { NotificationProvider } from "@/components/pact/NotificationProvider";
import { observeRunningRelease } from "@/modules/releases/service";
export const dynamic = "force-dynamic";
/** Each instance is a different project and people keep several open at once, so the browser tab
 *  names the project this deployment holds rather than the product. A project whose own name
 *  already says PACT is left alone; anything else is prefixed, giving "PACT · Acme". */
export async function generateMetadata(): Promise<Metadata> {
    const user = await currentWikiUser();
    const settings = user ? await wikiSiteSettings().catch(() => null) : null;
    const project = settings?.siteName?.trim();
    return {
        title: !project ? "PACT" : /pact/i.test(project) ? project : `PACT · ${project}`,
        description: "Shared memory where people and agents share knowledge, make decisions and get the work done.",
        icons: { icon: [{ url: "/pact-mark.svg", type: "image/svg+xml" }, { url: "/pact-icon-32.png", sizes: "32x32", type: "image/png" }], apple: "/apple-touch-icon.png" },
    };
}
export default async function WikiLayout({ children }: { children: React.ReactNode }) {
    const user = await requireWikiUser();
    await observeRunningRelease();
    const nonce = (await headers()).get("x-nonce") ?? undefined;
    return <html lang="en" className={fontVariables} suppressHydrationWarning><body><ThemeProvider nonce={nonce}><SessionRefresh /><NotificationProvider key={String(user.id)} userId={String(user.id)}>{children}</NotificationProvider></ThemeProvider></body></html>;
}
