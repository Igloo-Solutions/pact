import { expect, it, vi } from "vitest";
import { ownPoll } from "./notification-poll";

it("shares one poll between tabs and promotes the next visible tab", async () => {
    let queue = Promise.resolve();
    const locks = { request: (_name: string, _options: LockOptions, callback: () => Promise<void>) =>
        queue = queue.then(callback) } as unknown as LockManager;
    const stop = vi.fn(), start = vi.fn(() => stop);
    const tabs = [1, 2, 3].map(() => ownPoll(locks, "member", start));
    await Promise.resolve();
    expect(start).toHaveBeenCalledTimes(1);
    tabs[1]();
    tabs[0]();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
    expect(stop).toHaveBeenCalledTimes(1);
    tabs[2]();
    await queue;
    expect(stop).toHaveBeenCalledTimes(2);
});
