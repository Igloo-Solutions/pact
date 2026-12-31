import { describe, expect, it } from "vitest";
import { MAX_ATTACHMENTS, selectFiles } from "./intake";
import { cleanText, extractAddresses, htmlToText, messageKeyOf, normalizeAddress, originalRecipient, parseEmail, stripQuotedReply } from "./parse";
import { fixture, message } from "./test-messages";

const headers = ["X-Gm-Original-To", "X-Original-To"];
const routed = (address: string) => ["support@intake.example", "help@intake.example", "devices@intake.example"].includes(address);

describe("inbound email parsing", () => {
    it("reads a plain message addressed directly to the mailbox, with no original-recipient header", async () => {
        const email = await parseEmail(fixture("direct-no-original-to"));
        expect(email).toMatchObject({
            messageId: "<CAF-direct-0001@mail.customer.example>", messageKey: "caf-direct-0001@mail.customer.example", referenceKeys: [],
            subject: "Order page shows the wrong total", from: { name: "Dana Rivers", address: "dana@customer.example" }, to: ["support@intake.example"], cc: [],
            sentAt: "2026-10-13T14:15:00.000Z", textSource: "plain", attachments: [], returnPath: "<dana@customer.example>", authentication: "spf=pass dkim=pass dmarc=pass",
        });
        expect(email.text).toBe("Hello,\n\nThe order page adds shipping twice when I change the quantity.\n\nThanks,\nDana");
        expect(email.headers["x-gm-original-to"]).toBeUndefined();
        expect(originalRecipient(email, headers, routed)).toEqual({ address: "support@intake.example", source: "To" });
    });

    it("takes the original recipient from X-Gm-Original-To when an alias was routed into the mailbox", async () => {
        const help = await parseEmail(fixture("help-original-to"));
        // The visible To names a list the instance does not route; only the header says the message was for help@.
        expect(help.to).toEqual(["partners@lists.partner.example"]);
        expect(originalRecipient(help, headers, routed)).toEqual({ address: "help@intake.example", source: "X-Gm-Original-To" });
        expect(help.subject).toBe("Portal login fails — reset link expired");
        expect(help.from).toEqual({ name: "Lee, Morgan", address: "lee@partner.example" });
        expect(help.textSource).toBe("plain");
        expect(help.text).toBe("The reset link says it expired after two minutes. See the attached note.");
        expect(help.authentication).toBe("spf=pass dkim=pass dmarc=fail");
        expect(help.attachments.map(file => [file.name, file.contentType, file.inline])).toEqual([["note.txt", "text/plain", false], ["tool.exe", "application/x-msdownload", false]]);
        expect(help.attachments[0].bytes.toString()).toBe("Steps to reproduce: request a reset, wait, click.");

        const devicesMail = await parseEmail(fixture("devices-original-to-html"));
        expect(originalRecipient(devicesMail, headers, routed)).toEqual({ address: "devices@intake.example", source: "X-Gm-Original-To" });
    });

    it("falls back through To and Cc to an address the instance routes, then to the first To address", () => {
        expect(originalRecipient({ headers: {}, to: ["someone@else.example"], cc: ["HELP@intake.example".toLowerCase()] }, headers, routed)).toEqual({ address: "help@intake.example", source: "Cc" });
        expect(originalRecipient({ headers: {}, to: ["someone@else.example"], cc: [] }, headers, routed)).toEqual({ address: "someone@else.example", source: "To" });
        expect(originalRecipient({ headers: {}, to: [], cc: [] }, headers, routed)).toEqual({ address: null, source: "none" });
        // A header the mail system wrote is authoritative even when nothing routes it, so the message is visibly unrouted.
        expect(originalRecipient({ headers: { "x-gm-original-to": ["info@intake.example"] }, to: ["support@intake.example"], cc: [] }, headers, routed)).toEqual({ address: "info@intake.example", source: "X-Gm-Original-To" });
        expect(originalRecipient({ headers: { "x-original-to": ["devices@intake.example"] }, to: ["support@intake.example"], cc: [] }, headers, routed)).toEqual({ address: "devices@intake.example", source: "X-Original-To" });
    });

    it("turns an HTML-only body into text and renders none of it", async () => {
        const email = await parseEmail(fixture("devices-original-to-html"));
        expect(email.textSource).toBe("html");
        expect(email.text).toBe("Hi team,\n\nThe tablet at the front desk froze after the update & will not restart.\n\n- Model: K2\n- Build: 4.1\n\nDetails: ticket page (https://studio.example/tablet/7)");
        expect(email.text).not.toMatch(/alert|color: red|ignored|tracker|</);
        expect(htmlToText("<p>1 &lt; 2 &amp;&amp; <a href=\"javascript:alert(1)\">go</a> <a href=\"mailto:a@b.example\">a@b.example</a></p>")).toBe("1 < 2 && go a@b.example");
    });

    it("lists the messages a reply answers, nearest first, and separates the reply from quoted history", async () => {
        const email = await parseEmail(fixture("reply-in-thread"));
        expect(email.referenceKeys).toEqual(["caf-direct-0001@mail.customer.example", "unrelated-0000@mail.customer.example"]);
        expect(stripQuotedReply(email.text)).toBe("It also happens on the cart page. @everyone please look.");
        expect(stripQuotedReply("Just text\n> not at the end\nmore")).toBe("Just text\n> not at the end\nmore");
        expect(stripQuotedReply("> only a quote")).toBe("> only a quote");
    });

    it("keys a message by its Message-ID, or by its bytes when it has none", async () => {
        expect(messageKeyOf(" <Abc.DEF@Mail.Example> ")).toBe("abc.def@mail.example");
        expect(messageKeyOf("abc@mail.example")).toBe("abc@mail.example");
        expect(messageKeyOf("")).toBeNull();
        expect(messageKeyOf(`<${"a".repeat(500)}@x.example>`)).toMatch(/^sha256:[a-f0-9]{64}$/);
        const raw = message({ messageId: null });
        const first = await parseEmail(raw), again = await parseEmail(Buffer.from(raw));
        expect(first.messageId).toBeNull();
        expect(first.messageKey).toMatch(/^sha256:[a-f0-9]{64}$/);
        expect(again.messageKey).toBe(first.messageKey);
        expect((await parseEmail(message({ messageId: null, body: "Different." }))).messageKey).not.toBe(first.messageKey);
    });

    it("keeps only text a database and a browser can hold", async () => {
        expect(cleanText("a\u0000b\r\nc\u0007\td\uD800")).toBe("ab\nc\td\uFFFD");
        expect(extractAddresses("A <A@x.example>, b@y.example; a@x.example")).toEqual(["a@x.example", "b@y.example"]);
        const email = await parseEmail(message({ subject: "Line one\r\n\tline two", body: "nul\u0000byte" }));
        expect(email.subject).toBe("Line one line two");
        expect(email.text).toBe("nulbyte");
    });

    it("removes a NUL from every header value PACT stores or looks up, so one odd header cannot stop a message being stored", async () => {
        expect(normalizeAddress(" Da\u0000na@Customer.Example ")).toBe("dana@customer.example");
        const email = await parseEmail(message({
            from: "\"Dana\u0000 Rivers\" <da\u0000na@customer.example>", to: "supp\u0000ort@intake.example",
            headers: { "Cc": "o\u0000ther@intake.example", "Reply-To": "an\u0000swer@customer.example", "In-Reply-To": "<par\u0000ent@mail.customer.example>", "References": "<ro\u0000ot@mail.customer.example> <par\u0000ent@mail.customer.example>", "X-Gm-Original-To": "he\u0000lp@intake.example" },
            attachments: [{ name: "no\u0000te.txt", type: "text/pl\u0000ain", bytes: Buffer.from("note") }],
        }));
        expect(email.referenceKeys).toEqual(["parent@mail.customer.example", "root@mail.customer.example"]);
        expect(email).toMatchObject({ from: { name: "Dana Rivers", address: "dana@customer.example" }, replyTo: "answer@customer.example", to: ["support@intake.example"], cc: ["other@intake.example"] });
        expect(originalRecipient(email, headers, routed)).toEqual({ address: "help@intake.example", source: "X-Gm-Original-To" });
        expect(email.attachments.map(file => [file.name, file.contentType])).toEqual([["note.txt", "text/plain"]]);
        expect(JSON.stringify(email)).not.toContain("\\u0000");
    });
});

describe("inbound email files", () => {
    it("keeps images pasted into the body as attachments, after attached files and under the attachment rules", async () => {
        const email = await parseEmail(fixture("inline-screenshot"));
        expect(email.text).toContain("The tablet shows this after I pay:");
        expect(email.attachments.map(file => [file.name, file.contentType, file.inline])).toEqual([
            ["image.png", "image/png", true], [null, "image/jpeg", true], ["logo.png", "image/png", true], ["old.bmp", "image/bmp", true], ["logo.png", "image/png", true],
        ]);
        const { accepted, skipped } = selectFiles(email.attachments);
        // The unnamed image is named by its position and type; the logo repeated in one message is kept once.
        expect(accepted.map(file => [file.name, file.contentType, file.inline, file.bytes.length > 0])).toEqual([
            ["image.png", "image/png", true, true], ["inline-image-2.jpg", "image/jpeg", true, true], ["logo.png", "image/png", true, true],
        ]);
        expect(accepted[0].sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(skipped).toEqual(["old.bmp (image/bmp is not an accepted file type)"]);
    });

    it("lets attached files go first when a message has more files than a task takes", () => {
        const file = (name: string, inline: boolean) => ({ name, contentType: "image/png", bytes: Buffer.from(name), inline });
        const inline = Array.from({ length: 5 }, (_, index) => file(`pasted-${index + 1}.png`, true));
        const attached = Array.from({ length: MAX_ATTACHMENTS - 2 }, (_, index) => file(`attached-${index + 1}.png`, false));
        const { accepted, skipped } = selectFiles([...inline, ...attached]);
        expect(accepted).toHaveLength(MAX_ATTACHMENTS);
        expect(accepted.slice(0, MAX_ATTACHMENTS - 2).every(entry => !entry.inline)).toBe(true);
        expect(accepted.slice(-2).map(entry => entry.name)).toEqual(["pasted-1.png", "pasted-2.png"]);
        expect(skipped).toEqual([3, 4, 5].map(index => `pasted-${index}.png (more than ${MAX_ATTACHMENTS} attachments)`));
        expect(selectFiles([{ name: null, contentType: "image/png", bytes: Buffer.alloc(0), inline: true }]).skipped).toEqual(["inline-image-1.png (empty)"]);
    });
});
