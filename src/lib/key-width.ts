"use client";
import { useEffect, useMemo, useState } from "react";

/** Task keys (ACMETASK-1030) sit in narrow ID columns that must never clip or wrap. Their width is measured with the
 *  font the page actually renders, after web fonts load, rather than guessed per character. Before measuring (and on
 *  the server) a generous estimate is used, so a key is never cut while fonts arrive. */
let canvas: HTMLCanvasElement | null = null;
const estimate = (keys: string[], size: number) => Math.ceil(Math.max(0, ...keys.map(k => k.length)) * size * 0.78);

export function measureKeys(keys: string[], size = 11, weight = 500): number {
    if (!keys.length) return 0;
    if (typeof document === "undefined") return estimate(keys, size);
    canvas ??= document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return estimate(keys, size);
    context.font = `${weight} ${size}px ${getComputedStyle(document.body).fontFamily || "sans-serif"}`;
    // .task-key sets letter-spacing .02em, which canvas does not apply; tabular numerals keep digits one width.
    const spacing = 0.02 * size;
    return Math.ceil(Math.max(...keys.map(k => context.measureText(k).width + spacing * k.length)));
}

/** The pixel width of the widest key, re-measured once fonts are ready. */
export function useKeyWidth(keys: string[], size = 11, weight = 500): number {
    const signature = useMemo(() => {
        // Only the longest few keys can be widest; measuring them keeps this cheap on big boards.
        const longest = [...new Set(keys)].sort((a, b) => b.length - a.length).slice(0, 24);
        return longest.join("\n");
    }, [keys]);
    const [measured, setMeasured] = useState<number | null>(null);
    useEffect(() => {
        let live = true;
        const list = signature ? signature.split("\n") : [];
        const run = () => { if (live) setMeasured(measureKeys(list, size, weight)); };
        run();
        void document.fonts?.ready.then(run);
        return () => { live = false; };
    }, [signature, size, weight]);
    const list = signature ? signature.split("\n") : [];
    return measured ?? estimate(list, size);
}
