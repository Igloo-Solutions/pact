/** How long the worker waits before it looks for new events again. It stays at the fast interval through a minute of
 *  finding nothing, so a conversation with short gaps is not slowed, then doubles up to `idle` seconds: 15 unless
 *  PACT_OUTBOX_IDLE_SECONDS says otherwise, and never more than 60. */
export function outboxDelay(interval: number, emptyPasses: number, idle: number) {
    const fast = Math.min(interval, 60);
    const ceiling = Math.max(fast, Math.min(60, idle > 0 ? idle : 15));
    const steps = Math.max(0, emptyPasses - Math.ceil(60 / fast));
    return Math.min(ceiling, fast * 2 ** steps);
}
