import { expect, it, vi } from "vitest";
import { scheduleDecisionRead } from "./decision-read";

it("invalidates old replies while typing and reads once after a pause", () => {
    vi.useFakeTimers();
    try {
        const load = vi.fn(async () => {}), request = { current: 1 };
        const cancel = scheduleDecisionRead(true, load, request);
        vi.advanceTimersByTime(200);
        cancel();
        expect(request.current).toBe(2);
        scheduleDecisionRead(true, load, request);
        vi.advanceTimersByTime(249);
        expect(load).not.toHaveBeenCalled();
        vi.advanceTimersByTime(1);
        expect(load).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
});
