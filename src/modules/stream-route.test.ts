import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ authenticate: vi.fn(), events: vi.fn(), acquire: vi.fn(), renew: vi.fn(), release: vi.fn() }));
vi.mock("@/lib/authenticate", () => ({ authenticateRequest: mocks.authenticate }));
vi.mock("@/modules/rate-limit", () => ({ rateLimit: vi.fn() }));
vi.mock("@/modules/stream-leases", () => ({ acquireStream: mocks.acquire, renewStream: mocks.renew, releaseStream: mocks.release }));
vi.mock("@/modules/operations", () => ({ operations: { "tasks.events": mocks.events }, operationError: (error: { code?: string }) => ({ code: error.code ?? "DEPENDENCY_UNAVAILABLE" }), errorStatus: { RATE_LIMITED: 429 } }));
import { GET } from "@/app/api/pact/events/route";
const actor = { userId: "1", role: "editor", scopes: [], sectionScopes: [] };
function setup() {
    vi.useFakeTimers(); vi.clearAllMocks();
    mocks.authenticate.mockResolvedValue(actor); mocks.events.mockResolvedValue({ data: [], cursor: 0 });
    mocks.acquire.mockResolvedValue("lease"); mocks.renew.mockResolvedValue(true); mocks.release.mockResolvedValue(undefined);
}
afterEach(() => vi.useRealTimers());
it("resumes from Last-Event-ID and releases admission on cancellation", async () => {
    setup();
    const abort = new AbortController();
    const response = await GET(new Request("http://localhost/api/pact/events?boardId=board&after=10", { headers: { "last-event-id": "20" }, signal: abort.signal }));
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('"cursor":20');
    expect(mocks.events).toHaveBeenCalledWith(actor, expect.objectContaining({ after: 20 }));
    await reader.cancel(); expect(mocks.release).toHaveBeenCalledWith("lease");
    abort.abort(); await vi.advanceTimersByTimeAsync(5000);
    expect(mocks.release).toHaveBeenCalledTimes(1);
});
it("ends a live stream when the browser session is revoked", async () => {
    setup();
    mocks.authenticate.mockResolvedValueOnce(actor).mockResolvedValue(null);
    const response = await GET(new Request("http://localhost/api/pact/events?boardId=board"));
    const reader = response.body!.getReader(); await reader.read();
    const error = new TextDecoder().decode((await reader.read()).value);
    expect(error).toContain("UNAUTHENTICATED");
    expect((await reader.read()).done).toBe(true);
    expect(mocks.release).toHaveBeenCalledTimes(1);
});
it("rejects admission with a retry interval before opening a stream", async () => {
    setup(); mocks.acquire.mockRejectedValue({ code: "RATE_LIMITED" });
    const response = await GET(new Request("http://localhost/api/pact/events?boardId=board"));
    expect(response.status).toBe(429); expect(response.headers.get("retry-after")).toBe("5");
});
it("bounds queued output and evicts a consumer that stops reading", async () => {
    setup();
    mocks.events.mockImplementation(async (_actor, input) => ({ data: Array.from({ length: input.limit }, (_, n) => ({ seq: input.after + n + 1, text: "x".repeat(20000) })), cursor: input.after + input.limit }));
    const response = await GET(new Request("http://localhost/api/pact/events?boardId=board"));
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.events.mock.calls.length).toBeLessThanOrEqual(6);
    await vi.advanceTimersByTimeAsync(60000);
    expect(mocks.release).toHaveBeenCalledTimes(1);
    await response.body!.cancel();
});
