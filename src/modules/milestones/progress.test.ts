import { describe, expect, it } from "vitest";
import { Temporal } from "@js-temporal/polyfill";
import { dateIn, progressOf, taskState, trendOf, waitingStatuses, type ProgressTask, type TaskState } from "./progress";

const now = Date.parse("2026-12-14T17:00:00Z"), today = "2026-12-14";
const ago = (days: number) => new Date(now - days * 86_400_000).toISOString();
const task = (state: TaskState, extra: Partial<ProgressTask> = {}): ProgressTask => ({ state, dueDate: null, completedAt: null, today, ...extra });
const many = (n: number, make: (i: number) => ProgressTask) => Array.from({ length: n }, (_, i) => make(i));
const planned = (targetDate: string | null = null) => ({ status: "planned", targetDate, checks: [{ checked: true }, { checked: false }] });
const read = (tasks: ProgressTask[], target: string | null = null) => progressOf(planned(target), tasks, today, now);

describe("milestone progress", () => {
    it("tells work nobody started from work under way, and blocked from both", () => {
        expect(taskState("active", "todo")).toBe("not_started");
        expect(taskState("active", "in-progress")).toBe("working");
        expect(taskState("backlog", "backlog")).toBe("not_started");
        expect(taskState("blocked", "waiting-on-decision")).toBe("blocked");
        expect(taskState(null, "gone")).toBe("not_started");
    });
    it("never counts canceled work as progress, and says 100 only when everything is done", () => {
        const p = read([...many(199, () => task("done")), task("review"), ...many(50, () => task("canceled"))]);
        expect(p).toMatchObject({ percent: 99, total: 200, remaining: 1, states: { canceled: 50, done: 199 }, checks: { done: 1, total: 2 } });
        expect(read([task("done"), task("canceled")])).toMatchObject({ percent: 100, schedule: "complete" });
        expect(read([task("canceled")])).toMatchObject({ percent: 0, total: 0, schedule: "no_work" });
        expect(read([])).toMatchObject({ percent: 0, schedule: "no_work", forecast: null });
    });
    it("reads due dates from open work only, on each board's own day", () => {
        const p = read([task("working", { dueDate: "2026-12-13" }), task("working", { dueDate: "2026-12-14" }), task("blocked", { dueDate: "2026-12-14", today: "2026-12-15" }),
            task("not_started", { dueDate: "2027-02-01" }), task("not_started"), task("done", { dueDate: "2026-01-01" })], "2027-01-15");
        expect(p.due).toEqual({ overdue: 2, undated: 1, next: "2026-12-13", last: "2027-02-01", afterTarget: 1 });
        expect(p).toMatchObject({ daysToTarget: 32, schedule: "at_risk", scheduleReasons: ["due_after_target", "not_enough_history"] });
    });
    it("forecasts only from a real pace, and compares it with the target", () => {
        // Eight closed in 28 days is two a week; ten left is five weeks.
        const closing = [...many(8, i => task("done", { completedAt: ago(i * 3 + 1) })), ...many(10, () => task("not_started"))];
        expect(read(closing, "2027-03-01")).toMatchObject({ forecast: { finish: "2027-01-18", perWeek: 2 }, schedule: "on_track", scheduleReasons: [] });
        expect(read(closing, "2027-01-10")).toMatchObject({ schedule: "at_risk", scheduleReasons: ["pace_misses_target"] });
        expect(read(closing, "2026-12-01")).toMatchObject({ schedule: "late", daysToTarget: -13, scheduleReasons: ["target_passed", "pace_misses_target"] });
        // A burst in one week is not three weeks of history, and four closed tasks are not a pace.
        expect(read([...many(30, () => task("done", { completedAt: ago(2) })), task("working")], "2027-03-01")).toMatchObject({ forecast: null, schedule: "unknown", scheduleReasons: ["not_enough_history"] });
        expect(read([...many(4, i => task("done", { completedAt: ago(i * 8) })), task("working")], "2027-03-01").forecast).toBeNull();
        expect(read(closing)).toMatchObject({ schedule: "no_target", daysToTarget: null });
    });
    it("says the same of a recent burst whether or not the next task has been picked up", () => {
        const m = { status: "active", targetDate: "2027-05-01", checks: [], createdAt: ago(60), activatedAt: ago(30) };
        for (const finished of [5, 1]) for (const next of ["not_started", "working", "review"] as const) {
            const tasks = [...many(finished, () => task("done", { completedAt: ago(2) })), ...many(10, () => task("not_started")), task(next)];
            expect(progressOf(m, tasks, today, now), `${finished} finished, next ${next}`).toMatchObject({ forecast: null, schedule: "unknown", scheduleReasons: ["not_enough_history"] });
        }
        expect(progressOf(m, [task("done"), task("not_started")], today, now)).toMatchObject({ schedule: "unknown", scheduleReasons: ["not_enough_history"] });
    });
    it("makes no forecast for a closed milestone", () => {
        expect(progressOf({ status: "dropped", targetDate: "2026-01-01", checks: [] }, [task("done")], today, now)).toMatchObject({ schedule: "closed", forecast: null, daysToTarget: null });
    });
    it("draws finished work week by week, ending today", () => {
        const points = trendOf([task("done", { completedAt: ago(1) }), task("done", { completedAt: ago(10) }), task("done"), task("working")], today, 2, now);
        // The task with no recorded finish is only in today's count.
        expect(points).toEqual([{ date: "2026-11-30", done: 0 }, { date: "2026-12-07", done: 1 }, { date: "2026-12-14", done: 3 }]);
    });
    it("calls out work that has stalled, and tells it from a milestone too young to judge", () => {
        const stalled = [...many(8, i => task("done", { completedAt: ago(60 + i) })), ...many(4, () => task("not_started"))];
        expect(read(stalled, "2027-03-01")).toMatchObject({ forecast: null, schedule: "at_risk", scheduleReasons: ["pace_misses_target", "no_steady_pace"] });
        // One finished this month, one left and a year to go: not steady, but nothing says it will miss.
        expect(read([...many(3, () => task("done", { completedAt: ago(60) })), task("done", { completedAt: ago(3) }), task("working")], "2027-12-01")).toMatchObject({ schedule: "unknown", scheduleReasons: ["no_steady_pace"] });
        expect(read([task("not_started")], "2027-03-01")).toMatchObject({ schedule: "unknown", scheduleReasons: ["not_enough_history"] });
    });
    it("warns about a milestone under way, or due soon, with nothing finished, and leaves a distant plan alone", () => {
        const untouched = many(40, () => task("not_started")), old = ago(60);
        const judge = (extra: object) => progressOf({ status: "planned", targetDate: null, checks: [], createdAt: old, ...extra }, untouched, today, now);
        expect(judge({ targetDate: "2026-12-17" })).toMatchObject({ schedule: "at_risk", scheduleReasons: ["pace_misses_target", "no_steady_pace"] });
        expect(judge({ targetDate: "2027-05-01" })).toMatchObject({ schedule: "unknown", scheduleReasons: ["not_enough_history"] });
        expect(judge({ targetDate: "2027-05-01", status: "active", activatedAt: ago(30) })).toMatchObject({ schedule: "at_risk", scheduleReasons: ["pace_misses_target", "no_steady_pace"] });
        // Work in hand with a distant target is not the same as work nobody has touched.
        const begun = { status: "active", targetDate: "2027-05-01", checks: [], createdAt: old, activatedAt: ago(30) };
        expect(progressOf(begun, [...untouched, task("working")], today, now)).toMatchObject({ schedule: "unknown" });
        // Finished work older than the milestone does not age it.
        expect(progressOf({ ...begun, createdAt: ago(0), activatedAt: null }, [task("done", { completedAt: ago(365) }), task("not_started")], today, now)).toMatchObject({ schedule: "unknown", scheduleReasons: ["not_enough_history"] });
        expect(judge({ targetDate: "2026-12-17", createdAt: ago(1) })).toMatchObject({ schedule: "unknown" });
    });
    it("reads every zone a board can hold, and falls back rather than failing", () => {
        const at = Temporal.Instant.from("2026-12-14T01:00:00Z");
        expect(dateIn("+05:30", at)).toBe("2026-12-14"); expect(dateIn("America/New_York", at)).toBe("2026-12-13");
        expect(dateIn("2026-01-01T00:00[Asia/Kolkata]", at)).toBe("2026-12-14"); expect(dateIn("Nowhere/Real", at)).toBe("2026-12-14");
    });
    it("is not on track while half of the open work is blocked or overdue", () => {
        const pace = [...many(10, i => task("done", { completedAt: ago(2 * i + 1) })), task("done", { completedAt: ago(40) })];
        expect(read([...pace, task("blocked"), task("working", { dueDate: "2026-11-01" }), task("working"), task("working")], "2027-06-01")).toMatchObject({ schedule: "at_risk", scheduleReasons: ["open_work_stuck"] });
        expect(read([...pace, task("blocked"), task("working"), task("working"), task("working")], "2027-06-01")).toMatchObject({ schedule: "on_track" });
    });
    it("does not push an exact finish a day late", () => {
        const exact = [...many(17, i => task("done", { completedAt: ago(1 + i) })), task("done", { completedAt: ago(40) }), ...many(17, () => task("not_started"))];
        expect(read(exact, "2027-01-11")).toMatchObject({ forecast: { finish: "2027-01-11" }, schedule: "on_track", scheduleReasons: [] });
    });
    it("judges a target even when the end is too far off to date, and says why there is no date without a target", () => {
        const slow = [...many(5, i => task("done", { completedAt: ago(1 + 5 * i) })), task("done", { completedAt: ago(40) }), ...many(200, () => task("not_started"))];
        expect(read(slow, "2027-12-01")).toMatchObject({ forecast: null, schedule: "at_risk", scheduleReasons: ["pace_misses_target", "beyond_forecast"] });
        expect(read(slow, "2035-12-01")).toMatchObject({ forecast: null, schedule: "on_track", scheduleReasons: ["beyond_forecast"] });
        expect(read([task("done", { completedAt: ago(60) }), task("working")], null)).toMatchObject({ schedule: "no_target", scheduleReasons: ["no_steady_pace"] });
    });
    it("counts a board's only active status as under way, and a waiting one before it as not started", () => {
        const board = (...statuses: [string, string, string?, boolean?][]) => ({ types: [], priorities: [], statuses: statuses.map(([id, category, label, retired]) => ({ id, category, label, retired })) });
        expect(waitingStatuses(board(["backlog", "backlog"], ["in-progress", "active"], ["done", "done"]))).toEqual([]);
        expect(waitingStatuses(board(["queued", "active"], ["in-progress", "active"], ["todo", "active", "To do", true]))).toEqual(["queued", "todo"]);
        expect(waitingStatuses(board(["todo", "active"], ["in-progress", "active"]))).toEqual(["todo"]);
        // The only active status: renamed to mean work in hand, or still the list of what is to be done.
        expect(waitingStatuses(board(["todo", "active", "Doing"], ["done", "done"]))).toEqual([]);
        expect(waitingStatuses(board(["todo", "active", "To do"], ["done", "done"]))).toEqual(["todo"]);
    });
    it("never says complete or on track from part of the boards, and counts finishes without a date apart", () => {
        const p = progressOf({ status: "active", targetDate: "2027-03-01", checks: [] }, [task("done")], today, now, true);
        expect(p).toMatchObject({ percent: 100, partial: true, schedule: "unknown", scheduleReasons: ["partial_view"], doneUndated: 1 });
        expect(progressOf({ status: "active", targetDate: null, checks: [] }, [], today, now, true)).toMatchObject({ total: 0, schedule: "unknown", scheduleReasons: ["partial_view"] });
        expect(taskState("active", "queued", ["queued"])).toBe("not_started"); expect(taskState("active", "in-progress", ["queued"])).toBe("working");
    });
});
