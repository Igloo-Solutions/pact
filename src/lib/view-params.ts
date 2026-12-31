"use client";
import { useSearchParams } from "next/navigation";
import { useCallback } from "react";

export type ParamPatch = Record<string, string | number | boolean | null | undefined>;

/** What a page is showing — filters, search, the open record, the page number — belongs in the
 *  address, so a refresh returns to it, Back steps out of it and a link carries it to someone else.
 *  Writes go through the History API, which next/navigation reflects without refetching the page.
 *  Use `history: "push"` for a move a reader would expect Back to undo, such as opening a record. */
export function useViewParams() {
    const params = useSearchParams();
    const set = useCallback((patch: ParamPatch, options?: { history?: "push" | "replace" }) => {
        const next = new URLSearchParams(window.location.search);
        for (const [key, value] of Object.entries(patch)) {
            if (value === null || value === undefined || value === "" || value === false) next.delete(key);
            else next.set(key, value === true ? "1" : String(value));
        }
        if (next.toString() === new URLSearchParams(window.location.search).toString()) return;
        const url = `${window.location.pathname}${next.toString() ? `?${next}` : ""}`;
        window.history[options?.history === "push" ? "pushState" : "replaceState"](null, "", url);
    }, []);
    return [params, set] as const;
}

export const paramNumber = (params: URLSearchParams, name: string, fallback = 0) => {
    const value = Number(params.get(name));
    return Number.isSafeInteger(value) && value >= 0 ? value : fallback;
};
export const paramFlag = (params: URLSearchParams, name: string) => ["1", "true"].includes(params.get(name) ?? "");
export const paramOne = <T extends string>(params: URLSearchParams, name: string, allowed: readonly T[], fallback: T): T => {
    const value = params.get(name) as T | null;
    return value && allowed.includes(value) ? value : fallback;
};
