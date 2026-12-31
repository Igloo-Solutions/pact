import { setTimeout as delay } from 'node:timers/promises';

/** Retry acquiring a connection only. Never replay a transaction with an uncertain commit. */
export async function connectWithRetry<T>(connect: () => Promise<T>, attempts = 1, pause: (milliseconds:number) => Promise<unknown> = delay): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try { return await connect(); }
        catch (error) {
            const e = error as { code?: string; message?: string };
            const transient = ['ECONNRESET','ECONNREFUSED','ETIMEDOUT','57P03','53300'].includes(e.code ?? '')
                || /connection timeout|connection terminated|timeout exceeded when trying to connect/i.test(e.message ?? '');
            if (!transient || attempt >= attempts) throw error;
            await pause(attempt * 1000);
        }
    }
}
