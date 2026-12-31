import { describe, expect, it } from "vitest";
import { renderEmail } from "./email-template";
import { emailCategory } from "@/modules/notifications/preferences";

const base = { siteName: "Acme", origin: "https://pact.acme.example", reason: "someone mentioned you", settingsUrl: "https://pact.acme.example/account/email" };

describe("email template", () => {
    it("escapes everything a person wrote and keeps line breaks in quotes", () => {
        const { html, text } = renderEmail({ ...base, preview: "Sam <b>mentioned</b> you", eyebrow: "OPS-26 · Operations", heading: "Give <Alex> & Jordan handles",
            intro: "Sam mentioned you in a comment.", quote: { text: "Can you <script>alert(1)</script>\nlook at this?", by: "Sam" }, button: { label: "Open the task", url: "https://pact.acme.example/tasks?boardId=b&taskId=t" } });
        expect(html).not.toContain("<script>");
        expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;<br>look at this?");
        expect(html).toContain("Give &lt;Alex&gt; &amp; Jordan handles");
        expect(html).toContain('href="https://pact.acme.example/tasks?boardId=b&amp;taskId=t"');
        expect(html).toContain('href="https://pact.acme.example/account/email"');
        expect(html).toContain(">A<");
        expect(text).toContain("> Can you <script>alert(1)</script>\n> look at this?");
        expect(text).toContain("Open the task: https://pact.acme.example/tasks?boardId=b&taskId=t");
        expect(text).toContain("Choose which emails you get: https://pact.acme.example/account/email");
    });
    it("never links anything but http(s)", () => {
        const { html } = renderEmail({ ...base, preview: "x", heading: "x", intro: "x", button: { label: "Open", url: "javascript:alert(1)" }, items: [{ label: "A-1", title: "t", url: "data:text/html,x" }] });
        expect(html).not.toContain("javascript:");
        expect(html).not.toContain("data:text");
    });
    it("clips a very long quote", () => {
        const { html } = renderEmail({ ...base, preview: "x", heading: "x", intro: "x", quote: { text: "a".repeat(5000) } });
        expect(html).toContain(`${"a".repeat(1199)}…`);
        expect(html).not.toContain("a".repeat(1201));
    });
});

describe("which email a notification is", () => {
    it("names each kind from why the person hears and what happened", () => {
        expect(emailCategory({ operation: "tasks.comment", reason: "mentioned", recipient: "7", data: { before: null } })).toBe("mentioned");
        expect(emailCategory({ operation: "tasks.create", reason: "assigned", recipient: "7", data: { after: { assigneeId: "7" } } })).toBe("assigned");
        expect(emailCategory({ operation: "tasks.update", reason: "assigned", recipient: "7", data: { before: { assigneeId: "3" }, after: { assigneeId: "7" } } })).toBe("assigned");
        expect(emailCategory({ operation: "tasks.update", reason: "assigned", recipient: "7", data: { before: { assigneeId: "7", statusId: "todo" }, after: { assigneeId: "7", statusId: "done" } } })).toBe("updates");
        expect(emailCategory({ operation: "tasks.update", reason: "assigned", recipient: "3", data: { before: { assigneeId: "3" }, after: { assigneeId: "7" } } })).toBe("updates");
        expect(emailCategory({ operation: "tasks.comment", reason: "subscribed", recipient: "7", data: { before: null, after: { body: "hi" } } })).toBe("comments");
        expect(emailCategory({ operation: "tasks.comment", reason: "subscribed", recipient: "7", data: { before: { body: "old" }, after: { body: "new" } } })).toBeNull();
        expect(emailCategory({ operation: "decision.review", reason: "decider", recipient: "7" })).toBe("decisions");
        expect(emailCategory({ operation: "decision.objected", reason: "assigned", recipient: "7" })).toBe("decisions");
        expect(emailCategory({ operation: "daily-digest", reason: "", recipient: "7" })).toBe("digest");
        expect(emailCategory({ operation: "tasks.comment", reason: "mentioned", recipient: "agent:0f8fad5b-d9cb-469f-a165-70867728950e" })).toBeNull();
    });
});
