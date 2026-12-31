/** Queue visible tabs for the same lock. Hiding or closing the owner promotes the next tab. */
export function ownPoll(locks: LockManager | undefined, name: string, start: () => () => void) {
    if (!locks) return start();
    const abort = new AbortController();
    const { signal } = abort;
    let stop: (() => void) | undefined;
    void locks.request(name, { signal }, async () => {
        if (signal.aborted) return;
        stop = start();
        await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    }).catch(() => {
        if (!signal.aborted) stop = start();
    });
    return () => { stop?.(); abort.abort(); };
}
