"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

/** Keep results tied to their query. A slow previous read must never replace the current view. */
export function useOperation<T>(operation: string, input: unknown, delay = 0) {
    const key = JSON.stringify({ operation, input });
    const current = useRef(key);
    current.current = key;
    const sequence = useRef(0), controller = useRef<AbortController | null>(null);
    const [state, setState] = useState<{ key: string; data?: T; error: string; pending: boolean }>({ key, error: "", pending: true });
    const load = useCallback(async () => {
        if (current.current !== key) return;
        const generation = ++sequence.current;
        controller.current?.abort();
        const request = new AbortController(); controller.current = request;
        setState(old => ({ key, data: old.key === key ? old.data : undefined, error: "", pending: true }));
        try {
            const args = JSON.parse(key);
            const data = await api<T>(args.operation, args.input, request.signal);
            if (current.current === key && sequence.current === generation) setState({ key, data, error: "", pending: false });
        } catch (error) {
            if (!request.signal.aborted && current.current === key && sequence.current === generation) {
                setState(old => ({ ...old, error: error instanceof Error ? error.message : "Could not load", pending: false }));
            }
        }
    }, [key]);
    useEffect(() => {
        const timer = setTimeout(() => void load(), delay);
        return () => { clearTimeout(timer); sequence.current++; controller.current?.abort(); };
    }, [load, delay]);
    const matches = state.key === key;
    return { data: matches ? state.data : undefined, error: matches ? state.error : "", loading: !matches || state.pending, load };
}
