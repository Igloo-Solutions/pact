import { expect, it, vi } from "vitest";
import { createSessionRefresher, SESSION_REFRESH_INTERVAL } from "./session-refresh";

it("renews active sessions at most hourly and never renews a hidden tab", async () => {
    let time = 1000, visible = true;
    const refresh = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const session = createSessionRefresher({ refresh, active: () => visible, now: () => time });
    await session.renew(); await session.renew();
    expect(refresh).toHaveBeenCalledTimes(1);
    time += SESSION_REFRESH_INTERVAL; visible = false;
    await session.renew(); expect(refresh).toHaveBeenCalledTimes(1);
    visible = true; await session.renew(); expect(refresh).toHaveBeenCalledTimes(2);
    session.stop(); time += SESSION_REFRESH_INTERVAL;
    await session.renew(); expect(refresh).toHaveBeenCalledTimes(2);
});

it("coalesces simultaneous activity and retries network failures only after backoff", async () => {
    let time = 1000;
    let finish!: (value: { ok: boolean; status: number }) => void;
    const refresh = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ ok: true, status: 200 });
    const session = createSessionRefresher({ refresh, active: () => true, now: () => time });
    const pending = session.renew(); await session.renew(); expect(refresh).toHaveBeenCalledTimes(1);
    finish({ ok: false, status: 503 }); await pending;
    await session.renew(); expect(refresh).toHaveBeenCalledTimes(1);
    time += 60_000; await session.renew(); expect(refresh).toHaveBeenCalledTimes(2);
    await session.renew(); expect(refresh).toHaveBeenCalledTimes(2);
    time += 60_000; await session.renew(); expect(refresh).toHaveBeenCalledTimes(3);
});

it.each([401, 403])("stops renewal when access is refused with %s", async status => {
    let time = 1000;
    const refresh = vi.fn().mockResolvedValue({ ok: false, status });
    const session = createSessionRefresher({ refresh, active: () => true, now: () => time });
    await session.renew(); time += SESSION_REFRESH_INTERVAL;
    await session.renew(); expect(refresh).toHaveBeenCalledTimes(1);
});
