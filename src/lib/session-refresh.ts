// Renewal is driven by user activity, never an unattended timer. No token is stored in JS.
export const SESSION_REFRESH_INTERVAL = 60 * 60_000;
const RETRY_INTERVAL = 60_000;

export function createSessionRefresher({ refresh, active, now = Date.now }: {
    refresh: () => Promise<{ ok: boolean; status: number }>;
    active: () => boolean;
    now?: () => number;
}) {
    let nextAttempt = 0, busy = false, stopped = false;
    return {
        stop: () => { stopped = true; },
        renew: async () => {
            if (stopped || busy || !active() || now() < nextAttempt) return;
            busy = true;
            nextAttempt = now() + RETRY_INTERVAL;
            try {
                const response = await refresh();
                if (response.ok) nextAttempt = now() + SESSION_REFRESH_INTERVAL;
                else if (response.status === 401 || response.status === 403) stopped = true;
            } catch { /* A network failure is retried on later activity, without interrupting edits. */ }
            finally { busy = false; }
        },
    };
}

let signingOut = false;
let pending: Promise<unknown> = Promise.resolve();
// Serialize refresh and sign-out in this tab, and across tabs where Web Locks are supported.
export function withSessionLock<T>(action: () => Promise<T>): Promise<T> {
    const result = pending.catch(() => undefined).then(async () => {
        if (navigator.locks) return await navigator.locks.request("pact-browser-session", action);
        return await action();
    });
    pending = result;
    return result;
}
export const isSigningOut = () => signingOut;
export async function signOutBrowserSession() {
    signingOut = true;
    try {
        const response = await withSessionLock(() => fetch("/api/users/logout", { method: "POST" }));
        if (!response.ok) throw new Error("Sign-out failed");
    } catch (error) { signingOut = false; throw error; }
}
