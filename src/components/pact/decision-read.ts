/** Invalidate an in-flight reply immediately, including during the next debounce window. */
export function scheduleDecisionRead(searchChanged: boolean, load: () => Promise<void>, requestId: { current: number }) {
    const timer = setTimeout(() => void load(), searchChanged ? 250 : 0);
    return () => { clearTimeout(timer); requestId.current++; };
}
