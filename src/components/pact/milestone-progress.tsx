"use client";
import Link from "next/link";
import { useState, type PointerEvent } from "react";
import { AlertTriangle, CalendarClock, CircleCheck, CircleHelp, Lock } from "lucide-react";
import { TASK_STATES, type Progress, type TaskState, type TrendPoint } from "@/modules/milestones/progress";
import { formatDate } from "@/lib/labels";
import { personName, type People } from "./people";

/** The task fields progress is drawn from, as milestones.get returns them. */
export type ProgressRow = { id: string; task_key: string; board_id: string; board_name: string; title: string; assignee_id: string | null; state: TaskState; due_date: string | null; overdue: boolean };
/** What the task list can be narrowed to: one state, or work past its due date. */
export const taskFilters = [...TASK_STATES, "overdue"] as const;
export type TaskFilter = typeof taskFilters[number];

export const stateLabel: Record<TaskFilter, string> = { done: "Done", review: "In review", working: "In progress", blocked: "Blocked", not_started: "Not started", canceled: "Canceled", overdue: "Overdue" };
/** Canceled work is not part of the goal, so it has no place in the bar. */
const barStates = TASK_STATES.filter(s => s !== "canceled");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const formatDay = (date: string) => formatDate(`${date}T00:00:00`);
type Counted = { total: number; states: Progress["states"] };
const spoken = (p: Counted) => p.total ? barStates.filter(s => p.states[s]).map(s => `${p.states[s]} ${stateLabel[s].toLowerCase()}`).join(", ") : "no tasks";

/** One bar split by state. Finished work reads from the left; a state with any work is always wide enough to see, and
 *  blocked work is striped so it is told apart without color. */
export function ProgressBar({ progress: p, size = "row", label }: { progress: Counted; size?: "mini" | "row" | "tall"; label?: string }) {
    return <span className={`ms-bar is-${size}`} role="img" aria-label={`${label ? `${label}: ` : ""}${spoken(p)}`}>
        {barStates.filter(s => p.states[s]).map(s => <span key={s} className={`ms-seg is-${s}`} style={{ flexGrow: p.states[s] }} title={`${stateLabel[s]}: ${p.states[s]} of ${p.total}`} />)}
    </span>;
}
/** The counts under the bar. Where a filter is offered each is a button that narrows the task list. */
export function ProgressLegend({ progress: p, filter, onFilter }: { progress: Progress; filter?: TaskFilter | null; onFilter?: (next: TaskFilter | null) => void }) {
    const shown = TASK_STATES.filter(s => p.states[s] && (s !== "canceled" || onFilter));
    const body = (s: TaskState) => <><span className={`ms-swatch is-${s}`} aria-hidden="true" /><strong>{p.states[s]}</strong> {stateLabel[s].toLowerCase()}</>;
    return <ul className="ms-legend">{shown.map(s => <li key={s}>{onFilter
        ? <button type="button" aria-pressed={filter === s} title={filter === s ? "Show every task" : "Show only these tasks"} onClick={() => onFilter(filter === s ? null : s)}>{body(s)}</button> : body(s)}</li>)}</ul>;
}

/** Days to the target in words. */
export function targetWords(days: number | null) {
    if (days === null) return "";
    return days === 0 ? "due today" : days > 0 ? `${plural(days, "day")} left` : `${plural(-days, "day")} past target`;
}
const scheduleWords: Partial<Record<Progress["schedule"], string>> = { on_track: "On track", at_risk: "At risk", late: "Late", complete: "All work done", unknown: "Too early to tell" };
export function ScheduleBadge({ progress: p }: { progress: Progress }) {
    const words = p.schedule === "unknown" && p.partial ? "Some boards not shown" : p.schedule === "unknown" && p.scheduleReasons.includes("no_steady_pace") ? "Too few finished to tell" : scheduleWords[p.schedule];
    if (!words) return null;
    return <span className={`ms-schedule is-${p.schedule}`}>{p.schedule === "late" || p.schedule === "at_risk" ? <AlertTriangle size={12} aria-hidden="true" /> : p.schedule === "unknown" ? <CircleHelp size={12} aria-hidden="true" /> : <CircleCheck size={12} aria-hidden="true" />}{words}</span>;
}
/** Why it is on track or not, in plain sentences. */
function scheduleWhy(p: Progress, target: string | null): string {
    if (p.schedule === "closed") return "";
    if (p.schedule === "complete") {
        const left = p.checks.total - p.checks.done;
        return p.checks.total && !left ? "Every task is done and every check is ticked. It can be marked reached." : `Every task is done.${left ? ` ${plural(left, "check")} still to tick.` : ""}`;
    }
    const said = [
        p.scheduleReasons.includes("target_passed") && target ? `The target was ${formatDay(target)} and ${plural(p.remaining, "task")} ${p.remaining === 1 ? "is" : "are"} still open.` : "",
        p.scheduleReasons.includes("due_after_target") ? `${plural(p.due.afterTarget, "open task")} ${p.due.afterTarget === 1 ? "is" : "are"} due after the target date.` : "",
        p.scheduleReasons.includes("open_work_stuck") ? p.remaining === 1 ? "The one open task is blocked or overdue." : `At least half of the ${p.remaining} open tasks are blocked or overdue.` : "",
        p.forecast ? `At the last four weeks' pace the rest finishes around ${formatDay(p.forecast.finish)}${p.scheduleReasons.includes("pace_misses_target") && target ? `, after the ${formatDay(target)} target` : ""}.` : "",
        p.scheduleReasons.includes("beyond_forecast") ? `At the last four weeks' pace the rest is more than three years away${p.scheduleReasons.includes("pace_misses_target") ? ", well past the target" : ""}.` : "",
        p.scheduleReasons.includes("no_steady_pace") ? `${p.pace.last28Days ? `Only ${plural(p.pace.last28Days, "task")}` : "Nothing"} finished in the last four weeks, ${p.scheduleReasons.includes("pace_misses_target") ? "and at that rate the rest would not finish by the target" : "too little to estimate an end date"}.` : "",
        target && p.scheduleReasons.includes("not_enough_history") ? p.states.done ? "It is too new to estimate when the rest finishes: that takes three weeks of finished work." : "Nothing is finished yet, so there is no pace to estimate from." : "",
        !target ? "Set a target date to see whether it is on track." : "",
        p.partial ? "Work on boards you cannot read is not counted." : "",
    ];
    return said.filter(Boolean).join(" ");
}

export function LockedPill({ milestone: m }: { milestone: { locked_at: string | null; locked_reason?: string | null } }) {
    return m.locked_at ? <span className="ms-locked" title={`No new work can join it${m.locked_reason ? `: ${m.locked_reason}` : ""}`}><Lock size={11} aria-hidden="true" />Locked</span> : null;
}

export function milestoneTargetRange(open: { progress: Progress }[]) {
    // Include today in the range even when all open targets are on the same side of it.
    return open.reduce(({ first, last }, { progress }) => {
        const day = progress.daysToTarget ?? 0;
        return { first: Math.min(first, day), last: Math.max(last, day) };
    }, { first: 0, last: 0 });
}

type TargetRange = { first: number; last: number };

/** A point in time, not a duration. All positions are offsets from the server's today. */
function TargetAxis({ range, day }: { range: TargetRange; day: number }) {
    const span = range.last - range.first;
    const position = (d: number) => span ? (d - range.first) / span : 0.5;
    const today = position(0);
    return <div className="ms-axis" aria-hidden="true">
        <span className="ms-today" style={{ left: today * 100 + "%" }}>
            <span style={{ transform: `translateX(-${today * 100}%)` }}>Today</span>
        </span>
        <span className="ms-target-point" style={{ left: position(day) * 100 + "%" }} />
    </div>;
}

export function RowProgress({ progress: p, target, range }: { progress: Progress; target: string | null; range?: TargetRange }) {
    return <>
        <div className="ms-progress">
            {p.total ? <>
                <p className="ms-progress-head"><strong className="ms-percent">{p.percent}%</strong><span>{p.states.done} of {plural(p.total, "task")} done</span><ScheduleBadge progress={p} /></p>
                <ProgressBar progress={p} />
                <ProgressLegend progress={p} />
            </> : <p className="muted">{p.partial ? "No tasks on boards you can read" : p.states.canceled ? "Only canceled tasks" : "No tasks yet"}</p>}
        </div>
        <div className="ms-dates">
            {target ? <strong>Target <time dateTime={target}>{formatDay(target)}</time></strong> : <span>No target date</span>}
            <div className="ms-countdown">
                {p.daysToTarget !== null && <span>{targetWords(p.daysToTarget)}</span>}
                {p.due.overdue > 0 && p.schedule !== "closed" && <span className="ms-overdue">{p.due.overdue} overdue</span>}
            </div>
            {range && p.daysToTarget !== null && <TargetAxis range={range} day={p.daysToTarget} />}
        </div>
    </>;
}

/** Finished work over the last weeks against the number of tasks in the milestone now. */
function BurnUp({ trend, total, undated }: { trend: TrendPoint[]; total: number; undated: number }) {
    const [at, setAt] = useState<number | null>(null);
    const last = trend.length - 1, x = (i: number) => 100 * i / last, y = (n: number) => 100 - 100 * n / total;
    const line = trend.map((p, i) => `${i ? "L" : "M"}${x(i)} ${y(p.done)}`).join(" ");
    const hover = (e: PointerEvent<HTMLDivElement>) => { const box = e.currentTarget.getBoundingClientRect(); setAt(Math.max(0, Math.min(last, Math.round(last * (e.clientX - box.left) / box.width)))); };
    const shown = at ?? last, point = trend[shown], spot = { left: `${x(shown)}%`, top: `${y(point.done)}%` };
    return <figure className="ms-burnup">
        <figcaption><strong>Finished tasks, last {last} weeks</strong><span className="ms-burnup-scope"><span aria-hidden="true" />{plural(total, "task")} in it now</span></figcaption>
        <div className="ms-burnup-plot" role="img" aria-label={`Finished tasks went from ${trend[0].done} on ${formatDay(trend[0].date)} to ${trend[last].done} on ${formatDay(trend[last].date)}, of ${total} in the milestone now.`} onPointerMove={hover} onPointerDown={hover} onPointerLeave={() => setAt(null)}>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <path className="ms-burnup-area" d={`${line} L100 100 L0 100 Z`} />
                <line className="ms-burnup-total" x1="0" x2="100" y1="0" y2="0" />
                <path className="ms-burnup-line" d={line} />
                {at !== null && <line className="ms-burnup-cross" x1={x(at)} x2={x(at)} y1="0" y2="100" />}
            </svg>
            <span className="ms-burnup-dot" style={spot} aria-hidden="true" />
            <span className={`ms-burnup-tip${x(shown) > 55 ? " is-left" : ""}${y(point.done) < 45 ? " is-below" : ""}`} style={spot} aria-hidden="true"><strong>{point.done} done</strong>{at !== null && ` ${formatDay(point.date)}`}</span>
        </div>
        <p className="ms-burnup-axis" aria-hidden="true"><span>{formatDay(trend[0].date)}</span><span>Today</span></p>
        {undated > 0 && <p className="ms-burnup-note">{undated} of them {undated === 1 ? "has" : "have"} no recorded finish date, so {undated === 1 ? "it counts" : "they count"} only today.</p>}
        <details className="ms-table-view"><summary>Show as a table</summary><table><thead><tr><th scope="col">By</th><th scope="col">Done</th></tr></thead><tbody>{trend.map(p => <tr key={p.date}><td>{formatDay(p.date)}</td><td>{p.done}</td></tr>)}</tbody></table></details>
    </figure>;
}

const emptyStates = () => Object.fromEntries(TASK_STATES.map(s => [s, 0])) as Progress["states"];
/** The same counts for each board or person, most open work first. */
function split(tasks: ProgressRow[], keyOf: (t: ProgressRow) => string, nameOf: (t: ProgressRow) => string) {
    const groups = new Map<string, Counted & { id: string; name: string }>();
    for (const t of tasks) {
        if (t.state === "canceled") continue;
        const id = keyOf(t), group = groups.get(id) ?? { id, name: nameOf(t), total: 0, states: emptyStates() };
        group.total++; group.states[t.state]++; groups.set(id, group);
    }
    return [...groups.values()].sort((a, b) => b.total - b.states.done - (a.total - a.states.done) || a.name.localeCompare(b.name));
}
/** The first few of a list, with the rest one press away. */
function useFolded<T>(items: T[], first = 6) {
    const [all, setAll] = useState(false);
    const more = items.length > first ? <button type="button" className="ms-more" aria-expanded={all} onClick={() => setAll(a => !a)}>{all ? "Show fewer" : `Show ${items.length - first} more`}</button> : null;
    return [all ? items : items.slice(0, first), more] as const;
}
function Breakdown({ title, groups }: { title: string; groups: ReturnType<typeof split> }) {
    const [shown, more] = useFolded(groups);
    return <section aria-label={title} className="ms-breakdown"><h3>{title}</h3>
        <ul>{shown.map(g => <li key={g.id}><span className="ms-breakdown-name">{g.name}</span><ProgressBar progress={g} size="mini" label={g.name} /><span className="ms-breakdown-count">{g.states.done} of {g.total}</span></li>)}</ul>{more}
    </section>;
}
function DueDates({ tasks }: { tasks: ProgressRow[] }) {
    const open = tasks.filter(t => t.state !== "done" && t.state !== "canceled"), due = open.filter(t => t.due_date).sort((a, b) => a.due_date!.localeCompare(b.due_date!));
    const [shown, more] = useFolded(due), undated = open.length - due.length;
    if (!open.length) return null;
    return <section aria-label="Due next" className="ms-breakdown"><h3>Due next</h3>
        {due.length > 0 && <ol className="ms-due">{shown.map(t => <li key={t.id}><span className={t.overdue ? "ms-overdue" : undefined}><time dateTime={t.due_date!}>{formatDay(t.due_date!)}</time>{t.overdue && " overdue"}</span><Link href={`/tasks?boardId=${t.board_id}&taskId=${t.id}`}><span className="ms-key">{t.task_key}</span> {t.title}</Link></li>)}</ol>}{more}
        {undated > 0 && <p className="muted">{due.length ? `${undated} more open ${undated === 1 ? "task has" : "tasks have"} no due date.` : open.length === 1 ? "The one open task has no due date." : `None of the ${open.length} open tasks has a due date.`}</p>}
    </section>;
}

/** The top of a milestone's page: how much is done, whether the dates hold, and where the open work sits. */
export function ProgressPanel({ progress: p, tasks, target, people, filter, onFilter }: { progress: Progress & { trend: TrendPoint[] }; tasks: ProgressRow[]; target: string | null; people: People; filter: TaskFilter | null; onFilter: (next: TaskFilter | null) => void }) {
    if (!p.total) return <section aria-label="Progress" className="ms-panel"><h2>Progress</h2><p className="muted">{p.partial ? "None of its tasks are on boards you can read." : p.states.canceled ? "Every task in it was canceled." : "Progress shows here once it has tasks."}</p></section>;
    const boards = split(tasks, t => t.board_id, t => t.board_name), holders = split(tasks, t => t.assignee_id ?? "", t => t.assignee_id ? personName(people, t.assignee_id) : "Nobody yet");
    const closed = p.schedule === "closed", why = scheduleWhy(p, target), stalled = p.scheduleReasons.includes("no_steady_pace"), far = p.scheduleReasons.includes("beyond_forecast");
    return <section aria-label="Progress" className="ms-panel">
        <div className="ms-panel-head"><p><strong className="ms-hero">{p.percent}%</strong><span>{p.states.done} of {plural(p.total, "task")} done</span></p><ScheduleBadge progress={p} />{why && <p className="ms-why">{why}</p>}</div>
        <ProgressBar progress={p} size="tall" />
        <ProgressLegend progress={p} filter={filter} onFilter={onFilter} />
        <dl className="ms-facts">
            <div><dt>Target</dt><dd>{target ? formatDay(target) : "Not set"}</dd>{p.daysToTarget !== null && p.schedule !== "complete" && <dd className={`ms-fact-note${p.daysToTarget < 0 && p.remaining ? " ms-overdue" : ""}`}>{targetWords(p.daysToTarget)}</dd>}</div>
            <div><dt>Checks ticked</dt><dd>{p.checks.total ? `${p.checks.done} of ${p.checks.total}` : "None written"}</dd></div>
            {!closed && <div><dt>Overdue</dt><dd>{p.due.overdue ? <button type="button" className="ms-overdue" aria-pressed={filter === "overdue"} onClick={() => onFilter(filter === "overdue" ? null : "overdue")}><CalendarClock size={14} aria-hidden="true" />{plural(p.due.overdue, "task")}</button> : "None"}</dd>{p.remaining > 0 && <dd className="ms-fact-note">{p.due.undated ? `${p.due.undated} of ${p.remaining} open ${p.due.undated === 1 ? "has" : "have"} no due date` : "every open task has a due date"}</dd>}</div>}
            {!closed && <div><dt>Pace</dt><dd>{p.pace.last28Days} in four weeks</dd><dd className="ms-fact-note">{p.pace.last7Days} in the last seven days</dd></div>}
            {!closed && p.remaining > 0 && <div><dt>Likely finish</dt><dd>{p.forecast ? formatDay(p.forecast.finish) : far ? "Over three years away" : stalled ? "Cannot tell" : "Too early to say"}</dd><dd className="ms-fact-note">{p.forecast ? `at ${p.forecast.perWeek} a week, if nothing is added` : far ? "at the last four weeks' pace" : stalled ? "too little finished in four weeks" : p.states.done ? "needs three weeks of finished work" : "nothing finished yet"}</dd></div>}
        </dl>
        {(p.states.done > 0 || !closed && p.remaining > 0) && <div className="ms-panel-grid">
            {p.states.done > 0 && <BurnUp trend={p.trend} total={p.total} undated={p.doneUndated} />}
            {!closed && <DueDates tasks={tasks} />}
        </div>}
        <div className="ms-panel-grid is-split">
            {boards.length > 1 && <Breakdown title="By board" groups={boards} />}
            <Breakdown title="By person" groups={holders} />
        </div>
    </section>;
}
