/**
 * How far along a milestone is, worked out from its tasks and checks as they are now. Pure, so the page, the list and
 * agents all read the same numbers, and the rules can be tested without a database.
 *
 * What it counts: every task in the milestone, subtasks included, on boards the caller reads. Canceled work is no longer
 * part of the goal, so it is reported apart and never counts as progress. The percentage is rounded down, so it says
 * 100 only when every task is done.
 */

import { Temporal } from "@js-temporal/polyfill";
import { startingOptions, type StartingDefinition } from "../tasks/starting-options";

/** Where a task stands. The status new tasks start in is usually in the same category as work under way, so the board's
 *  waiting statuses are told apart by ID: work nobody has started must not look started. Blocked work is its own
 *  state, never shown as under way. */
export type TaskState = "done" | "review" | "working" | "blocked" | "not_started" | "canceled";
export const TASK_STATES: TaskState[] = ["done", "review", "working", "blocked", "not_started", "canceled"];
export function taskState(category: string | null, statusId: string, waiting: string[] = ["todo"]): TaskState {
    if (category === "done" || category === "canceled" || category === "review" || category === "blocked") return category;
    return category === "active" && !waiting.includes(statusId) ? "working" : "not_started";
}

/** The active statuses on a board that mean "not started": the one new tasks start in, and a retired "To do" that tasks
 *  may still be in. A board's only active status is where its work in hand sits, so it waits only if its name says so. */
export function waitingStatuses(definition: { statuses: (StartingDefinition["statuses"][number] & { label?: string })[] } & Omit<StartingDefinition, "statuses">): string[] {
    const start = startingOptions(definition).statusId, live = definition.statuses.filter(s => !s.retired && s.category === "active");
    const retired = definition.statuses.filter(s => s.retired && s.id === "todo").map(s => s.id);
    const only = live.length === 1 && live[0].id === start && !/\bto[\s-]?do\b|not started/i.test(live[0].label ?? "");
    return only ? retired : [start, ...retired];
}

/** today is the date on the task's own board, so a task is overdue when it is past due where its team works. */
export type ProgressTask = { state: TaskState; dueDate: string | null; completedAt: string | null; today: string };
export type ProgressMilestone = { status: string; targetDate: string | null; checks: { checked: boolean }[]; createdAt?: string | null; activatedAt?: string | null };

/** On track or not, from the target date, the pace and how much open work is stuck. Each at_risk or late answer says why in reasons. */
export type Schedule = "closed" | "complete" | "no_target" | "no_work" | "on_track" | "at_risk" | "late" | "unknown";
export type ScheduleReason = "target_passed" | "pace_misses_target" | "due_after_target" | "open_work_stuck" | "not_enough_history" | "no_steady_pace" | "beyond_forecast" | "partial_view";
export type Progress = {
    percent: number; total: number; remaining: number; states: Record<TaskState, number>;
    checks: { done: number; total: number };
    due: { overdue: number; undated: number; next: string | null; last: string | null; afterTarget: number };
    /** Days until the target date; negative once it has passed. */
    daysToTarget: number | null;
    pace: { last7Days: number; last28Days: number };
    /** Done tasks with no recorded finish, such as imported ones. Pace and the trend cannot place them in time. */
    doneUndated: number;
    /** When the remaining work would finish if it kept closing at the last 28 days' rate and nothing were added. */
    forecast: { finish: string; perWeek: number } | null;
    schedule: Schedule; scheduleReasons: ScheduleReason[];
    /** Set when the caller reads only some boards: these numbers leave out work it cannot see. */
    partial?: true;
};

const DAY = 86_400_000;
const dayNumber = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / DAY);
const dateOf = (day: number) => new Date(day * DAY).toISOString().slice(0, 10);
/** Today's date in a board's time zone. A zone nobody can read falls back to UTC, so one board cannot stop the page. */
export function dateIn(timezone: string, now = Temporal.Now.instant()): string {
    try { return now.toZonedDateTimeISO(timezone).toPlainDate().toString(); } catch { return now.toZonedDateTimeISO("UTC").toPlainDate().toString(); }
}
/** A forecast needs a real pace: at least this many tasks closed in the last 28 days, over at least three weeks. */
const MIN_CLOSED = 5, MIN_HISTORY_DAYS = 21, WINDOW_DAYS = 28, FURTHEST_DAYS = 3 * 365;

export function progressOf(milestone: ProgressMilestone, tasks: ProgressTask[], today: string, now = Date.now(), partial = false): Progress {
    const states = Object.fromEntries(TASK_STATES.map(state => [state, 0])) as Record<TaskState, number>;
    for (const task of tasks) states[task.state]++;
    const total = tasks.length - states.canceled, remaining = total - states.done;
    const open = tasks.filter(t => t.state !== "done" && t.state !== "canceled");
    const dates = open.flatMap(t => t.dueDate ? [t.dueDate] : []).sort();
    const target = milestone.targetDate, closed = milestone.status === "reached" || milestone.status === "dropped";
    const due = {
        overdue: open.filter(t => t.dueDate && t.dueDate < t.today).length, undated: open.length - dates.length,
        next: dates[0] ?? null, last: dates.at(-1) ?? null, afterTarget: target ? dates.filter(d => d > target).length : 0,
    };
    const closedAt = tasks.flatMap(t => t.state === "done" && t.completedAt && Number.isFinite(Date.parse(t.completedAt)) ? [Date.parse(t.completedAt)] : []);
    const since = (days: number) => closedAt.filter(at => at > now - days * DAY && at <= now).length;
    const pace = { last7Days: since(7), last28Days: since(WINDOW_DAYS) };
    // Enough history but too little finished lately is a stall, which is worth a warning; a young milestone is not.
    // Its history starts at the first finish, counted from when it was created at the earliest, so old work gathered into
    // a new milestone does not age it. Until something is finished or under way it starts when it was made active, or when it was created once the target is as near as the pace is measured over.
    const near = !!target && dayNumber(target) - dayNumber(today) <= WINDOW_DAYS;
    const created = milestone.createdAt ? Date.parse(milestone.createdAt) : -Infinity, untouched = !states.done && !states.working && !states.review;
    const began = [near || untouched ? milestone.activatedAt : null, near ? milestone.createdAt : null].flatMap(at => at ? [Date.parse(at)] : []);
    const aged = Math.min(Infinity, ...closedAt.map(at => Math.max(at, created)), ...began) <= now - MIN_HISTORY_DAYS * DAY, enough = aged && pace.last28Days >= MIN_CLOSED;
    const days = Math.ceil(remaining * WINDOW_DAYS / pace.last28Days), stalled = aged && !enough;
    const forecast = !closed && remaining > 0 && enough && days <= FURTHEST_DAYS ? { finish: dateOf(dayNumber(today) + days), perWeek: Math.round(10 * pace.last28Days / (WINDOW_DAYS / 7)) / 10 } : null;
    const reasons: ScheduleReason[] = [];
    let schedule: Schedule;
    // Past three years a date is not worth naming, but a pace that slow still says whether a target holds.
    const misses = !!target && aged && dayNumber(today) + days > dayNumber(target);
    const noDate = forecast || !remaining || closed ? null : stalled ? "no_steady_pace" : enough ? "beyond_forecast" : "not_enough_history";
    if (closed) schedule = "closed";
    else if (!total) schedule = "no_work";
    else if (!remaining) schedule = "complete";
    else if (!target) { schedule = "no_target"; if (noDate) reasons.push(noDate); }
    else {
        if (due.afterTarget) reasons.push("due_after_target");
        if (misses) reasons.push("pace_misses_target");
        // One overdue task is a detail; half of what is left being blocked or overdue is not on track.
        if (2 * open.filter(t => t.state === "blocked" || t.dueDate && t.dueDate < t.today).length >= remaining) reasons.push("open_work_stuck");
        if (target < today) { schedule = "late"; reasons.unshift("target_passed"); }
        else if (reasons.length) schedule = "at_risk";
        else schedule = enough ? "on_track" : "unknown";
        if (noDate) reasons.push(noDate);
    }
    // Good news, or no work at all, needs every board: there may be open work the caller cannot see.
    if (partial && (schedule === "complete" || schedule === "on_track" || schedule === "no_work")) { schedule = "unknown"; reasons.push("partial_view"); }
    return {
        percent: total ? Math.floor(100 * states.done / total) : 0, total, remaining, states, doneUndated: states.done - closedAt.length,
        checks: { done: milestone.checks.filter(c => c.checked).length, total: milestone.checks.length },
        due, daysToTarget: target && !closed ? dayNumber(target) - dayNumber(today) : null, pace, forecast, schedule, scheduleReasons: reasons, ...(partial ? { partial: true as const } : {}),
    };
}

/** Finished work week by week, for the burn-up: how many of today's tasks were done at the end of each of the last
 *  weeks, ending now. Tasks done before the first week are in every point. A task with no recorded finish is only in
 *  the last one: when it finished is not known, so no earlier point claims it. */
export type TrendPoint = { date: string; done: number };
export function trendOf(tasks: ProgressTask[], today: string, weeks = 12, now = Date.now()): TrendPoint[] {
    const done = tasks.filter(t => t.state === "done").map(t => t.completedAt ? Date.parse(t.completedAt) : NaN);
    return Array.from({ length: weeks + 1 }, (_, i) => {
        const back = (weeks - i) * 7;
        return { date: dateOf(dayNumber(today) - back), done: done.filter(at => Number.isFinite(at) ? at <= now - back * DAY : !back).length };
    });
}
