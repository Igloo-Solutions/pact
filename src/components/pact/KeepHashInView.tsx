"use client";
import { useEffect } from "react";

/** Keeps the section named in the address (#id) in view while the sections above it finish loading,
 *  until the reader scrolls or a few seconds pass. Without it, content that loads above the section pushes it away. */
export function KeepHashInView({ id }: { id: string }) {
    useEffect(() => {
        if (window.location.hash !== `#${id}`) return;
        const target = document.getElementById(id);
        if (!target) return;
        let settled = false;
        const align = () => { if (!settled) target.scrollIntoView({ block: "start" }); };
        const stop = () => { settled = true; observer.disconnect(); };
        const observer = new ResizeObserver(align);
        observer.observe(document.body);
        align();
        const timer = setTimeout(stop, 4000);
        const events = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
        for (const name of events) window.addEventListener(name, stop, { once: true, passive: true });
        return () => { stop(); clearTimeout(timer); for (const name of events) window.removeEventListener(name, stop); };
    }, [id]);
    return null;
}
