/** The one server secret that signs browser sessions, task cursors and POC preview links.
 *  `PACT_SESSION_SECRET` is the current name. `PAYLOAD_SECRET` is still read so an instance
 *  configured before the Payload removal keeps its sessions, cursors and preview links valid:
 *  set the new variable to the same value, then retire the old one. Rotating the value signs
 *  everyone out and invalidates outstanding cursors and preview links; it never touches
 *  API keys, which are verified with the separate `API_KEY_PEPPER`. */
export function sessionSecret(): string {
    const value = process.env.PACT_SESSION_SECRET || process.env.PAYLOAD_SECRET;
    if (!value) throw new Error("PACT_SESSION_SECRET is required (PAYLOAD_SECRET is accepted for compatibility)");
    return value;
}

export function hasSessionSecret(): boolean {
    return Boolean(process.env.PACT_SESSION_SECRET || process.env.PAYLOAD_SECRET);
}
