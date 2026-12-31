import { after } from 'next/server';
import { withSyncActivity } from '@/modules/integrations/sync-activity';

export function githubActivity<T>(run: () => Promise<T>) {
    return withSyncActivity(run, work => after(work));
}
