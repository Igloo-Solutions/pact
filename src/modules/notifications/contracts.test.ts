import { describe, expect, it } from "vitest";
import { notificationHref, notificationSummary, type Notification } from "./contracts";
import { emailCategory, notificationCategory } from "./preferences";

const notice = (patch: Partial<Notification> = {}): Notification => ({ id: "notification", category: "updates", task_id: null, created_at: "2026-10-09T12:00:00Z", read_at: null, archived_at: null, data: { operation: "tasks.update", title: "Task" }, ...patch });
describe("notification presentation and delivery categories", () => {
    it("links to tasks before related decisions and to a digest's own board", () => {
        expect(notificationHref(notice({ task_id: "task&query", data: { title: "Task", operation: "decision.objected", boardId: "board", proposalId: "decision" } }))).toBe("/tasks?boardId=board&taskId=task%26query");
        expect(notificationHref(notice({ data: { title: "Decision", operation: "decision.review", proposalId: "decision" } }))).toBe("/decisions?id=decision");
        expect(notificationHref(notice({ category: "digest", data: { title: "Summary", operation: "daily-digest", boardId: "board" } }))).toBe("/tasks?boardId=board&view=my-open");
        expect(notificationHref(notice())).toBe("/notifications");
    });
    it("separates offers from assignments", () => {
        expect(notificationCategory({ operation: "tasks.create", reason: "offered", recipient: "4" })).toBe("offered");
    });
    it("distinguishes assignment from updates on an assigned task, including agents", () => {
        const input = { recipient: "4", reason: "assigned", operation: "tasks.update", data: { before: { assigneeId: "2" }, after: { assigneeId: "4" } } };
        expect(notificationCategory(input)).toBe("assigned");
        expect(notificationCategory({ ...input, data: { before: { assigneeId: "4" }, after: { assigneeId: "4" } } })).toBe("updates");
        const agent = "1999e539-a159-4ca6-8a8b-ef1e6d58b6a2";
        expect(notificationCategory({ ...input, recipient: `agent:${agent}`, data: { before: null, after: { assigneeId: agent } } })).toBe("assigned");
        expect(emailCategory({ ...input, recipient: `agent:${agent}` })).toBeNull();
    });
    it("keeps edited comments in history without adding an ordinary comment email", () => {
        const input = { recipient: "4", reason: "subscribed", operation: "tasks.comment", data: { before: { body: "Earlier" } } };
        expect(notificationCategory(input)).toBe("updates"); expect(emailCategory(input)).toBeNull();
        expect(notificationCategory({ ...input, reason: "mentioned" })).toBe("mentioned");
        expect(emailCategory({ ...input, reason: "mentioned" })).toBe("mentioned");
        expect(notificationCategory({ ...input, data: { before: null } })).toBe("comments");
        expect(notificationCategory({ ...input, operation: "decision.objected" })).toBe("decisions");
        expect(notificationCategory({ ...input, operation: "daily-digest" })).toBe("digest");
    });
    it("says why a decision needs attention and resolves the actor's readable name", () => {
        expect(notificationSummary(notice({ category: "decisions", data: { title: "Decision", operation: "decision.review" } }))).toBe("Your agreement is needed");
        expect(notificationSummary(notice({ category: "mentioned", actorName: "Taylor", data: { title: "Task", operation: "tasks.comment" } }))).toBe("Taylor mentioned you");
    });
});
