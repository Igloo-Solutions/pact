"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect } from "react";

export function FullscreenClose({ fallbackHref }: { fallbackHref: string }) {
    const router = useRouter();

    const close = useCallback(() => {
        window.close();
        // window.close() is ignored for tabs the user opened themselves,
        // so fall back to the in-wiki view when the tab survives.
        window.setTimeout(() => {
            if (!window.closed) router.push(fallbackHref);
        }, 120);
    }, [fallbackHref, router]);

    useEffect(() => {
        function onKeyDown(event: KeyboardEvent) {
            if (event.key === "Escape") close();
        }
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [close]);

    return (
        <button type="button" className="fullscreen-close" onClick={close}>
            <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
                <path
                    d="M4 4l8 8M12 4l-8 8"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                />
            </svg>
            Close
        </button>
    );
}
