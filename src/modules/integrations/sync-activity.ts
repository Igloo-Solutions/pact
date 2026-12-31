import { AsyncLocalStorage } from 'node:async_hooks';
import type { Transaction } from '../db';

const activity = new AsyncLocalStorage<Set<string>>();
export function requestSync(repositoryId: string) { activity.getStore()?.add(repositoryId); }

/** The transport supplies its response-lifetime hook. No detached promises or idle timer. */
export async function withSyncActivity<T>(run: () => Promise<T>, schedule: (work: () => Promise<void>) => void): Promise<T> {
    const repositories = new Set<string>();
    return activity.run(repositories, async () => {
        try { return await run(); }
        finally {
            if (repositories.size && process.env.PACT_GITHUB_SYNC_ENABLED === 'true') {
                schedule(async () => {
                    const { syncRepositories } = await import('./repository-sync');
                    try {
                        const ids = [...repositories];
                        for (let i=0; i<ids.length; i+=5) await syncRepositories(ids.slice(i,i+5));
                    }
                    catch { console.error(JSON.stringify({ event: 'github.sync_failed', recovery: 'next_activity_or_daily_reconciliation' })); }
                });
            }
        }
    });
}

/** Called only after authorization, within the caller's transaction. Reads respect all backoff. */
export async function refreshOnRead(tx: Transaction, repositoryIds: string[]) {
    if (!repositoryIds.length || process.env.PACT_GITHUB_SYNC_ENABLED !== 'true') return false;
    await tx.query(`UPDATE pact.repositories SET next_sync_at=LEAST(next_sync_at,now())
        WHERE id=ANY($1::uuid[]) AND enabled AND error IS NULL
        AND (sync_checked_at IS NULL OR sync_checked_at < now()-interval '5 minutes')
        AND (lease_until IS NULL OR lease_until<=now())`, [repositoryIds]);
    const pending = (await tx.query(`SELECT id FROM pact.repositories WHERE id=ANY($1::uuid[]) AND enabled
        AND (next_sync_at<=now() OR lease_until>now())`, [repositoryIds])).rows;
    for (const row of pending) requestSync(row.id);
    return pending.length > 0;
}
