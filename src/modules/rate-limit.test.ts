import { describe, expect, it } from "vitest";
import { requestCeiling } from "./rate-limit";

describe("per-actor request ceiling", () => {
    it("keeps 300 unless an instance deliberately raises it", () => {
        expect(requestCeiling(undefined)).toBe(300);
        expect(requestCeiling("")).toBe(300);
        expect(requestCeiling("5000")).toBe(5000);
    });
    it("ignores a value that would disable the limit or make no sense", () => {
        for (const value of ["0", "-1", "abc", "1.5", "Infinity"]) expect(requestCeiling(value)).toBe(300);
    });
});
