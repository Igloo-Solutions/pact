"use client";
import { ThemeProvider as Provider, useTheme } from "next-themes";
import { Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";

/** `nonce` lets the small script that sets the theme before the page paints run under the page's script policy. */
export function ThemeProvider({ nonce, children }: { nonce?: string; children: React.ReactNode }) {
    return <Provider nonce={nonce} attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>{children}</Provider>;
}

export function ThemeToggle() {
    const { resolvedTheme, setTheme } = useTheme();
    return <Button type="button" variant="ghost" size="icon" className="theme-toggle" aria-label="Toggle color theme"
        onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
        <Sun className="theme-sun" size={17} /><Moon className="theme-moon" size={17} />
    </Button>;
}
