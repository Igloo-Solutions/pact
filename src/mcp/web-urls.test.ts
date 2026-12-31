import { describe, expect, it } from "vitest";
import { publicOrigin } from "@/lib/env";
import { withWebUrls } from "@/modules/web-urls";

describe("PACT result links", () => {
    const origin = publicOrigin();
    it("links related tasks, pins, milestones and decisions without rewriting arbitrary task data", () => {
        const stored = {
            task_key: "T-1", data: { customValues: { taskKey: "T-99" } }, pins: [{ recordId: "doc" }],
            parent: { task_key: "T-2" }, blockedBy: [{ key: "T-3" }], blocks: [{ key: "T-4" }],
            decisions: [{ proposalId: "decision" }], milestone: { id: "milestone" },
        };
        expect(withWebUrls("tasks.get", stored)).toMatchObject({
            webUrl: origin + "/t/T-1", pins: [{ webUrl: origin + "/knowledge?id=doc" }],
            parent: { webUrl: origin + "/t/T-2" }, blockedBy: [{ webUrl: origin + "/t/T-3" }], blocks: [{ webUrl: origin + "/t/T-4" }],
            decisions: [{ webUrl: origin + "/decisions?id=decision" }], milestone: { webUrl: origin + "/milestones?id=milestone" },
        });
        expect(JSON.stringify(stored)).not.toContain("webUrl");
        expect(withWebUrls("context.pending_tasks", [{ result: stored }])).toMatchObject([{ result: { webUrl: origin + "/t/T-1" } }]);
    });

    it("opens pinned revisions, uses the page a result already names, and links scope requests to their milestone", () => {
        expect(withWebUrls("tasks.get", { task_key: "T-1", pins: [{ recordId: "doc", revision: 2 }] }))
            .toMatchObject({ pins: [{ webUrl: origin + "/knowledge?id=doc&revision=2" }] });
        expect(withWebUrls("context.briefing", { pinned: [{ kind: "record", id: "doc", href: "/knowledge?id=doc&revision=2" }], updates: [{ kind: "record", id: "doc", href: "/knowledge?id=doc&revision=5" }] }))
            .toMatchObject({ pinned: [{ webUrl: origin + "/knowledge?id=doc&revision=2" }], updates: [{ webUrl: origin + "/knowledge?id=doc&revision=5" }] });
        expect(withWebUrls("context.read", [{ id: "doc", slug: "example", selected_revision: 3 }])).toMatchObject([{ webUrl: origin + "/knowledge?id=doc&revision=3" }]);
        expect(withWebUrls("context.search", { data: [{ kind: "record", id: "doc", href: "//elsewhere.example/x", slug: "s" }] }))
            .toMatchObject({ data: [{ webUrl: origin + "/knowledge?id=doc" }] });
        expect(withWebUrls("milestones.get", { id: "m", status: "active", key: "M-1", requests: [{ id: "r", milestone_id: "m", task_key: "T-1" }] }))
            .toMatchObject({ requests: [{ webUrl: origin + "/milestones?id=m" }] });
        expect(withWebUrls("pull_requests.list", { data: [{ number: 7, url: "https://github.example/pr/7", tasks: [{ task_key: "T-1" }] }] }))
            .toEqual({ data: [{ number: 7, url: "https://github.example/pr/7", tasks: [{ task_key: "T-1", webUrl: origin + "/t/T-1" }] }] });
    });

    it("sends suggestions to the Triage queue that accepts them", () => {
        expect(withWebUrls("milestones.suggest", { results: [{ ok: true, taskKey: "T-1", outcome: "suggested" }, { ok: true, taskKey: "T-2", outcome: "requested" }] }))
            .toMatchObject({ webUrl: origin + "/milestones/triage?show=suggested", results: [{ webUrl: origin + "/t/T-1" }, {}] });
        expect(withWebUrls("milestones.suggest", { results: [{ ok: true, taskKey: "T-2", outcome: "requested" }] })).toMatchObject({ webUrl: origin + "/milestones/triage?show=requests" });
        expect(withWebUrls("milestones.suggest", { results: [{ ok: false, taskId: "T-3" }] })).not.toHaveProperty("webUrl");
        expect(withWebUrls("notifications.list", [{ id: "n", category: "updates", data: { operation: "milestone.suggested", milestoneId: "m", milestoneKey: "M1" } }]))
            .toMatchObject([{ webUrl: origin + "/milestones/triage?show=suggested&milestone=M1" }]);
    });

    it("keeps the context marker, subtask counts and version in compact task rows", () => {
        const row = { id: "1", task_key: "T-1", version: 4, data: { title: "Parent", statusId: "todo" }, context: true, subtasks: { total: 2, done: 1 } };
        expect(withWebUrls("tasks.list", { summary: true, data: [row] })).toMatchObject({ data: [{ key: "T-1", version: 4, context: true, subtasks: { total: 2, done: 1 }, webUrl: origin + "/t/T-1" }] });
    });

    it("links milestones, task notifications, documents and POCs without linking board IDs", () => {
        expect(withWebUrls("milestones.get", { id: "m", status: "planned", key: "M-1", tasks: [{ task_key: "T-1" }] }))
            .toMatchObject({ webUrl: origin + "/milestones?id=m", tasks: [{ webUrl: origin + "/t/T-1" }] });
        expect(withWebUrls("notifications.list", [{ id: "n", category: "assigned", data: { taskKey: "T-1" } }]))
            .toMatchObject([{ webUrl: origin + "/t/T-1" }]);
        expect(withWebUrls("notifications.list", [{ id: "d", category: "decisions", data: { taskKey: "T-1", proposalId: "p" } }, { id: "x", category: "digest", data: {} }]))
            .toMatchObject([{ webUrl: origin + "/decisions?id=p" }, { webUrl: origin + "/notifications" }]);
        expect(withWebUrls("context.read", [{ id: "doc", slug: "example" }])).toMatchObject([{ webUrl: origin + "/knowledge?id=doc" }]);
        expect(withWebUrls("pocs.list", { data: [{ id: "p" }], boards: [{ id: "b" }] }))
            .toEqual({ data: [{ id: "p", webUrl: origin + "/pocs?poc=p" }], boards: [{ id: "b" }] });
    });
});
