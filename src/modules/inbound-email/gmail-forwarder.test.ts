import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { verifySignature } from "./transport";

/** The mailbox-side forwarder cannot run outside Google, so its Google services are stood in for here.
 *  What is checked is the part PACT depends on: which messages it picks, that the signature it computes
 *  is one PACT accepts, that it labels a message only when PACT has answered for it, and that no
 *  failure, outage, backlog or interruption makes it lose or permanently skip a message. */
const source = readFileSync(new URL("../../../docs/integrations/gmail-inbound-forwarder.gs", import.meta.url), "utf8");
const secret = `synthetic-${crypto.randomUUID()}`;
// Apps Script bytes are signed 8-bit integers.
const signed = (bytes: Buffer) => Array.from(bytes, byte => (byte > 127 ? byte - 256 : byte));
const unsigned = (bytes: number[]) => Buffer.from(bytes.map(byte => byte & 0xff));
const PERMANENT_BODY = JSON.stringify({ error: { code: "VALIDATION_ERROR", message: "refused", permanent: true } });
const PACT_ERROR_BODY = JSON.stringify({ error: { code: "DEPENDENCY_UNAVAILABLE", message: "try again" } });
/** PACT's answer when it has stored a message (202) or already had it (200). */
const stored = (status: number) => (status === 200 || status === 202 ? JSON.stringify({ data: { id: "00000000-0000-4000-8000-000000000001", state: "processed", duplicate: status === 200 } }) : "{}");
/** A refusal from something in front of PACT, about one message. */
const PROXY_PAGE = { status: 413, body: "<html>Request Entity Too Large</html>" };
const STEPS = ["pact-retry-1m", "pact-retry-5m", "pact-retry-15m", "pact-retry-60m"];

/** An answer from PACT, or from something in front of it: a status alone gets PACT's own body for that
 *  status. 0 stands for no answer at all: the request throws, as UrlFetchApp does on a network failure. */
type Answer = number | { status: number; body: string };
type Options = {
    deleted?: string[]; fetchSeconds?: number; respond?: (id: string) => Answer;
    failModify?: (id: string, change: { addLabelIds?: string[]; removeLabelIds?: string[] }) => boolean; killOnFetch?: (count: number) => boolean;
    /** Gmail fails to read the message's raw bytes. */
    failRead?: (id: string) => boolean;
    /** Apps Script stops the run while it reads the message's raw bytes (out of memory, for example), or while it
     *  changes a message's labels. */
    killOnRead?: (id: string) => boolean; killOnModify?: (id: string, change: { addLabelIds?: string[]; removeLabelIds?: string[] }) => boolean;
    /** Apps Script stops the run just before a script property is written (`value` is null for a deletion), or just
     *  after the property store has committed the write but before the call returns. */
    killOnProperty?: (name: string, value: string | null, previous: string | null) => boolean; killAfterProperty?: (name: string, value: string | null, previous: string | null) => boolean;
    /** The size Gmail records for a message, when it is not the message's own length. */
    sizeEstimate?: (id: string) => number | undefined;
    /** Seeds the script's Math.random, so a run's random order is repeatable. */
    seed?: number;
    /** MailApp fails to send. */
    failMail?: () => boolean;
};
/** A small seeded generator (mulberry32). */
const seeded = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let value = Math.imul(seed ^ (seed >>> 15), 1 | seed); value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value; return ((value ^ (value >>> 14)) >>> 0) / 4294967296; };
const spread = (id: string) => { let value = 0; for (const character of id) value = (value * 31 + character.charCodeAt(0)) % 1000003; return value; };
/** Message ids whose hourly retry falls due in the same pass, as the reviewer built them. */
const samePhase = (count: number, phase = 0, base = 0x19a0000000000000n) => { const found: string[] = []; for (let n = 0; found.length < count; n++) { const id = (base + BigInt(n)).toString(16); if (spread(id) % 60 === phase) found.push(id); } return found; };
function mailbox(messages: Record<string, Buffer>, answers: Answer[], properties: Record<string, string> = { PACT_INTAKE_URL: "https://pact.example/api/inbound-email", PACT_INTAKE_SECRET: secret, PACT_START_AFTER: "1800000000" }, options: Options = {}) {
    const labels: { id: string; name: string; labelListVisibility: string }[] = [], applied: Record<string, string[]> = {};
    const requests: { url: string; options: any; id?: string; at: number }[] = [], queries: string[] = [], pages: { q: string; maxResults: number; pageToken?: string }[] = [], triggers: string[] = [], warnings: string[] = [];
    const schedules: { name: string; minutes?: number; days?: number; hour?: number }[] = [], mails: { to: string; subject: string; body: string }[] = [];
    const deleted = new Set(options.deleted ?? []);
    // The script's clock. Tests move it forward between runs; a request moves it by its duration.
    const clock = { now: 1_800_000_000_000 };
    // When Gmail received each message (internalDate): the start for those there from the start.
    const arrived: Record<string, number> = Object.fromEntries(Object.keys(messages).map(id => [id, clock.now]));
    class ScriptDate extends Date { static now() { return clock.now; } }
    let killed: { properties: Record<string, string>; applied: Record<string, string[]>; requests: number } | null = null;
    // Apps Script ends a run without warning; what the mailbox and properties held by now is all that survives.
    const kill = () => { if (!killed) killed = { properties: { ...properties }, applied: structuredClone(applied), requests: requests.length }; };
    const idOf = (payload: number[]) => Object.keys(messages).find(id => unsigned(payload).equals(messages[id]));
    const api = {
        getProperty: (name: string) => properties[name] ?? null,
        setProperty: (name: string, value: string) => { const previous = properties[name] ?? null; if (options.killOnProperty?.(name, value, previous)) kill(); properties[name] = value; if (options.killAfterProperty?.(name, value, previous)) kill(); },
        getProperties: () => ({ ...properties }),
        deleteProperty: (name: string) => { const previous = properties[name] ?? null; if (options.killOnProperty?.(name, null, previous)) kill(); delete properties[name]; if (options.killAfterProperty?.(name, null, previous)) kill(); },
        setProperties: (values: Record<string, string>) => { Object.assign(properties, values); },
    };
    const labelId = (name: string) => labels.find(label => label.name === name)?.id;
    const sandbox = {
        Date: ScriptDate,
        Math: Object.assign(Object.create(Math), { random: seeded(options.seed ?? 1) }),
        console: { log() {}, warn(text: string) { warnings.push(text); } },
        PropertiesService: { getScriptProperties: () => api },
        LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
        ScriptApp: {
            getProjectTriggers: () => triggers.map(name => ({ getHandlerFunction: () => name })), deleteTrigger: (trigger: { getHandlerFunction(): string }) => { triggers.splice(triggers.indexOf(trigger.getHandlerFunction()), 1); },
            newTrigger: (name: string) => ({ timeBased: () => ({
                everyMinutes: (minutes: number) => ({ create: () => { triggers.push(name); schedules.push({ name, minutes }); } }),
                everyDays: (days: number) => ({ atHour: (hour: number) => ({ create: () => { triggers.push(name); schedules.push({ name, days, hour }); } }) }),
            }) }),
        },
        MailApp: { sendEmail: (to: string, subject: string, body: string) => { if (options.failMail?.()) throw new Error("Service invoked too many times for one day: email."); mails.push({ to, subject, body }); } },
        Utilities: {
            newBlob: (text: string) => ({ getBytes: () => signed(Buffer.from(text, "utf8")) }),
            base64DecodeWebSafe: (text: string) => signed(Buffer.from(text, "base64url")),
            computeHmacSha256Signature: (value: number[], key: number[]) => signed(createHmac("sha256", unsigned(key)).update(unsigned(value)).digest()),
        },
        UrlFetchApp: { fetch: (url: string, request: any) => {
            const id = idOf(request.payload);
            requests.push({ url, options: request, id, at: clock.now });
            if (options.killOnFetch?.(requests.length)) kill();
            const seconds = options.fetchSeconds ?? 0;
            // UrlFetchApp gives up after timeoutSeconds (default 360) and throws.
            if (seconds > (request.timeoutSeconds ?? 360)) { clock.now += (request.timeoutSeconds ?? 360) * 1000; throw new Error(`Timeout: ${url}`); }
            clock.now += seconds * 1000;
            const answer = options.respond ? options.respond(id!) : answers.shift() ?? 202, status = typeof answer === "number" ? answer : answer.status;
            if (status === 0) throw new Error("Address unavailable");
            const body = typeof answer === "number" ? ([400, 413, 415, 422].includes(status) ? PERMANENT_BODY : status >= 400 ? PACT_ERROR_BODY : stored(status)) : answer.body;
            return { getResponseCode: () => status, getContentText: () => body };
        } },
        Gmail: { Users: {
            getProfile: () => ({ emailAddress: "support@intake.example" }),
            Labels: {
                list: () => ({ labels }),
                create: (label: { name: string; labelListVisibility: string }) => { const created = { id: `Label_${labels.length + 1}`, name: label.name, labelListVisibility: label.labelListVisibility }; labels.push(created); return created; },
            },
            Messages: {
                // Like Gmail: honours label: and -label: terms, lists newest first, at most maxResults (default 100, ceiling 500) a page, then a nextPageToken.
                list: (_user: string, request: { q: string; maxResults?: number; pageToken?: string }) => {
                    queries.push(request.q); pages.push({ q: request.q, maxResults: request.maxResults ?? 100, pageToken: request.pageToken });
                    const terms = [...request.q.matchAll(/(-?)label:(\S+)/g)].map(match => ({ without: match[1] === "-", id: labelId(match[2]) }));
                    const size = Math.min(request.maxResults ?? 100, 500), offset = Number(request.pageToken ?? 0);
                    const waiting = Object.keys(messages).filter(id => !deleted.has(id) && terms.every(term => (applied[id] ?? []).includes(term.id!) !== term.without)).reverse();
                    const page = waiting.slice(offset, offset + size);
                    return { ...(page.length ? { messages: page.map(id => ({ id })) } : {}), ...(offset + size < waiting.length ? { nextPageToken: String(offset + size) } : {}) };
                },
                get: (_user: string, id: string, request: { format: string }) => {
                    if (deleted.has(id) || !messages[id]) throw new Error("API call to gmail.users.messages.get failed with error: Requested entity was not found.");
                    if (request.format === "raw" && options.failRead?.(id)) throw new Error("API call to gmail.users.messages.get failed with error: Backend Error");
                    if (request.format === "raw" && options.killOnRead?.(id)) kill();
                    return request.format === "raw" ? { raw: messages[id].toString("base64url") }
                        : { id, labelIds: ["INBOX", ...(applied[id] ?? [])], sizeEstimate: options.sizeEstimate?.(id) ?? messages[id].length, internalDate: String(arrived[id] ?? clock.now) };
                },
                modify: (change: { addLabelIds?: string[]; removeLabelIds?: string[] }, _user: string, id: string) => {
                    if (options.failModify?.(id, change)) throw new Error("Service unavailable");
                    if (options.killOnModify?.(id, change)) kill();
                    applied[id] = [...new Set([...(applied[id] ?? []).filter(label => !(change.removeLabelIds ?? []).includes(label)), ...(change.addLabelIds ?? [])])];
                },
            },
        } },
    };
    vm.runInNewContext(source, sandbox);
    const run = (name: string) => vm.runInNewContext(`${name}()`, sandbox);
    const evaluate = (code: string) => vm.runInNewContext(code, sandbox);
    const names = (id: string) => (applied[id] ?? []).map(entry => labels.find(label => label.id === entry)?.name ?? entry);
    /** The labels a person sees; `step` is the hidden retry label. */
    const labelled = (id: string) => names(id).filter(name => !STEPS.includes(name)).sort();
    const step = (id: string) => names(id).filter(name => STEPS.includes(name));
    const sentIds = () => requests.map(request => request.id);
    const minutes = (count: number) => { clock.now += count * 60_000; };
    const add = (id: string, raw: Buffer, at = clock.now) => { messages[id] = raw; arrived[id] = at; };
    /** Put messages on a retry label, as an earlier run would have left them. */
    const retrying = (ids: string[], at = 0) => { run("labels_"); for (const id of ids) applied[id] = [labelId("pact-retrying")!, labelId(STEPS[at])!]; };
    /** Put the mailbox and properties back as they were when the run was killed. */
    const restoreKilled = () => {
        if (!killed) throw new Error("The run was not killed");
        for (const key of Object.keys(properties)) delete properties[key];
        Object.assign(properties, killed.properties);
        for (const key of Object.keys(applied)) delete applied[key];
        Object.assign(applied, killed.applied);
        requests.splice(killed.requests);
        killed = null;
    };
    const propertyBytes = () => Object.entries(properties).reduce((total, [key, value]) => total + key.length + value.length, 0);
    /** Run once a minute for `count` minutes; a run Apps Script stops is put back as it was when stopped. */
    const runFor = (count: number, each?: (minute: number) => void) => {
        for (let minute = 0; minute < count; minute++) { each?.(minute); run("forwardNewMail"); if (killed) restoreKilled(); clock.now += 60_000; }
    };
    /** PACT_INFLIGHT as saved: the mark and the counted stops. */
    const flight = () => (properties.PACT_INFLIGHT ? JSON.parse(properties.PACT_INFLIGHT) : null) as { id?: string; phase?: string; why?: string; stops?: { id: string; n: number }[] } | null;
    /** Whether Apps Script has stopped the run in progress. */
    const stopped = () => killed !== null;
    return { sandbox, run, evaluate, add, api, requests, labels, labelled, step, retrying, queries, pages, triggers, schedules, mails, properties, warnings, sentIds, minutes, answers, clock, restoreKilled, propertyBytes, arrived, runFor, labelId, flight, stopped };
}
const T0 = 1800000000;
const many = (count: number, prefix: string) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`${prefix}${index + 1}`, Buffer.from(`From: ${prefix}${index + 1}@customer.example\r\n\r\n${prefix} ${index + 1}\r\n`)]));

describe("Gmail inbound forwarder", () => {
    const first = Buffer.from("From: a@customer.example\r\nX-Gm-Original-To: help@intake.example\r\nSubject: café\r\n\r\nBody one — with bytes above 127.\r\n"), second = Buffer.from("From: b@customer.example\r\n\r\nBody two\r\n");
    const third = Buffer.from("From: c@customer.example\r\n\r\nBody three\r\n");

    it("posts each new message raw, oldest first, with a signature PACT accepts and a bounded timeout, and labels what was stored", () => {
        const box = mailbox({ m1: first, m2: second }, [202, 200]);
        box.run("forwardNewMail");
        const base = "after:1800000000 -label:pact-delivered -label:pact-rejected -in:sent -in:drafts -in:chats -in:spam -in:trash";
        expect(box.queries).toEqual([`${base} -label:pact-retry-1m -label:pact-retry-5m -label:pact-retry-15m -label:pact-retry-60m`, ...STEPS.map(label => `${base} label:${label}`)]);
        expect(box.sentIds()).toEqual(["m1", "m2"]);
        for (const [index, raw] of [first, second].entries()) {
            const { url, options } = box.requests[index];
            expect(url).toBe("https://pact.example/api/inbound-email");
            expect(options).toMatchObject({ method: "post", contentType: "message/rfc822", muteHttpExceptions: true, followRedirects: false, timeoutSeconds: 30 });
            expect(unsigned(options.payload).equals(raw)).toBe(true);
            const timestamp = options.headers["X-PACT-Timestamp"];
            expect(verifySignature(unsigned(options.payload), timestamp, options.headers["X-PACT-Signature"], [secret], Number(timestamp) * 1000)).toBe(true);
            expect(options.headers["X-PACT-Transport"]).toBe("gmail-apps-script");
            expect(JSON.stringify(options.headers)).not.toContain(secret);
        }
        for (const id of ["m1", "m2"]) { expect(box.labelled(id)).toEqual(["pact-delivered"]); expect(box.step(id)).toEqual([]); }
        // The retry labels are hidden from the label list; the three a person reads are shown.
        expect(box.labels.map(label => [label.name, label.labelListVisibility])).toEqual([
            ["pact-delivered", "labelShow"], ["pact-rejected", "labelShow"], ["pact-retrying", "labelShow"], ...STEPS.map(name => [name, "labelHide"]),
        ]);
        box.run("forwardNewMail");
        expect(box.requests).toHaveLength(2);
    });

    it("labels pact-rejected only on PACT's own permanent answer, never on the same status from something else", () => {
        const refused = mailbox({ m1: first, m2: second }, [413, 202]);
        refused.run("forwardNewMail");
        expect(refused.labelled("m1")).toEqual(["pact-rejected"]); expect(refused.labelled("m2")).toEqual(["pact-delivered"]);
        // An ingress page with the same status says nothing about the message: it is tried again.
        const ingress = mailbox({ m1: first }, [{ status: 413, body: "<html>Request Entity Too Large</html>" }, { status: 400, body: "{\"error\":{}}" }]);
        ingress.run("forwardNewMail");
        expect(ingress.labelled("m1")).toEqual(["pact-retrying"]); expect(ingress.step("m1")).toEqual(["pact-retry-1m"]);
        ingress.minutes(1); ingress.run("forwardNewMail");
        expect(ingress.labelled("m1")).toEqual(["pact-retrying"]); expect(ingress.step("m1")).toEqual(["pact-retry-5m"]);
        for (let run = 0; run < 5 && ingress.requests.length < 3; run++) { ingress.minutes(1); ingress.run("forwardNewMail"); }
        expect(ingress.labelled("m1")).toEqual(["pact-delivered"]); expect(ingress.step("m1")).toEqual([]);
    });

    it("leaves mail where it was while PACT is unavailable, without counting the try", () => {
        for (const status of [429, 503]) {
            const box = mailbox({ m1: first, m2: second, r1: third }, [status]);
            box.retrying(["r1"], 2);
            box.run("forwardNewMail");
            expect(box.requests).toHaveLength(1);
            expect(box.labelled("m1")).toEqual([]); expect(box.step("m1")).toEqual([]);
            box.answers.push(status);
            box.evaluate("attempt_('https://pact.example/api/inbound-email', PropertiesService.getScriptProperties().getProperty('PACT_INTAKE_SECRET'), labels_(), 'r1', 2, { started: Date.now(), end: Date.now() + 300000, sent: 0, failedInARow: 0, stop: false, halt: false, stopOnFailures: true, answered: 0, unreachable: 0, failed: [], doubt: false, probe: false, stops: [], properties: PropertiesService.getScriptProperties() })");
            expect(box.labelled("r1")).toEqual(["pact-retrying"]); expect(box.step("r1")).toEqual(["pact-retry-15m"]);
        }
    });

    it("moves a failing message to retries, goes on with other mail, and tries it less often until hourly, indefinitely", () => {
        const box = mailbox({ m1: first, m2: second, m3: third }, [], undefined, { respond: id => (id === "m1" ? [500, PROXY_PAGE][box.requests.length % 2] : 202) });
        box.run("forwardNewMail");
        expect(box.sentIds()).toEqual(["m1", "m2", "m3"]);
        expect(box.labelled("m1")).toEqual(["pact-retrying"]); expect(box.labelled("m2")).toEqual(["pact-delivered"]);
        for (let minute = 0; minute < 600; minute++) { box.minutes(1); box.run("forwardNewMail"); }
        const tries = box.requests.filter(request => request.id === "m1").map(request => (request.at / 1000 - T0) / 60);
        // Next minute, within 5, within 15, then exactly hourly; never set aside.
        expect(tries.slice(0, 2)).toEqual([0, 1]);
        expect(tries[2] - tries[1]).toBeLessThanOrEqual(5); expect(tries[3] - tries[2]).toBeLessThanOrEqual(15); expect(tries[4] - tries[3]).toBeLessThanOrEqual(60);
        expect(tries.slice(4).map((at, index) => at - tries[index + 3]).slice(1)).toEqual(Array(tries.length - 5).fill(60));
        expect(box.labelled("m1")).toEqual(["pact-retrying"]); expect(box.step("m1")).toEqual(["pact-retry-60m"]);
        expect(box.warnings.at(-1)).toBe("1 message(s) labelled pact-retrying are waiting to be tried again.");
        expect(box.warnings.join("\n")).not.toContain(secret);
    });

    it("never sets mail aside because something else was accepted in the same run", () => {
        const box = mailbox({ m1: first, m2: second }, [202, 0], undefined, { fetchSeconds: 25 });
        box.retrying(["m2"], 3);
        for (let minute = 0; minute < 120; minute++) { box.run("forwardNewMail"); box.minutes(1); box.answers.push(0); }
        expect(box.labelled("m1")).toEqual(["pact-delivered"]);
        expect(box.labelled("m2")).toEqual(["pact-retrying"]);
        expect(box.sentIds().filter(id => id === "m2").length).toBeGreaterThanOrEqual(2);
    });

    it("admits new mail first even with thousands of messages failing, keeps a share for retries, and keeps properties tiny", () => {
        const old = many(3000, "r"), box = mailbox({ ...old, fresh: first }, [], undefined, { respond: id => (id === "fresh" ? 202 : 500) });
        box.retrying(Object.keys(old));
        box.run("forwardNewMail");
        expect(box.sentIds()[0]).toBe("fresh");
        expect(box.labelled("fresh")).toEqual(["pact-delivered"]);
        for (let minute = 0; minute < 60; minute++) { box.minutes(1); box.run("forwardNewMail"); }
        // Every message still waits on a retry label; nothing was dropped and the properties stay small.
        expect(Object.keys(old).every(id => box.labelled(id).includes("pact-retrying"))).toBe(true);
        expect(box.propertyBytes()).toBeLessThan(1500);
        // With new mail and due retries both waiting, a run posts both.
        const mixed = mailbox({ ...many(5, "r"), ...many(30, "n") }, []);
        mixed.retrying(Object.keys(many(5, "r")));
        mixed.run("forwardNewMail");
        expect(mixed.sentIds().filter(id => id!.startsWith("n"))).toHaveLength(15);
        expect(mixed.sentIds().filter(id => id!.startsWith("r"))).toHaveLength(5);
    });

    it("reaches every waiting message across runs, beyond what one run lists, including mail arriving mid-scan", () => {
        // New mail past the thousand one run lists.
        const backlog = mailbox({ old: first, ...many(1100, "n") }, []);
        for (let run = 0; run < 7; run++) { backlog.run("forwardNewMail"); backlog.minutes(1); }
        // Each run takes the oldest of the newest thousand, so the oldest of all is reached on the seventh.
        expect(backlog.labelled("old")).toEqual(["pact-delivered"]);
        expect(backlog.pages.filter(page => page.q.includes("-label:pact-retry-1m"))[0]).toEqual(expect.objectContaining({ maxResults: 100 }));
        let arrivals = 0;
        const list = backlog.evaluate("Gmail.Users.Messages.list") as (user: string, options: unknown) => unknown;
        backlog.evaluate("Gmail.Users.Messages").list = (user: string, options: unknown) => { if (++arrivals === 2) for (let index = 0; index < 3; index++) backlog.add(`during${index}`, Buffer.from(`new ${index}`)); return list(user, options); };
        for (let run = 0; run < 60; run++) { backlog.run("forwardNewMail"); backlog.minutes(1); }
        for (const id of ["during0", "during1", "during2"]) expect(backlog.labelled(id)).toEqual(["pact-delivered"]);
        // Every retry is reached while every try fails, and the waits hold the load down: once all have
        // reached the hourly label, an hour brings about one try each.
        const ids = Object.keys(many(400, "p")), failing = mailbox(many(400, "p"), [], undefined, { respond: () => 500 });
        failing.retrying(ids);
        for (let run = 0; run < 340; run++) { failing.run("forwardNewMail"); failing.minutes(1); }
        const before = failing.requests.length;
        for (let run = 0; run < 60; run++) { failing.run("forwardNewMail"); failing.minutes(1); }
        expect(failing.requests.length - before).toBeLessThanOrEqual(440);
        const tried = new Set(failing.sentIds());
        expect(ids.filter(id => !tried.has(id))).toEqual([]);
        // A saved place Gmail no longer accepts starts the listing again from the newest.
        const stale = mailbox({ m1: first }, []);
        stale.properties.PACT_SCAN_NEW = "expired";
        const original = stale.evaluate("Gmail.Users.Messages.list") as (user: string, options: { pageToken?: string }) => unknown;
        stale.evaluate("Gmail.Users.Messages").list = (user: string, options: { pageToken?: string }) => { if (options.pageToken === "expired") throw new Error("Invalid pageToken"); return original(user, options); };
        stale.run("forwardNewMail");
        expect(stale.labelled("m1")).toEqual(["pact-delivered"]);
        expect(stale.properties.PACT_SCAN_NEW).toBeUndefined();
    });

    it("gives every due retry a turn, even behind retries that keep failing and behind a steady flow of new mail", () => {
        // Four hourly retries due in the same pass; the first three always get a proxy page.
        const same = samePhase(4);
        const healthy = same[3], phase = mailbox(Object.fromEntries(same.map(id => [id, Buffer.from(`From: ${id}@customer.example\r\n\r\n${id}`)])), [], undefined,
            { respond: id => (id === healthy ? 202 : { status: 413, body: "<html>Request Entity Too Large</html>" }) });
        phase.retrying(same, 3);
        for (let run = 0; run < 130; run++) { phase.run("forwardNewMail"); phase.minutes(1); }
        expect(phase.labelled(healthy)).toEqual(["pact-delivered"]);
        expect(same.slice(0, 3).every(id => phase.labelled(id).includes("pact-retrying"))).toBe(true);
        // Five new messages arrive every minute and each request takes 61 seconds: retries still get time.
        const held = "held", flow = mailbox({ [held]: first, ...many(100, "n") }, [], undefined, { fetchSeconds: 25 });
        flow.retrying([held], 3);
        for (let run = 0; run < 120; run++) { for (let index = 0; index < 5; index++) flow.add(`new${run}_${index}`, Buffer.from(`new ${run} ${index}`)); flow.run("forwardNewMail"); flow.minutes(1); }
        expect(flow.labelled(held)).toEqual(["pact-delivered"]);
    });

    it("cannot be cycled into starving a healthy retry by failing retries in other phases", () => {
        // The reviewer's case: the round-4 cohort, plus one more failing hourly retry one pass later.
        const cohort = samePhase(4), healthy = cohort[3], [other] = samePhase(1, 1, 0x19b0000000000000n);
        const proxyPage = { status: 413, body: "<html>Request Entity Too Large</html>" };
        const box = mailbox(Object.fromEntries(cohort.map(id => [id, Buffer.from(`From: ${id}@customer.example\r\n\r\n${id}`)])), [], undefined, { respond: id => (id === healthy ? 202 : proxyPage) });
        box.retrying(cohort, 3);
        for (let run = 0; run < 1200 && !box.labelled(healthy).includes("pact-delivered"); run++) {
            box.run("forwardNewMail");
            if (run === 0) { box.add(other, Buffer.from("other")); box.retrying([other], 3); }
            box.minutes(1);
        }
        expect(box.labelled(healthy)).toEqual(["pact-delivered"]);
        // A failure that concerns one message does not end the run: every due retry was tried in its pass.
        expect(box.sentIds().filter(id => id === cohort[0]).length).toBeGreaterThanOrEqual(1);
        expect(box.warnings.join("\n")).not.toContain("failures in a row");
    });

    it("keeps the retries' turn when new mail keeps getting no answer, and new mail's when retries do", () => {
        // Three new messages that time out arrive every run; a healthy hourly retry still gets through.
        const box = mailbox({ healthy: first }, [], undefined, { respond: id => (id === "healthy" ? 202 : 0) });
        box.retrying(["healthy"], 3);
        // The timed-out arrivals move to retries as well, so the healthy one competes with them, at random, once an hour.
        for (let run = 0; run < 600 && !box.labelled("healthy").includes("pact-delivered"); run++) { for (let index = 0; index < 3; index++) box.add(`poison${run}_${index}`, Buffer.from(`poison ${run} ${index}`)); box.run("forwardNewMail"); box.minutes(1); }
        expect(box.labelled("healthy")).toEqual(["pact-delivered"]);
        // Retries that keep timing out do not keep new mail out either.
        const reverse = mailbox({ fresh: second, ...many(5, "r") }, [], undefined, { respond: id => (id === "fresh" ? 202 : 0) });
        reverse.retrying(Object.keys(many(5, "r")));
        reverse.run("forwardNewMail");
        expect(reverse.labelled("fresh")).toEqual(["pact-delivered"]);
        // A beyond-the-listing cohort the proxy keeps refusing, with one message that times out twice and
        // then goes through. (A cohort that only times out looks like PACT being down: see the breaker.)
        const all = many(1201, "c"); let tries = 0;
        const cohort = mailbox(all, [], undefined, { respond: id => (id === "c1" ? (++tries <= 2 ? 0 : 202) : PROXY_PAGE) });
        cohort.retrying(Object.keys(all), 3);
        let run = 0;
        for (; run < 3000 && !cohort.labelled("c1").includes("pact-delivered"); run++) { cohort.run("forwardNewMail"); cohort.minutes(1); }
        expect(cohort.labelled("c1")).toEqual(["pact-delivered"]);
    });

    it("gives a healthy retry its turn within a few passes whatever the random order, when the places run short", () => {
        // Forty hourly retries fall due together and a run has twenty places: each pass tries half, at random.
        const cohort = samePhase(40), healthy = cohort[17], passes: number[] = [];
        for (let seed = 1; seed <= 12; seed++) {
            const box = mailbox(Object.fromEntries(cohort.map(id => [id, Buffer.from(`From: ${id}@customer.example\r\n\r\n${id}`)])), [], undefined,
                { seed, respond: id => (id === healthy ? 202 : PROXY_PAGE) });
            box.retrying(cohort, 3);
            let run = 0;
            for (; run < 900 && !box.labelled(healthy).includes("pact-delivered"); run++) { box.run("forwardNewMail"); box.minutes(1); }
            expect(box.labelled(healthy)).toEqual(["pact-delivered"]);
            passes.push(Math.ceil(run / 60));
            // A pass tries at most the run's twenty places.
            expect(box.requests.length).toBeLessThanOrEqual(20 * passes.at(-1)!);
        }
        // With a one-in-two chance a pass, no seed needed more than ten passes, and most needed one or two.
        expect(Math.max(...passes)).toBeLessThanOrEqual(10);
        expect(passes.filter(count => count <= 2).length).toBeGreaterThanOrEqual(6);
    });

    // Simulates eight hours over 3,000 messages: about four seconds alone on the CI machine, longer when it is busy.
    it("clears a large hourly backlog once PACT recovers, within the time the guide states", () => {
        const backlog = many(3000, "r"), box = mailbox(backlog, []);
        box.retrying(Object.keys(backlog), 3);
        // A label of 3,000 is listed over three runs, so a message on it comes due about every three
        // hours; one that shifts between pages while the label shrinks waits a further pass.
        const waiting = () => Object.keys(backlog).filter(id => !box.labelled(id).includes("pact-delivered")).length;
        for (let run = 0; run < 180; run++) { box.run("forwardNewMail"); box.minutes(1); }
        expect(waiting()).toBeLessThan(1000);
        for (let run = 0; run < 300; run++) { box.run("forwardNewMail"); box.minutes(1); }
        expect(waiting()).toBe(0);
        expect(box.requests.length).toBe(3000);
    }, 20_000);

    it("bounds each request by the time left in the run and starts none that could not finish", () => {
        // PACT answers in seconds: a request that hangs gives up after 30, and three in a row end the turn.
        const slow = mailbox(many(6, "m"), [], undefined, { fetchSeconds: 181 });
        slow.run("forwardNewMail");
        expect(slow.requests.map(request => request.options.timeoutSeconds)).toEqual([30, 30, 30]);
        expect((slow.clock.now - T0 * 1000) / 1000).toBe(90);
        expect(slow.labelled("m1")).toEqual(["pact-retrying"]);
        const steady = mailbox(many(14, "m"), [], undefined, { fetchSeconds: 25 });
        steady.run("forwardNewMail");
        expect(steady.sentIds()).toHaveLength(12);
        expect((steady.clock.now - T0 * 1000) / 1000).toBeLessThanOrEqual(315);
    });

    it("opens a circuit breaker in an outage, so the day's Apps Script runtime can never run out", () => {
        // The reviewer's case: 400 hourly retries whose requests hang, for a whole day of one-minute runs.
        const backlog = many(400, "r"), box = mailbox(backlog, [], undefined, { fetchSeconds: 181 });
        box.retrying(Object.keys(backlog), 3);
        let runtime = 0;
        for (let minute = 0; minute < 24 * 60; minute++) {
            const start = box.clock.now;
            box.run("forwardNewMail");
            runtime += box.clock.now - start;
            box.clock.now = start + Math.max(60_000, Math.ceil((box.clock.now - start) / 60_000) * 60_000);
        }
        expect(runtime / 3_600_000).toBeLessThan(1);
        expect(box.requests.length).toBeLessThan(60);
        // Fast failures of every kind that says PACT cannot be reached open it the same way.
        for (const answer of [0, 401, 403, 429, 503, { status: 502, body: "<html>Bad gateway</html>" }] as Answer[]) {
            const fast = mailbox(backlog, [], undefined, { respond: () => answer });
            fast.retrying(Object.keys(backlog), 0);
            for (let minute = 0; minute < 180; minute++) { fast.run("forwardNewMail"); fast.minutes(1); }
            expect(fast.requests.length).toBeLessThanOrEqual(40);
        }
    });

    it("delivers the backlog promptly once PACT recovers from a long outage", () => {
        let down = true;
        const backlog = many(400, "r"), box = mailbox(backlog, [], undefined, { respond: () => (down ? 0 : 202) });
        box.retrying(Object.keys(backlog), 3);
        for (let minute = 0; minute < 6 * 60; minute++) { box.add(`new${minute}`, Buffer.from(`new ${minute}`)); box.run("forwardNewMail"); box.minutes(1); }
        down = false;
        const waiting = () => [...Object.keys(backlog), ...Array.from({ length: 360 }, (_, minute) => `new${minute}`)].filter(id => !box.labelled(id).includes("pact-delivered")).length;
        expect(waiting()).toBeGreaterThan(700);
        // The breaker's next probe is at most an hour away; after it, the hourly label comes due within the hour.
        for (let minute = 0; minute < 130 && waiting(); minute++) { box.run("forwardNewMail"); box.minutes(1); }
        expect(waiting()).toBe(0);
    });

    it("tries only one message an hour once the runtime budget is spent in the last 24 hours, across midnight", () => {
        // Four hours spent in the hour before now, past the budget: one probe, then one an hour.
        const box = mailbox(many(5, "m"), []);
        const hour = Math.floor(box.clock.now / 3_600_000);
        box.properties.PACT_RUNTIME = JSON.stringify({ hour: hour - 1, hours: [4 * 3600], next: 0 });
        box.run("forwardNewMail");
        expect(box.requests).toHaveLength(1);
        for (let minute = 0; minute < 59; minute++) { box.minutes(1); box.run("forwardNewMail"); }
        expect(box.requests).toHaveLength(1);
        box.minutes(1); box.run("forwardNewMail");
        expect(box.requests).toHaveLength(2);
        // Once that hour is more than 24 hours old, normal runs resume.
        box.minutes(23 * 60); box.run("forwardNewMail");
        expect(box.requests).toHaveLength(5);

        // The reviewer's case: from 19:00 UTC, 3,000 messages a proxy refuses after 25 seconds each.
        // Every run's runtime counts, and midnight resets nothing.
        const proxy = mailbox(many(3000, "r"), [], undefined, { fetchSeconds: 25, respond: () => ({ status: 413, body: "<html>proxy refuses this message</html>" }) });
        proxy.clock.now = Date.UTC(2027, 0, 15, 19, 0, 0);
        const begin = proxy.clock.now;
        let runtime = 0;
        while (proxy.clock.now - begin < 24 * 3_600_000) {
            const start = proxy.clock.now;
            proxy.run("forwardNewMail");
            runtime += proxy.clock.now - start;
            proxy.clock.now = start + Math.max(60_000, Math.ceil((proxy.clock.now - start) / 60_000) * 60_000);
        }
        expect(runtime / 3_600_000).toBeGreaterThan(2.4);
        expect(runtime / 3_600_000).toBeLessThan(3.5);
    });

    it("books the hourly wait and the breaker's before calling Gmail, so a Gmail listing that hangs and throws cannot use up the runtime quota", () => {
        /** A mailbox whose Gmail listing takes 30 seconds and then throws; counts every Gmail call. */
        const failingGmail = () => {
            const box = mailbox(many(3, "m"), []);
            const calls = { gmail: 0 };
            const messages = box.evaluate("Gmail.Users.Messages") as { list: unknown }, labels = box.evaluate("Gmail.Users.Labels") as { list: () => unknown };
            const listLabels = labels.list;
            labels.list = () => { calls.gmail++; return listLabels(); };
            messages.list = () => { calls.gmail++; box.clock.now += 30_000; throw new Error("Gmail service unavailable"); };
            return { box, calls };
        };
        const runtime = (box: ReturnType<typeof mailbox>) => JSON.parse(box.properties.PACT_RUNTIME) as { hour: number; hours: number[]; next: number };
        // Over the budget: the failed probe still books the next one an hour ahead, and until then no run calls Gmail.
        const over = failingGmail(), hour = Math.floor(over.box.clock.now / 3_600_000), start = over.box.clock.now;
        over.box.properties.PACT_RUNTIME = JSON.stringify({ hour: hour - 1, hours: [4 * 3600], next: 0 });
        expect(() => over.box.run("forwardNewMail")).toThrow(/Gmail service unavailable/);
        expect(runtime(over.box).next).toBe(start + 3_600_000);
        expect(runtime(over.box).hours).toEqual([4 * 3600, 30]);
        const calls = over.calls.gmail;
        for (let minute = 1; minute < 60; minute++) { over.box.clock.now = start + minute * 60_000; over.box.run("forwardNewMail"); }
        expect(over.calls.gmail).toBe(calls);
        over.box.clock.now = start + 60 * 60_000;
        expect(() => over.box.run("forwardNewMail")).toThrow(/Gmail service unavailable/);
        expect(over.calls.gmail).toBeGreaterThan(calls);

        // The reviewer's case: twelve hours of one-minute runs whose listing fails after 30 seconds. Without
        // the booking, six hours of runtime; with it, the budget's two and a half, then one try an hour.
        const day = failingGmail();
        let spent = 0, errors = 0;
        for (let minute = 0; minute < 12 * 60; minute++) {
            const begin = day.box.clock.now;
            try { day.box.run("forwardNewMail"); } catch { errors++; }
            spent += day.box.clock.now - begin;
            day.box.clock.now = begin + 60_000;
        }
        expect(spent / 3_600_000).toBeLessThan(2.7);
        expect(errors).toBeLessThan(500);
        expect(day.box.requests).toHaveLength(0);

        // An open breaker due a probe books its next one at the same interval before listing, so a failing
        // listing does not make every minute a probe.
        const open = failingGmail(), opened = open.box.clock.now;
        open.box.properties.PACT_BREAKER = JSON.stringify({ level: 1, until: opened - 1 });
        expect(() => open.box.run("forwardNewMail")).toThrow(/Gmail service unavailable/);
        expect(JSON.parse(open.box.properties.PACT_BREAKER)).toEqual({ level: 1, until: opened + 10 * 60_000 });
        const before = open.calls.gmail;
        for (let minute = 1; minute < 10; minute++) { open.box.clock.now = opened + minute * 60_000; open.box.run("forwardNewMail"); }
        expect(open.calls.gmail).toBe(before);

        // A run Apps Script stops mid-request is charged the six minutes it may have used, not nothing.
        const stopped = mailbox(many(1, "m"), [], undefined, { killOnFetch: () => true });
        stopped.run("forwardNewMail"); stopped.restoreKilled();
        expect(runtime(stopped).hours.at(-1)).toBe(360);

        // A run whose tries all found PACT unreachable, for two different messages, opens the breaker even when
        // Gmail then throws. (One message failing alone only moves that message on: see the lone message test.)
        const unreachable = mailbox(many(3, "m"), [0, 0], undefined, { failModify: id => id === "m3" });
        expect(() => unreachable.run("forwardNewMail")).toThrow(/Service unavailable/);
        expect(unreachable.sentIds()).toEqual(["m1", "m2"]);
        expect(JSON.parse(unreachable.properties.PACT_BREAKER).level).toBe(0);
    });

    it("keeps every rolling 24 hours under the runtime ceiling, probes included, through Gmail failures and runs Apps Script stops", () => {
        const H = 3_600_000, M = 60_000;
        // The reviewer's case: 41 runs in a row fail in Gmail after 350 seconds, then every run hangs
        // until Apps Script stops it at six minutes, which skips the script's finally block.
        const box = mailbox(many(1, "m"), []), start = box.clock.now, runs: [number, number][] = [];
        let calls = 0;
        const labels = box.evaluate("Gmail.Users.Labels") as { list: () => unknown };
        labels.list = () => {
            calls++;
            box.clock.now += calls <= 41 ? 350_000 : 360_000;
            if (calls <= 41) throw new Error("slow Gmail");
            for (;;) { /* stopped by the six-minute limit */ }
        };
        for (let minute = 0; minute < 48 * 60;) {
            box.clock.now = start + minute * M;
            const begin = box.clock.now, before = calls;
            try { vm.runInNewContext("forwardNewMail()", box.sandbox, { timeout: 50 }); } catch { /* failed or stopped */ }
            if (calls > before) runs.push([begin, box.clock.now]);
            minute = Math.max(minute + 1, Math.ceil((box.clock.now - start) / M));
        }
        expect(calls).toBeGreaterThan(41);
        expect(box.requests).toHaveLength(0);
        // The most runtime in any 24 hours, measured from the runs themselves.
        const busiest = Math.max(...runs.map(([, end]) => runs.reduce((total, [from, to]) => total + Math.max(0, Math.min(to, end) - Math.max(from, end - 24 * H)), 0)));
        expect(busiest).toBeLessThanOrEqual(5 * H);

        // Near the ceiling, even a due probe waits without calling Gmail until the oldest hour leaves.
        const full = mailbox(many(1, "m"), []), now = full.clock.now, hour = Math.floor(now / H);
        let gmail = 0;
        const fullLabels = full.evaluate("Gmail.Users.Labels") as { list: () => unknown }, listLabels = fullLabels.list;
        fullLabels.list = () => { gmail++; return listLabels(); };
        full.properties.PACT_RUNTIME = JSON.stringify({ hour: hour - 10, hours: [4.95 * 3600], next: 0 });
        full.properties.PACT_BREAKER = JSON.stringify({ level: 3, until: now - 1 });
        full.run("forwardNewMail");
        expect(gmail).toBe(0);
        expect(JSON.parse(full.properties.PACT_RUNTIME).next).toBe((hour + 15) * H);
        for (let minute = 1; minute < 15 * 60; minute += 7) { full.clock.now = now + minute * M; full.run("forwardNewMail"); }
        expect(gmail).toBe(0);
        full.clock.now = (hour + 15) * H;
        full.run("forwardNewMail");
        expect(gmail).toBe(1);
        expect(full.requests).toHaveLength(1);
    });

    it("ends a run that cannot read its saved state before writing anything or calling Gmail", () => {
        for (const failing of ["PACT_RUNTIME", "PACT_BREAKER"]) {
            const box = mailbox(many(1, "m"), []), now = box.clock.now;
            let gmail = 0;
            const labels = box.evaluate("Gmail.Users.Labels") as { list: () => unknown }, listLabels = labels.list;
            labels.list = () => { gmail++; return listLabels(); };
            box.properties.PACT_RUNTIME = JSON.stringify({ hour: Math.floor(now / 3_600_000), hours: [4 * 3600], next: now + 3_600_000 });
            const saved = { ...box.properties }, read = box.api.getProperty;
            box.api.getProperty = (name: string) => { if (name === failing) throw new Error("Properties service temporarily unavailable"); return read(name); };
            expect(() => box.run("forwardNewMail")).toThrow(/temporarily unavailable/);
            expect(box.properties).toEqual(saved);
            expect(gmail).toBe(0);
            // Once the store reads again, the booked hour still holds.
            box.api.getProperty = read;
            box.minutes(1); box.run("forwardNewMail");
            expect(gmail).toBe(0);
            expect(JSON.parse(box.properties.PACT_RUNTIME).next).toBe(now + 3_600_000);
        }
        // A value that is not valid JSON still counts as empty, as before.
        const garbled = mailbox(many(1, "m"), [], { PACT_INTAKE_URL: "https://pact.example/api/inbound-email", PACT_INTAKE_SECRET: secret, PACT_START_AFTER: "1800000000", PACT_RUNTIME: "{not json", PACT_BREAKER: "{" });
        garbled.run("forwardNewMail");
        expect(garbled.requests).toHaveLength(1);
    });

    it("labels a message for retry before trying it, so a run killed mid-request or by a label error moves on", () => {
        const killed = mailbox({ m1: first, m2: second }, [], undefined, { killOnFetch: () => true });
        for (let run = 0; run < 3; run++) { killed.run("forwardNewMail"); killed.restoreKilled(); killed.minutes(1); }
        // Not the same first message three times: new mail goes first, and the hung one waits on a retry label.
        expect(killed.sentIds()).toEqual(["m1", "m2", "m1"]);
        expect(killed.labelled("m1")).toEqual(["pact-retrying"]); expect(killed.labelled("m2")).toEqual(["pact-retrying"]);
        // The label call after a delivery fails: the message is on a retry label already and is simply
        // sent again, which PACT answers as a duplicate.
        let broken = true;
        const box = mailbox({ m1: first, m2: second }, [500, 202, 200], undefined, { failModify: (id, change) => broken && id === "m2" && (change.removeLabelIds ?? []).length === 5 });
        expect(() => box.run("forwardNewMail")).toThrow(/Service unavailable/);
        expect(box.labelled("m2")).toEqual(["pact-retrying"]);
        broken = false;
        box.minutes(1); box.run("forwardNewMail");
        expect(box.sentIds()).toEqual(["m1", "m2", "m1", "m2"]);
        expect(box.labelled("m2")).toEqual(["pact-delivered"]);
    });

    /** PACT's answer when it could not store this one message while the database answered. */
    const STORE_FAILED = { status: 500, body: JSON.stringify({ error: { code: "STORE_FAILED", message: "This message could not be stored; send it again later" } }) };
    const HOUR = 3_600_000;
    /** The log line naming a message that was in flight when Apps Script stopped a run, and saying why the stop does not count. */
    // The log lines naming a message that was in flight when Apps Script stopped a run, and how the stop was judged.
    const READING = "read from Gmail or signed", POSTING = "posted to PACT";
    const HINT = " It stays labelled pact-retrying and is tried again; if this keeps happening with the same message, label it pact-rejected by hand to stop trying it.";
    const lead = (id: string) => `Apps Script stopped an earlier run while it was trying message ${id}. `;
    const FIRST = (id: string, where = READING) => `${lead(id)}It was being ${where}. This is its first stop on record; a later stop counts against it only if other mail reaches PACT in between.${HINT}`;
    const COUNTED = (id: string, n: number, where = READING) => `${lead(id)}It was being ${where}, and other mail has reached PACT since its last stop, so this stop counts against it: ${n} of 3 before it is labelled pact-rejected.`;
    const NO_PEER = (id: string, where = READING) => `${lead(id)}It was being ${where}. No other mail has reached PACT since its last stop, so Gmail or PACT may be failing for all mail, and this stop does not count against it.${HINT}`;
    const FINISHED = (id: string) => `${lead(id)}The stop does not count against the message: that run had finished, so the mark was only left behind by a failed save.${HINT}`;
    const SET_ASIDE = (id: string) => `Message ${id} kept stopping Apps Script while it was being tried: 3 stops after other mail had reached PACT since the one before; labelled pact-rejected.`;
    const named = (box: ReturnType<typeof mailbox>, id: string) => box.warnings.filter(text => text.startsWith(`Apps Script stopped an earlier run while it was trying message ${id}.`));

    it("goes on with the rest of the queue when PACT cannot store one message, and does not stop the run", () => {
        const box = mailbox({ m1: first, m2: second, m3: third }, [], undefined, { respond: id => (id === "m2" ? STORE_FAILED : 202) });
        box.run("forwardNewMail");
        expect(box.sentIds()).toEqual(["m1", "m2", "m3"]);
        expect(box.labelled("m1")).toEqual(["pact-delivered"]); expect(box.labelled("m3")).toEqual(["pact-delivered"]);
        expect(box.labelled("m2")).toEqual(["pact-retrying"]); expect(box.step("m2")).toEqual(["pact-retry-1m"]);
        expect(box.properties.PACT_BREAKER).toBeUndefined();
        expect(box.properties.PACT_SCAN_NEW).toBeUndefined();
        box.runFor(30);
        expect(box.labelled("m2")).toEqual(["pact-retrying"]);
        expect(box.properties.PACT_BREAKER).toBeUndefined();
    });

    it("never lets one message that keeps failing hold up new mail while PACT is healthy, whatever its failure", () => {
        for (const failure of ["read", 401, { status: 502, body: "<html>Bad gateway</html>" }, 0] as const) {
            // The failing message arrives first, as new mail; then new mail arrives every hour.
            const box = mailbox({ bad: first }, [], undefined, { respond: id => (id === "bad" && failure !== "read" ? failure : 202), failRead: id => failure === "read" && id === "bad" });
            const arrivals: Record<string, number> = {};
            let breaker = false;
            box.runFor(8 * 60, minute => {
                if (minute % 60 === 30) { box.add(`new${minute}`, Buffer.from(`From: new@customer.example\r\n\r\nnew ${minute}`)); arrivals[`new${minute}`] = box.clock.now; }
                breaker ||= "PACT_BREAKER" in box.properties;
            });
            // Each new message is posted in the run after it arrives, and the breaker never opened.
            expect(Object.keys(arrivals)).toHaveLength(8);
            for (const [id, at] of Object.entries(arrivals)) {
                expect(box.labelled(id)).toEqual(["pact-delivered"]);
                expect(box.requests.find(request => request.id === id)!.at).toBe(at);
            }
            expect(breaker || "PACT_BREAKER" in box.properties).toBe(false);
            // The failing message is still tried, on its retry labels, and never set aside.
            expect(box.labelled("bad")).toEqual(["pact-retrying"]); expect(box.step("bad")).toEqual(["pact-retry-60m"]);
            if (failure === "read") expect(box.sentIds()).not.toContain("bad");
            else expect(box.sentIds().filter(id => id === "bad").length).toBeGreaterThanOrEqual(8);
        }
    });

    it("sets a message aside only when its bytes as read are over 50 MiB, and never on Gmail's estimate alone (Sol review round 2)", () => {
        const MiB50 = 50 * 1024 * 1024;
        // Gmail estimates one message at just over 50 MiB: it is not read or posted, since reading it could stop the
        // run, but the estimate is not proof, so it stays retrying and the log says why, for a person to decide.
        const reads: string[] = [];
        const box = mailbox({ huge: first, m2: second }, [], undefined, { sizeEstimate: id => (id === "huge" ? MiB50 + 1 : undefined) });
        const messages = box.evaluate("Gmail.Users.Messages") as { get: (user: string, id: string, request: { format: string }) => unknown };
        const get = messages.get;
        messages.get = (user, id, request) => { if (request.format === "raw") reads.push(id); return get(user, id, request); };
        box.run("forwardNewMail");
        expect(box.labelled("huge")).toEqual(["pact-retrying"]); expect(box.step("huge")).toEqual(["pact-retry-1m"]);
        expect(box.labelled("m2")).toEqual(["pact-delivered"]);
        expect(box.sentIds()).toEqual(["m2"]);
        expect(reads).toEqual(["m2"]);
        expect(box.warnings).toContain("Message huge is larger than 50 MiB by Gmail's estimate, more than PACT accepts, so it was not read or sent. It stays labelled pact-retrying; if it really is that large, label it pact-rejected by hand.");
        expect(box.properties.PACT_BREAKER).toBeUndefined();
        box.runFor(3 * 60);
        expect(box.labelled("huge")).toEqual(["pact-retrying"]); expect(box.step("huge")).toEqual(["pact-retry-60m"]);
        expect(box.sentIds()).toEqual(["m2"]);
        expect(reads).toEqual(["m2"]);
        expect(box.properties.PACT_BREAKER).toBeUndefined();
        // A message whose estimate is under the limit but whose bytes, as read, are over it is set aside without being
        // posted: its own length is proof. (Gmail is stood in for with bytes that only report their length.)
        const exact = mailbox({ big: first, m2: second }, []);
        const exactMessages = exact.evaluate("Gmail.Users.Messages") as { get: (user: string, id: string, request: { format: string }) => unknown };
        const exactGet = exactMessages.get;
        exactMessages.get = (user, id, request) => (id === "big" && request.format === "raw" ? { raw: { length: MiB50 + 1 } } : exactGet(user, id, request));
        exact.run("forwardNewMail");
        expect(exact.labelled("big")).toEqual(["pact-rejected"]); expect(exact.step("big")).toEqual([]);
        expect(exact.labelled("m2")).toEqual(["pact-delivered"]);
        expect(exact.sentIds()).toEqual(["m2"]);
        expect(exact.warnings).toContain("Message big is larger than 50 MiB, more than PACT accepts, and was not sent; labelled pact-rejected.");
        expect(exact.properties.PACT_BREAKER).toBeUndefined();
    });

    it("never gives up on a message for failures that concern it alone, however long they last", () => {
        for (const failure of [STORE_FAILED, 408, "read"] as const) {
            // On the hourly label, it arrived 500 hours ago, after the forwarder was installed, and keeps failing on its own.
            let failing = true;
            const box = mailbox({ m1: first }, [], { PACT_INTAKE_URL: "https://pact.example/api/inbound-email", PACT_INTAKE_SECRET: secret, PACT_START_AFTER: String(T0 - 600 * 3600) },
                { respond: () => (failing && failure !== "read" ? failure : 202), failRead: () => failing && failure === "read" });
            box.arrived.m1 = T0 * 1000 - 500 * HOUR;
            box.retrying(["m1"], 3);
            box.runFor(6 * 60);
            expect(box.labelled("m1")).toEqual(["pact-retrying"]); expect(box.step("m1")).toEqual(["pact-retry-60m"]);
            expect(box.warnings.join("\n")).not.toContain("pact-rejected.");
            if (failure !== "read") expect(box.sentIds().length).toBeGreaterThanOrEqual(6);
            // Once the failure stops, it is delivered on its next hourly try.
            failing = false;
            box.runFor(61);
            expect(box.labelled("m1")).toEqual(["pact-delivered"]); expect(box.step("m1")).toEqual([]);
        }
    });

    it("sets nothing aside when PACT takes a fault that stops every message for one message's own (Sol review 1)", () => {
        // A fault in PACT that every insert meets while its database answers (a faulty trigger, say): like PACT, the
        // stand-in answers 500 for the first two different messages and 503 from the third, and forgets them on each
        // restart, every 20 minutes here. Old mail waits on the hourly label and new mail keeps arriving.
        let broken = true, seen = new Set<string>(), restartAt = 0;
        const old = Object.keys(many(4, "old"));
        const box = mailbox(many(4, "old"), [], { PACT_INTAKE_URL: "https://pact.example/api/inbound-email", PACT_INTAKE_SECRET: secret, PACT_START_AFTER: String(T0 - 600 * 3600) }, {
            respond: id => {
                if (!broken) return 202;
                if (box.clock.now >= restartAt) { seen = new Set(); restartAt = box.clock.now + 20 * 60_000; }
                if (seen.size < 3) seen.add(id);
                return seen.size >= 3 ? 503 : STORE_FAILED;
            },
        });
        for (const id of old) box.arrived[id] = T0 * 1000 - 300 * HOUR;
        box.retrying(old, 3);
        const fresh: string[] = [];
        box.runFor(10 * 60, minute => { if (minute % 45 === 0) { fresh.push(`new${minute}`); box.add(`new${minute}`, Buffer.from(`From: new@customer.example\r\n\r\nnew ${minute}`)); } });
        expect(box.sentIds().length).toBeGreaterThan(0);
        for (const id of [...old, ...fresh]) expect(box.labelled(id)).toEqual(["pact-retrying"]);
        expect(box.warnings.join("\n")).not.toContain("pact-rejected.");
        // The fault is mended: everything is delivered, nothing was set aside.
        broken = false;
        box.runFor(3 * 60);
        for (const id of [...old, ...fresh]) expect(box.labelled(id)).toEqual(["pact-delivered"]);
    });

    it("never gives up on a message for failures that may concern PACT as a whole, however long they last", () => {
        for (const failure of [0, 401, 403, 429, 503, { status: 502, body: "<html>Bad gateway</html>" }, PROXY_PAGE] as Answer[]) {
            const box = mailbox({ m1: first, m2: second }, [], { PACT_INTAKE_URL: "https://pact.example/api/inbound-email", PACT_INTAKE_SECRET: secret, PACT_START_AFTER: String(T0 - 200 * 3600) }, { respond: () => failure });
            box.arrived.m1 = box.arrived.m2 = T0 * 1000 - 150 * HOUR;
            box.retrying(["m1", "m2"], 3);
            box.runFor(3 * 60);
            for (const id of ["m1", "m2"]) expect(box.labelled(id)).toEqual(["pact-retrying"]);
            expect(box.sentIds().length).toBeGreaterThan(0);
            expect(box.warnings.join("\n")).not.toContain("pact-rejected.");
        }
    });

    it("delivers every message after an outage longer than 72 hours, setting none aside", () => {
        let down = true;
        const box = mailbox({}, [], undefined, { respond: () => (down ? 0 : 202) });
        const sent: string[] = [];
        // A message every three hours through 80 hours in which PACT gives no answer.
        box.runFor(80 * 60, minute => { if (minute % 180 === 0) { sent.push(`m${minute}`); box.add(`m${minute}`, Buffer.from(`From: m${minute}@customer.example\r\n\r\n${minute}`)); } });
        expect(sent.filter(id => box.labelled(id).includes("pact-delivered"))).toEqual([]);
        down = false;
        box.runFor(3 * 60);
        for (const id of sent) expect(box.labelled(id)).toEqual(["pact-delivered"]);
        expect(box.warnings.join("\n")).not.toContain("pact-rejected.");
    });

    it("sets nothing aside when Gmail fails for a while as PACT comes back after an outage longer than 72 hours (Sol review 2)", () => {
        let down = true, gmailFailing = false;
        const box = mailbox({}, [], undefined, { respond: () => (down ? 0 : 202), failRead: () => gmailFailing });
        const sent: string[] = [];
        box.runFor(80 * 60, minute => { if (minute % 180 === 0) { sent.push(`m${minute}`); box.add(`m${minute}`, Buffer.from(`From: m${minute}@customer.example\r\n\r\n${minute}`)); } });
        // PACT answers again, but Gmail fails every read for the next two hours (a backend fault or quota).
        down = false; gmailFailing = true;
        box.runFor(2 * 60);
        for (const id of sent) expect(box.labelled(id)).toEqual(["pact-retrying"]);
        expect(box.warnings.join("\n")).toContain("could not be read");
        gmailFailing = false;
        box.runFor(2 * 60);
        for (const id of sent) expect(box.labelled(id)).toEqual(["pact-delivered"]);
        expect(box.warnings.join("\n")).not.toContain("pact-rejected.");
    });

    it("probes another message than the one the last probe failed on, while any other waits", () => {
        for (let seed = 1; seed <= 8; seed++) {
            const box = mailbox({ bad: first, good: second }, [], undefined, { seed, respond: id => (id === "bad" ? 0 : 202) });
            box.retrying(["bad"], 3);
            box.properties.PACT_BREAKER = JSON.stringify({ level: 2, until: box.clock.now - 1, id: "bad" });
            box.run("forwardNewMail");
            expect(box.sentIds()).toEqual(["good"]);
            expect(box.properties.PACT_BREAKER).toBeUndefined();
        }
        // With nothing else waiting, the same message is probed again.
        const alone = mailbox({ bad: first }, [], undefined, { respond: () => 0 });
        alone.retrying(["bad"], 3);
        alone.properties.PACT_BREAKER = JSON.stringify({ level: 0, until: alone.clock.now - 1, id: "bad" });
        alone.run("forwardNewMail");
        expect(alone.sentIds()).toEqual(["bad"]);
        expect(JSON.parse(alone.properties.PACT_BREAKER)).toMatchObject({ level: 1, skip: ["bad"] });
        // Two messages that fail cannot take every probe in turn: the probe skips the last few it failed on, so a third,
        // healthy message is probed. (A breaker saved by the earlier version, with `id`, is still read.)
        for (let seed = 1; seed <= 8; seed++) {
            const pair = mailbox({ bad1: first, bad2: second, good: third }, [], undefined, { seed, respond: id => (id === "good" ? 202 : 0) });
            pair.retrying(["bad1", "bad2", "good"], 3);
            pair.properties.PACT_BREAKER = JSON.stringify({ level: 2, until: pair.clock.now - 1, skip: ["bad1", "bad2"] });
            pair.run("forwardNewMail");
            expect(pair.sentIds()).toEqual(["good"]);
            expect(pair.properties.PACT_BREAKER).toBeUndefined();
        }
        const older = mailbox({ bad: first, good: second }, [], undefined, { respond: id => (id === "bad" ? 0 : 202) });
        older.retrying(["bad", "good"], 3);
        older.properties.PACT_BREAKER = JSON.stringify({ level: 0, until: older.clock.now - 1, id: "bad" });
        older.run("forwardNewMail");
        expect(older.sentIds()).toEqual(["good"]);
    });

    /** A write of PACT_INFLIGHT: the mark it saves (with its phase), or none when it clears the mark. */
    const markOf = (value: string | null) => (value ? JSON.parse(value) as { id?: string; phase?: string } : null);

    it("never sets aside a message when Apps Script stops the run while saving or clearing its in-flight mark (Sol review 3)", () => {
        // Run for a small message and for one large enough that a stop while reading it could count, so the size rule is
        // not what protects it: a stop as the mark is saved leaves no mark, and one as it is cleared leaves a mark that
        // says the message was being posted, which never counts.
        for (const size of [undefined, 30 * 1024 * 1024]) {
            // Literally: a healthy message whose run Apps Script stops three times just as its mark is saved, before the
            // read, with no request sent. Reading, signing and PACT all work. It is delivered on its next try.
            let saves = 3, stoppedNow = false;
            const healthy = mailbox({ m1: first, m2: second }, [], undefined, {
                sizeEstimate: id => (id === "m1" ? size : undefined),
                killOnProperty: (name, value) => { if (name !== "PACT_INFLIGHT" || markOf(value)?.id !== "m1" || markOf(value)?.phase !== "read" || stoppedNow || saves <= 0) return false; saves--; stoppedNow = true; return true; },
            });
            healthy.runFor(60, () => { stoppedNow = false; });
            expect(saves).toBe(0);
            // The three stopped tries sent nothing; the one request is the try that delivered it.
            expect(healthy.sentIds().filter(id => id === "m1")).toEqual(["m1"]);
            expect(healthy.labelled("m1")).toEqual(["pact-delivered"]); expect(healthy.labelled("m2")).toEqual(["pact-delivered"]);
            expect(healthy.warnings.join("\n")).not.toContain("pact-rejected.");
            expect(healthy.properties.PACT_INFLIGHT).toBeUndefined();
            // Apps Script stops the run just as PACT_INFLIGHT is written for m1, once a run, five times over: as the mark is
            // saved before the read (so no request is sent) and as it is cleared after the answer or at the next run's start.
            // Reading and signing work throughout.
            const plan = ["save", "clear", "save", "clear", "clear"];
            let stoppedThisRun = false, storeFails = true;
            const box = mailbox({ m1: first, m2: second }, [], undefined, {
                sizeEstimate: id => (id === "m1" ? size : undefined),
                respond: id => (id === "m1" && storeFails ? STORE_FAILED : 202),
                killOnProperty: (name, value) => {
                    if (name !== "PACT_INFLIGHT" || stoppedThisRun || !plan.length) return false;
                    const mark = markOf(value), held = markOf(box.properties.PACT_INFLIGHT ?? null);
                    const phase = mark?.id === "m1" && mark.phase === "read" ? "save" : !mark?.id && held?.id === "m1" ? "clear" : null;
                    if (phase !== plan[0]) return false;
                    plan.shift(); stoppedThisRun = true;
                    return true;
                },
            });
            box.runFor(4 * 60, () => { stoppedThisRun = false; });
            expect(plan).toEqual([]);
            expect(box.labelled("m1")).toEqual(["pact-retrying"]);
            expect(box.labelled("m2")).toEqual(["pact-delivered"]);
            expect(box.warnings.join("\n")).not.toContain("pact-rejected.");
            // A mark left by a stop while it was cleared is named in the next run, then cleared, and never counted.
            expect(named(box, "m1").length).toBeGreaterThan(0);
            expect(named(box, "m1").some(text => text.includes("counts against it:"))).toBe(false);
            expect(box.properties.PACT_INFLIGHT).toBeUndefined();
            storeFails = false;
            box.runFor(61);
            expect(box.labelled("m1")).toEqual(["pact-delivered"]);
        }
        // Apps Script stops the run while it labels a delivered message, three times running: PACT answers the
        // repeat as one it already has, and the message is delivered.
        let labelStops = 3;
        const labelling = mailbox({ m1: first }, [202, 200, 200, 200], undefined, { killOnModify: (id, change) => id === "m1" && (change.addLabelIds ?? []).includes(labelling.labelId("pact-delivered")!) && labelStops-- > 0 });
        labelling.runFor(30);
        expect(labelling.sentIds()).toEqual(["m1", "m1", "m1", "m1"]);
        expect(labelling.labelled("m1")).toEqual(["pact-delivered"]);
        // A property store that refuses the mark neither stops the run nor holds up the message.
        const refusing = mailbox({ m1: first }, [202]);
        const write = refusing.api.setProperty;
        refusing.api.setProperty = (name: string, value: string) => { if (name === "PACT_INFLIGHT") throw new Error("Properties service unavailable"); write(name, value); };
        refusing.run("forwardNewMail");
        expect(refusing.labelled("m1")).toEqual(["pact-delivered"]);
        expect(refusing.warnings).toContain("The message in flight could not be named: Properties service unavailable");
        expect(refusing.properties.PACT_INFLIGHT).toBeUndefined();
    });

    /** Gmail's size estimate for a large message (the round before counted stops only from 5 MiB). */
    const BIG = 30 * 1024 * 1024;
    /** New mail every `every` minutes, from `from` on, answered 202: the other mail whose delivery proves Gmail and PACT work. */
    const peers = (box: ReturnType<typeof mailbox>, every: number, from = 0) => (minute: number) => {
        if (minute >= from && minute % every === 0) box.add(`p${minute}`, Buffer.from(`From: peer@customer.example\r\n\r\npeer ${minute}`));
    };
    const peerIds = (box: ReturnType<typeof mailbox>) => [...new Set(box.sentIds().filter((id): id is string => !!id && id.startsWith("p")))];

    it("sets aside a message whose reading crashes Apps Script once other mail has reached PACT between its stops, and never one alone (Robert's condition 1)", () => {
        const reads: string[] = [];
        const box = mailbox({ big: first, m2: second }, [], undefined, { sizeEstimate: id => (id === "big" ? BIG : undefined), killOnRead: id => { if (box.stopped()) return false; reads.push(id); return id === "big"; } });
        box.runFor(60, peers(box, 1, 1));
        expect(box.labelled("big")).toEqual(["pact-rejected"]); expect(box.step("big")).toEqual([]);
        // A first stop on record, then three that each followed a delivery; never posted, never read again once set aside.
        expect(reads.filter(id => id === "big")).toHaveLength(4);
        expect(box.sentIds()).not.toContain("big");
        expect(named(box, "big")).toEqual([FIRST("big"), COUNTED("big", 1), COUNTED("big", 2), COUNTED("big", 3)]);
        expect(box.warnings).toContain(SET_ASIDE("big"));
        for (const id of ["m2", ...peerIds(box)]) expect(box.labelled(id)).toEqual(["pact-delivered"]);
        expect(box.properties.PACT_INFLIGHT).toBeUndefined();
        expect(box.properties.PACT_BREAKER).toBeUndefined();
        // Alone in the mailbox, with no other mail to show that Gmail and PACT work, it is never set aside this way: each
        // stop is named in the log, and a person can set it aside by hand, after which it is never tried again.
        const alone = mailbox({ big: first }, [], undefined, { sizeEstimate: () => BIG, killOnRead: () => true });
        alone.runFor(3 * 60);
        expect(alone.labelled("big")).toEqual(["pact-retrying"]); expect(alone.step("big")).toEqual(["pact-retry-60m"]);
        expect(named(alone, "big").length).toBeGreaterThanOrEqual(5);
        expect(named(alone, "big").slice(1).every(text => text === NO_PEER("big"))).toBe(true);
        alone.evaluate(`Gmail.Users.Messages.modify({ addLabelIds: [labels_()["pact-rejected"]], removeLabelIds: [labels_()["pact-retrying"]] }, "me", "big")`);
        const before = alone.warnings.length;
        alone.runFor(2 * 60);
        expect(alone.labelled("big")).toEqual(["pact-rejected"]);
        expect(alone.warnings.slice(before).filter(text => text.includes("message big."))).toEqual([]);
    });

    it("sets aside a message that runs Apps Script out of time while it is read or posted, once other mail flows (Sol finding 2)", () => {
        // Reading it takes Apps Script past its six-minute limit every time; new mail arrives every five minutes.
        const reading = mailbox({ slow: first }, [], undefined, { killOnRead: id => { if (id !== "slow" || reading.stopped()) return false; reading.clock.now += 360_000; return true; } });
        reading.runFor(3 * 60, peers(reading, 5));
        expect(reading.labelled("slow")).toEqual(["pact-rejected"]);
        expect(named(reading, "slow")).toEqual([FIRST("slow"), COUNTED("slow", 1), COUNTED("slow", 2), COUNTED("slow", 3)]);
        for (const id of peerIds(reading)) expect(reading.labelled(id)).toEqual(["pact-delivered"]);
        // Posting it hangs until the six-minute limit every time, while PACT answers the rest of the mail.
        const posting = mailbox({ slow: first }, [], undefined, { killOnFetch: () => { if (posting.requests.at(-1)?.id !== "slow" || posting.stopped()) return false; posting.clock.now += 360_000; return true; } });
        posting.runFor(3 * 60, peers(posting, 5));
        expect(posting.labelled("slow")).toEqual(["pact-rejected"]);
        expect(named(posting, "slow")).toEqual([FIRST("slow", POSTING), COUNTED("slow", 1, POSTING), COUNTED("slow", 2, POSTING), COUNTED("slow", 3, POSTING)]);
        for (const id of peerIds(posting)) expect(posting.labelled(id)).toEqual(["pact-delivered"]);
    });

    it("spends each delivery as proof for one stop only, so one delivery cannot count several later stops (Sol finding R2-01)", () => {
        // A first stop, then exactly one other message delivered, then stops with no further deliveries: the delivery
        // counts the next stop only, and every stop after it finds no new proof.
        const box = mailbox({ big: first }, [], undefined, { killOnRead: id => id === "big" });
        box.runFor(3 * 60, minute => { if (minute === 1) box.add("p1", Buffer.from("From: peer@customer.example\r\n\r\npeer")); });
        expect(box.labelled("p1")).toEqual(["pact-delivered"]);
        const lines = named(box, "big");
        expect(lines.length).toBeGreaterThanOrEqual(5);
        expect(lines.slice(0, 2)).toEqual([FIRST("big"), COUNTED("big", 1)]);
        expect(lines.slice(2).every(text => text === NO_PEER("big"))).toBe(true);
        expect(box.flight()?.stops).toEqual([expect.objectContaining({ id: "big", n: 1 })]);
        expect(box.labelled("big")).toEqual(["pact-retrying"]);
        expect(box.warnings.join("\n")).not.toContain("kept stopping Apps Script");
    });

    it("counts no stop while no other mail reaches PACT: a slow Gmail or PACT for all mail, an outage, probes, a proxy's 200", () => {
        // Gmail hangs on every read until Apps Script stops the run, ten runs in a row (over an hour), with new mail
        // arriving; then it reads again and everything is delivered. (Much longer and the day's runtime budget slows the
        // recovery to one message an hour.)
        let gmailHangs = true;
        const slowGmail = mailbox(many(3, "m"), [], undefined, { killOnRead: () => { if (!gmailHangs || slowGmail.stopped()) return false; slowGmail.clock.now += 360_000; return true; } });
        slowGmail.runFor(10, peers(slowGmail, 1));
        expect(slowGmail.warnings.join("\n")).not.toContain("counts against it:");
        gmailHangs = false;
        slowGmail.runFor(2 * 60);
        for (const id of [...Object.keys(many(3, "m")), ...peerIds(slowGmail)]) expect(slowGmail.labelled(id)).toEqual(["pact-delivered"]);

        // PACT hangs on every request until Apps Script stops the run, ten runs in a row; then it answers.
        let pactHangs = true;
        const slowPact = mailbox(many(3, "m"), [], undefined, { killOnFetch: () => { if (!pactHangs || slowPact.stopped()) return false; slowPact.clock.now += 360_000; return true; } });
        slowPact.runFor(10, peers(slowPact, 1));
        expect(slowPact.warnings.join("\n")).not.toContain("counts against it:");
        pactHangs = false;
        slowPact.runFor(2 * 60);
        for (const id of [...Object.keys(many(3, "m")), ...peerIds(slowPact)]) expect(slowPact.labelled(id)).toEqual(["pact-delivered"]);

        // PACT gives no answer, and a large message crashes the run whenever it is read meanwhile.
        let down = true;
        const outage = mailbox({ m1: second, big: first }, [], undefined, { respond: () => (down ? 0 : 202), killOnRead: id => id === "big" && down });
        outage.runFor(4 * 60, peers(outage, 30));
        expect(outage.labelled("big")).toEqual(["pact-retrying"]);
        expect(named(outage, "big").length).toBeGreaterThanOrEqual(4);
        expect(outage.warnings.join("\n")).not.toContain("counts against it:");
        down = false;
        outage.runFor(3 * 60);
        for (const id of ["m1", "big"]) expect(outage.labelled(id)).toEqual(["pact-delivered"]);

        // Breaker probes and the hourly tries once the day's runtime is spent: nothing is delivered, so nothing counts.
        const probing = mailbox({ big: first, other: second }, [], undefined, { respond: () => 0, killOnRead: id => id === "big" });
        probing.retrying(["big", "other"], 3);
        probing.properties.PACT_BREAKER = JSON.stringify({ level: 0, until: probing.clock.now - 1 });
        probing.runFor(4 * 60);
        expect(probing.labelled("big")).toEqual(["pact-retrying"]);
        const spent = mailbox({ big: first }, [], undefined, { killOnRead: () => true });
        spent.properties.PACT_RUNTIME = JSON.stringify({ hour: Math.floor(spent.clock.now / 3_600_000) - 1, hours: [4 * 3600], next: 0 });
        spent.runFor(5 * 60);
        expect(spent.labelled("big")).toEqual(["pact-retrying"]);
        expect(named(spent, "big").length).toBeGreaterThanOrEqual(4);

        // Something in front of PACT answers 200 with its own page: the forwarder takes it as delivered, as before, but it
        // is not PACT's answer, so it is no proof that PACT works.
        const proxy = mailbox({ big: first }, [], undefined, { respond: () => ({ status: 200, body: "<html>OK</html>" }), killOnRead: id => id === "big" });
        proxy.runFor(3 * 60, peers(proxy, 5));
        expect(peerIds(proxy).length).toBeGreaterThan(20);
        expect(proxy.labelled("big")).toEqual(["pact-retrying"]);
        expect(proxy.warnings.join("\n")).not.toContain("counts against it:");

        // The property store loses the clear after each try, leaving the mark of a run that finished, while other mail flows.
        const lost = mailbox({ m1: first }, [], undefined, { respond: id => (id === "m1" ? STORE_FAILED : 202) });
        const write = lost.api.setProperty, remove = lost.api.deleteProperty;
        lost.api.setProperty = (name: string, value: string) => { if (name === "PACT_INFLIGHT" && markOf(value)?.id !== "m1") throw new Error("Properties service unavailable"); write(name, value); };
        lost.api.deleteProperty = (name: string) => { if (name === "PACT_INFLIGHT") throw new Error("Properties service unavailable"); remove(name); };
        lost.runFor(3 * 60, peers(lost, 5));
        expect(lost.labelled("m1")).toEqual(["pact-retrying"]);
        expect(named(lost, "m1").length).toBeGreaterThanOrEqual(3);
        expect(named(lost, "m1").every(text => text === FINISHED("m1"))).toBe(true);
        for (const box of [slowGmail, slowPact, outage, probing, spent, proxy, lost]) expect(box.warnings.join("\n")).not.toContain("kept stopping Apps Script");
    });

    it("never sets aside a healthy message for interrupted saves of its mark, committed or not, short of four with mail delivered between (Sol finding 1)", () => {
        // A 6 MiB message PACT cannot store for now (500), so it stays in rotation. Apps Script stops the run at one of its
        // mark's saves, once a run: as the reading mark is saved, as the posting mark is saved, or as the mark is cleared
        // after PACT's answer; each either before the store commits the write or after it commits and before the call returns.
        const MiB6 = 6 * 1024 * 1024;
        const interrupted = (kind: "read" | "send" | "clear", committed: boolean, times: number, flowing: boolean) => {
            let left = times, runStart = 0, storeFails = true;
            const hit = (name: string, value: string | null, previous: string | null) => {
                if (name !== "PACT_INFLIGHT" || left <= 0 || box.stopped()) return false;
                const mark = markOf(value), held = markOf(previous) as { id?: string; run?: number } | null;
                const match = kind === "clear" ? !mark?.id && held?.id === "m1" && held.run === runStart : mark?.id === "m1" && mark.phase === kind;
                if (match) left--;
                return match;
            };
            const box = mailbox({ m1: first }, [], undefined, {
                sizeEstimate: id => (id === "m1" ? MiB6 : undefined), respond: id => (id === "m1" && storeFails ? STORE_FAILED : 202),
                ...(committed ? { killAfterProperty: hit } : { killOnProperty: hit }),
            });
            const flow = peers(box, 1);
            box.runFor(6 * 60, minute => { runStart = box.clock.now; if (flowing) flow(minute); });
            expect(left).toBe(0);
            const outcome = box.labelled("m1");
            storeFails = false;
            box.runFor(61);
            return { box, outcome };
        };
        for (const kind of ["read", "send", "clear"] as const) {
            for (const committed of [false, true]) {
                // Three interruptions with other mail delivered throughout, and six with nothing else in the mailbox.
                for (const [times, flowing] of [[3, true], [6, false]] as const) {
                    const { box, outcome } = interrupted(kind, committed, times, flowing);
                    expect(outcome, `${kind} ${committed ? "committed" : "not committed"} x${times}`).toEqual(["pact-retrying"]);
                    expect(box.labelled("m1")).toEqual(["pact-delivered"]);
                    expect(box.warnings.join("\n")).not.toContain("kept stopping Apps Script");
                }
            }
        }
        // The residual risk the guide states: four committed saves of the reading mark interrupted on the same message,
        // with other mail delivered between each, read as four stops and set it aside.
        const { box, outcome } = interrupted("read", true, 4, true);
        expect(outcome).toEqual(["pact-rejected"]);
        expect(box.warnings).toContain(SET_ASIDE("m1"));
        expect(box.sentIds()).not.toContain("m1");
    });

    it("clears a message's stops on any try that finishes, counts each stop once, and keeps records for only five messages", () => {
        // Stopped twice, then a try that PACT answers 500; stopped twice more, then answered again: never set aside.
        const plan = [true, true, false, true, true, false];
        const counts: number[] = [];
        const box = mailbox({ big: first }, [], undefined, { respond: id => (id === "big" ? STORE_FAILED : 202), killOnRead: id => id === "big" && !box.stopped() && (plan.shift() ?? false) });
        const flow = peers(box, 2);
        box.runFor(3 * 60, minute => { flow(minute); counts.push(box.flight()?.stops?.find(entry => entry.id === "big")?.n ?? -1); });
        expect(plan).toEqual([]);
        expect(named(box, "big")).toEqual([FIRST("big"), COUNTED("big", 1), FIRST("big"), COUNTED("big", 1)]);
        expect(Math.max(...counts)).toBe(1);
        expect(box.labelled("big")).toEqual(["pact-retrying"]);
        expect(box.properties.PACT_INFLIGHT).toBeUndefined();
        // A stop is counted once, even when the run judging it is stopped as it clears the mark, before or after the store
        // commits, so that the next run may find the same mark again.
        for (const committed of [false, true]) {
            let reads = 0, cleared = false;
            const hit = (name: string, value: string | null, previous: string | null) => name === "PACT_INFLIGHT" && !markOf(value)?.id && markOf(previous)?.id === "big" && reads === 2 && !again.stopped() && !cleared && (cleared = true);
            const again = mailbox({ big: first, m2: second }, [], undefined, {
                respond: id => (id === "big" ? STORE_FAILED : 202), killOnRead: id => id === "big" && !again.stopped() && ++reads <= 2,
                ...(committed ? { killAfterProperty: hit } : { killOnProperty: hit }),
            });
            again.runFor(4);
            expect(cleared).toBe(true);
            expect(named(again, "big").filter(text => text.includes("counts against it:")).every(text => text === COUNTED("big", 1))).toBe(true);
            expect(named(again, "big")).toContain(COUNTED("big", 1));
        }
        // Eight messages each stop two runs, then are delivered: records for at most five are kept at once. (The stand-in
        // goes on after a stop, so reads after one are not counted.)
        const crowdReads: Record<string, number> = {};
        let most = 0;
        const crowd = mailbox(many(8, "big"), [], undefined, { killOnRead: id => !crowd.stopped() && (crowdReads[id] = (crowdReads[id] ?? 0) + 1) <= 2 });
        crowd.runFor(3 * 60, () => { most = Math.max(most, crowd.flight()?.stops?.length ?? 0); });
        expect(most).toBe(5);
        for (const id of Object.keys(many(8, "big"))) expect(crowd.labelled(id)).toEqual(["pact-delivered"]);
        expect(crowd.properties.PACT_INFLIGHT).toBeUndefined();
    });

    it("emails an administrator once a day while pact-retrying or pact-rejected holds mail, naming no message, and never affects forwarding (Robert's condition 3)", () => {
        const box = mailbox({ m1: first, m2: second }, [], undefined, { respond: id => (id === "m1" ? STORE_FAILED : 202) });
        // Nothing waiting or set aside: no email.
        box.run("labels_");
        box.run("alertDaily");
        expect(box.mails).toEqual([]);
        expect(box.properties.PACT_ALERT_SENT).toBeUndefined();
        box.run("forwardNewMail");
        box.run("alertDaily");
        expect(box.mails).toHaveLength(1);
        expect(box.mails[0].to).toBe("support@intake.example");
        expect(box.mails[0].subject).toBe("PACT inbound email: 1 waiting, 0 set aside");
        expect(box.mails[0].body).toContain("1 message(s) labelled pact-retrying");
        expect(box.mails[0].body).toContain("label:pact-retrying");
        expect(box.mails[0].body).toContain("Executions log");
        // Counts and where to look only: no message id, sender, subject or body.
        for (const text of ["m1", "customer.example", "café", "Body", "intake.example\r\n"]) expect(box.mails[0].body).not.toContain(text);
        // Once a day, however often the trigger fires.
        box.minutes(60); box.run("alertDaily");
        expect(box.mails).toHaveLength(1);
        box.minutes(23 * 60);
        box.properties.PACT_ALERT_EMAIL = "admin@ops.example";
        box.run("alertDaily");
        expect(box.mails).toHaveLength(2);
        expect(box.mails[1].to).toBe("admin@ops.example");
        // Set-aside mail alone is enough.
        const rejected = mailbox({ m1: first }, [413]);
        rejected.run("forwardNewMail");
        rejected.run("alertDaily");
        expect(rejected.mails.map(mail => mail.subject)).toEqual(["PACT inbound email: 0 waiting, 1 set aside"]);
        // An alert that cannot be sent fails on its own: it writes nothing, forwarding goes on, and it is sent at its next run.
        let mailDown = true;
        const failing = mailbox({ m1: first, m2: second }, [], undefined, { respond: id => (id === "m1" ? STORE_FAILED : 202), failMail: () => mailDown });
        failing.run("forwardNewMail");
        const saved = { ...failing.properties };
        expect(() => failing.run("alertDaily")).toThrow(/too many times/);
        expect(failing.properties).toEqual(saved);
        expect(failing.warnings).toContain("The daily alert could not be sent: Service invoked too many times for one day: email.");
        failing.add("m3", third);
        mailDown = false;
        failing.runFor(60);
        expect(failing.labelled("m3")).toEqual(["pact-delivered"]);
        // Forwarding never sends mail itself.
        expect(failing.mails).toEqual([]);
        failing.run("alertDaily");
        expect(failing.mails).toHaveLength(1);
        // uninstall stops the alert too.
        failing.run("install");
        expect(failing.triggers).toEqual(["forwardNewMail", "alertDaily"]);
        failing.run("uninstall");
        expect(failing.triggers).toEqual([]);
    });

    it("starts from the moment it is installed, never from the mailbox's history, and refuses to install unconfigured", () => {
        const box = mailbox({}, [], { PACT_INTAKE_URL: "https://pact.example/api/inbound-email", PACT_INTAKE_SECRET: secret });
        const before = Math.floor(Date.now() / 1000);
        box.run("install");
        expect(Number(box.properties.PACT_START_AFTER)).toBeGreaterThanOrEqual(before);
        expect(box.triggers).toEqual(["forwardNewMail", "alertDaily"]);
        expect(box.schedules).toEqual([{ name: "forwardNewMail", minutes: 1 }, { name: "alertDaily", days: 1, hour: 7 }]);
        const started = box.properties.PACT_START_AFTER;
        box.run("install");
        expect(box.properties.PACT_START_AFTER).toBe(started); expect(box.triggers).toEqual(["forwardNewMail", "alertDaily"]);
        expect(box.labels).toHaveLength(7);
        box.run("uninstall");
        expect(box.triggers).toEqual([]);
        expect(() => mailbox({}, [], { PACT_INTAKE_URL: "http://pact.example/api/inbound-email", PACT_INTAKE_SECRET: secret }).run("install")).toThrow(/https/);
        expect(() => mailbox({}, [], { PACT_INTAKE_URL: "https://pact.example/api/inbound-email", PACT_INTAKE_SECRET: "short" }).run("install")).toThrow(/32 characters/);
    });
});
