import { expect, it } from "vitest";
import { outboxDelay } from "./outbox-delay";

it("stays fast while active, backs off after a minute and resets on work", () => {
    expect([0, 12, 13, 14, 100, 0].map(n => outboxDelay(5, n, NaN))).toEqual([5, 5, 10, 15, 15, 5]);
    expect([13, 14, 15, 16, 100].map(n => outboxDelay(5, n, 60))).toEqual([10, 20, 40, 60, 60]);
    // An interval the operator set higher than the idle wait is kept.
    expect(outboxDelay(30, 100, NaN)).toBe(30);
    expect(outboxDelay(5, 200, 17)).toBe(17);
    expect(outboxDelay(5, 200, 120)).toBe(60);
});
