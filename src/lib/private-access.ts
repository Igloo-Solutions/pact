import { sessionPrincipalFromRole } from "./security";
import { workspace } from "@/modules/workspace";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { sessionFromHeaders, type SessionUser } from "@/modules/accounts/sessions";
import { findGlobal } from "@/modules/site-globals/repository";

export function safeReturnPath(value: string | null): string {
    if (!value || !value.startsWith("/") || value.startsWith("//") || /[\\\r\n]/.test(value)) return "/";
    return value;
}

export type WikiUser = SessionUser;
export type SiteSettings = { siteName: string; shortName: string; subtitle: string | null; description: string | null };

// React memoizes these only within a server render, never across user requests.
export const currentWikiUser = cache(async (): Promise<WikiUser | null> => {
    const requestHeaders = await headers();
    const session = await sessionFromHeaders(requestHeaders);
    return session && !session.user.disabled ? session.user : null;
});

export const requireWikiUser = cache(async (): Promise<WikiUser> => {
    const user = await currentWikiUser();
    if (!user) {
        const requestHeaders = await headers();
        const returnTo = safeReturnPath(requestHeaders.get("x-wiki-return-path"));
        redirect(`/login?returnTo=${encodeURIComponent(returnTo)}`);
    }
    return user;
});

export const requireWikiAdmin = cache(async (): Promise<WikiUser> => {
    const user = await requireWikiUser();
    if (user.role !== "admin") redirect("/");
    return user;
});

export const wikiSiteSettings = cache(async (): Promise<SiteSettings> => {
    await requireWikiUser();
    const settings = await findGlobal("site-settings");
    return {
        siteName: String(settings.siteName ?? "PACT"),
        shortName: String(settings.shortName ?? "PACT"),
        subtitle: (settings.subtitle as string | null) ?? null,
        description: (settings.description as string | null) ?? null,
    };
});

export const wikiWorkspace = cache(async () => {
    const user = await requireWikiUser();
    return workspace(sessionPrincipalFromRole(user)).catch(() => ({
        boards: undefined, members: undefined, agents: undefined, teams: undefined,
    }));
});
