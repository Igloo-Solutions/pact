import "../globals.css";
import "../design.css";
import { fontVariables } from "../fonts";
import { headers } from "next/headers";
import { ThemeProvider } from "@/components/ThemeProvider";
export const metadata = { title: "Sign in · PACT", description: "The team's private workspace, where people and agents share knowledge and make decisions together.", icons: { icon: [{ url: "/pact-mark.svg", type: "image/svg+xml" }, { url: "/pact-icon-32.png", sizes: "32x32", type: "image/png" }], apple: "/apple-touch-icon.png" } };
/** Reading the nonce also keeps these pages rendered per request, which their script policy depends on. */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
    const nonce = (await headers()).get("x-nonce") ?? undefined;
    return <html lang="en" className={fontVariables} suppressHydrationWarning><body><ThemeProvider nonce={nonce}>{children}</ThemeProvider></body></html>;
}
