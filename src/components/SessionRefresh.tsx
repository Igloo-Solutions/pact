"use client";
import { useEffect } from "react";
import { createSessionRefresher, isSigningOut, withSessionLock } from "@/lib/session-refresh";

export function SessionRefresh() {
    useEffect(() => {
        const session = createSessionRefresher({
            active: () => document.visibilityState === "visible" && !isSigningOut(),
            refresh: () => withSessionLock(async () => {
                if (isSigningOut() || document.visibilityState !== "visible") return { ok: true, status: 204 };
                return fetch("/api/users/refresh-token", { method: "POST", credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(10_000) });
            }),
        });
        const renew = () => { void session.renew(); };
        document.addEventListener("pointerdown", renew, { passive: true });
        document.addEventListener("keydown", renew);
        document.addEventListener("visibilitychange", renew);
        window.addEventListener("focus", renew);
        renew();
        return () => {
            session.stop();
            document.removeEventListener("pointerdown", renew);
            document.removeEventListener("keydown", renew);
            document.removeEventListener("visibilitychange", renew);
            window.removeEventListener("focus", renew);
        };
    }, []);
    return null;
}
