"use client";
import { useState } from "react";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { signOutBrowserSession } from "@/lib/session-refresh";

export function SignOut({ variant = "icon" }: { variant?: "icon" | "text" }) {
    const [error, setError] = useState("");
    const signOut = async () => {
        try {
            await signOutBrowserSession();
            window.location.assign("/login");
        } catch {
            setError("Sign-out failed. Try again.");
        }
    };
    return <>
        {variant === "text"
            ? <button type="button" className="user-menu-link" onClick={signOut}>Log out</button>
            : <Button type="button" variant="ghost" size="icon" aria-label="Sign out" title="Sign out" onClick={signOut}><LogOut size={16} /></Button>}
        {error && <span role="alert">{error}</span>}
    </>;
}
