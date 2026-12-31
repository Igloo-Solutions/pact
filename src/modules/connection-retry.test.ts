import { expect, it, vi } from 'vitest';
import { connectWithRetry } from './connection-retry';

it('retries a transient connection timeout and stops after the bound', async () => {
    const pause=vi.fn(async()=>undefined);
    const connect=vi.fn().mockRejectedValueOnce(new Error('Connection terminated due to connection timeout')).mockResolvedValue('connected');
    expect(await connectWithRetry(connect,3,pause)).toBe('connected');
    expect(pause).toHaveBeenCalledWith(1000);
    const failed=vi.fn().mockRejectedValue(Object.assign(new Error('refused'),{code:'ECONNREFUSED'}));
    await expect(connectWithRetry(failed,3,pause)).rejects.toThrow('refused');
    expect(failed).toHaveBeenCalledTimes(3);
});
it('does not retry invalid credentials or the default interactive connection', async () => {
    const connect=vi.fn().mockRejectedValue(Object.assign(new Error('invalid password'),{code:'28P01'}));
    await expect(connectWithRetry(connect,3)).rejects.toThrow('invalid password');
    expect(connect).toHaveBeenCalledTimes(1);
    const timeout=vi.fn().mockRejectedValue(new Error('connection timeout'));
    await expect(connectWithRetry(timeout)).rejects.toThrow();
    expect(timeout).toHaveBeenCalledTimes(1);
});
