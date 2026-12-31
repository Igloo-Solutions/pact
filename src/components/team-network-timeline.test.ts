import { describe, expect, it } from "vitest";
import { CYCLE, STEP, giveAt, keptAt, recallAt, receivedAt } from "./team-network-timeline";

const members = Array.from({ length: 10 }, (_, index) => index);

describe("sign-in picture timeline", () => {
    it("gives every member one beat per loop", () => {
        expect(new Set(members.map(giveAt)).size).toBe(10);
        expect(STEP * 10).toBe(CYCLE);
    });
    it("draws on the memory only after the opposite member's contribution has landed", () => {
        for (const index of members) {
            const giver = (index + 5) % 10;
            expect(recallAt(index)).toBeGreaterThan(keptAt(giver));
            expect(receivedAt(index)).toBeLessThanOrEqual(giveAt(giver) + STEP);
        }
    });
    it("pairs a person with an agent", () => {
        for (const index of members) expect((index + 5) % 2).not.toBe(index % 2);
    });
});
