import { describe, expect, it, vi } from "vitest";
import { operationError } from "./operations";
import { boundedSetting, poolOptions } from "./runtime-config";

describe("runtime bounds and safe diagnostics", () => {
    it("keeps invalid limits from disabling protections", () => {
        for (const value of [undefined, "0", "-1", "Infinity", "1.5", "10001"]) expect(boundedSetting(value, 3, 10000)).toBe(3);
        expect(boundedSetting("12", 3, 10000)).toBe(12);
        expect(poolOptions().connectionTimeoutMillis).toBeGreaterThan(0);
        expect(poolOptions().statement_timeout).toBeGreaterThan(0);
    });
    it("logs the returned correlation ID without credentials, bodies or SQL", () => {
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            const secret = "private-token-and-document-text";
            const error = Object.assign(new Error(secret), { code: "08006", query: secret });
            const result = operationError(error, { operation: "tasks.list", durationMs: 12 });
            expect(log).toHaveBeenCalledTimes(1);
            const recorded = String(log.mock.calls[0][0]);
            expect(JSON.parse(recorded)).toMatchObject({ correlationId: result.correlationId, operation: "tasks.list", databaseCode: "08006", durationMs: 12 });
            expect(recorded).not.toContain(secret);
            expect(JSON.stringify(result)).not.toContain(secret);
        } finally { log.mockRestore(); }
    });
});
