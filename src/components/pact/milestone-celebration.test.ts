import { describe, expect, it } from "vitest";
import { checksLeft, newlyReached, reachedInFull, readyToReach, targetResult } from "./MilestoneCelebration";

const now = Date.parse("2026-06-20T12:00:00Z");
const reached = { status: "reached" as const, reached_at: "2026-06-18T12:00:00Z", reached_with_exceptions: null, archived_at: null };

describe("milestone celebration", () => {
    it("celebrates only a milestone reached with nothing left over", () => {
        expect(reachedInFull(reached)).toBe(true);
        expect(reachedInFull({ ...reached, reached_with_exceptions: { reason: "Later", by: "user:1", tasks: [], checks: [] } })).toBe(false);
        expect(reachedInFull({ ...reached, status: "dropped" })).toBe(false);
    });
    it("points out a newly reached one until it is archived or two weeks pass", () => {
        expect(newlyReached(reached, now)).toBe(true);
        expect(newlyReached({ ...reached, archived_at: "2026-06-19T12:00:00Z" }, now)).toBe(false);
        expect(newlyReached({ ...reached, reached_at: "2026-06-01T12:00:00Z" }, now)).toBe(false);
    });
    it("is ready only with all work done and every written check ticked", () => {
        expect(readyToReach({ schedule: "complete", checks: { done: 2, total: 2 } })).toBe(true);
        expect(readyToReach({ schedule: "complete", checks: { done: 1, total: 2 } })).toBe(false);
        expect(readyToReach({ schedule: "complete", checks: { done: 0, total: 0 } })).toBe(false);
        expect(readyToReach({ schedule: "unknown", checks: { done: 2, total: 2 } })).toBe(false);
    });
    it("names the checks as what is left once all the work is done", () => {
        expect(checksLeft({ schedule: "complete", checks: { done: 1, total: 2 } })).toBe(true);
        expect(checksLeft({ schedule: "complete", checks: { done: 0, total: 0 } })).toBe(true);
        expect(checksLeft({ schedule: "complete", checks: { done: 2, total: 2 } })).toBe(false);
        expect(checksLeft({ schedule: "on_track", checks: { done: 1, total: 2 } })).toBe(false);
        expect(checksLeft({ schedule: "unknown", checks: { done: 1, total: 2 } })).toBe(false);
    });
    it("compares the finish with the target by calendar day", () => {
        const lateEvening = new Date(2026, 5, 18, 23, 30).toISOString();
        expect(targetResult(lateEvening, null)).toBeNull();
        expect(targetResult(lateEvening, "2026-06-18")).toBe("On its target date");
        expect(targetResult(lateEvening, "2026-06-19")).toBe("1 day before its target");
        expect(targetResult(lateEvening, "2026-06-15")).toBe("3 days after its target");
    });
});
