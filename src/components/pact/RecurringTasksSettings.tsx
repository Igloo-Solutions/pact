"use client";
import { useEffect, useState } from "react";
import { MemberPicker, useChoices } from "@/components/pact/Assignee";
import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/settings/kit";
import { formatDate } from "@/lib/labels";
import { api, operationKey } from "./api";
import type { Board } from "@/modules/tasks/service";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** A paused schedule can be checked before it starts generating tasks. */
export function RecurringTasksSettings({ board, owner }: { board: Board; owner: string }) {
    const [frequency, setFrequency] = useState("daily");
    const choices = useChoices(), [availableTo, setAvailableTo] = useState<string[]>([]);
    const [schedules, setSchedules] = useState<{ id: string; version: number; definition: Record<string, unknown>; template: Record<string, unknown> & { availableTo?: string[] }; paused: boolean; error?: string }[]>([]), [error, setError] = useState("");
    const load = () => api<typeof schedules>("schedules.list", { boardId: board.id }).then(setSchedules).catch(e => setError(e.message));
    useEffect(() => { void load(); }, [board.id]);
    const run = async (input: unknown) => { try { await api("schedules.save", input); await load(); } catch (e) { setError(e instanceof Error ? e.message : "That was not saved. Try again."); } };
    const rhythm = (d: Record<string, unknown>) => { const every = Number(d.interval ?? 1), unit = d.frequency === "weekly" ? "week" : "day"; return `${every === 1 ? `Every ${unit}` : `Every ${every} ${unit}s`}${Array.isArray(d.weekdays) && d.frequency === "weekly" && d.weekdays.length ? ` on ${d.weekdays.map(n => DAYS[Number(n) - 1]).join(", ")}` : ""}${d.time ? ` at ${d.time}` : ""}`; };
    return <>{error && <p role="alert">{error}</p>}
        {schedules.length > 0 && <div className="option-list">{schedules.map(s => <div className="option-row is-schedule" key={s.id}><div><strong>{String(s.template.title)}</strong><small>{rhythm(s.definition)}{s.definition.startDate ? `, from ${formatDate(String(s.definition.startDate))}` : ""}</small>
            {!!s.template.availableTo?.length && <small>Available to {choices.filter(c => s.template.availableTo?.includes(c.id)).map(c => c.name).join(", ")}</small>}{s.error && <small className="field-error">{s.error}</small>}</div>
            <span className="state-tag">{s.paused ? "Paused" : "Running"}</span><Button variant="outline" size="sm" onClick={() => void run({ boardId: board.id, scheduleId: s.id, expectedVersion: s.version, definition: s.definition, template: s.template, paused: !s.paused, idempotencyKey: operationKey() })}>{s.paused ? "Start" : "Pause"}</Button></div>)}</div>}
        <details className="add-details"><summary><Plus size={16} />Add a recurring task</summary>
        <form aria-label="Add a recurring task" onSubmit={e => { e.preventDefault(); const f = new FormData(e.currentTarget); void run({ boardId: board.id, definition: { frequency: f.get("frequency"), interval: Number(f.get("interval")), weekdays: f.getAll("weekday").map(Number), startDate: f.get("startDate"), time: f.get("time"), timezone: board.timezone, endDate: null, count: null, dueOffset: Number(f.get("dueOffset")), owner }, template: { title: f.get("title"), availableTo }, paused: true, idempotencyKey: operationKey() }); }}>
            <Field label="Task title"><input name="title" required /></Field>
            <div className="field-pair"><Field label="Repeats"><select name="frequency" value={frequency} onChange={e => setFrequency(e.target.value)}><option value="daily">Daily</option><option value="weekly">Weekly</option></select></Field>
                <Field label={frequency === "weekly" ? "Every how many weeks" : "Every how many days"}><input type="number" name="interval" defaultValue={1} min={1} max={365} /></Field></div>
            <fieldset className="form-block" hidden={frequency !== "weekly"}><legend>On</legend><div className="weekdays">{DAYS.map((label, i) => <label key={label}><input type="checkbox" name="weekday" value={i + 1} defaultChecked={i === 0} />{label}</label>)}</div></fieldset>
            <div className="field-pair"><Field label="Start date"><input type="date" name="startDate" required /></Field><Field label="Local time" hint={board.timezone}><input type="time" name="time" defaultValue="09:00" required /></Field><Field label="Due after" hint="Days after it is created."><input type="number" name="dueOffset" min={0} max={3650} defaultValue={0} /></Field></div>
            <fieldset className="form-block"><legend>Make available to</legend><MemberPicker choices={choices} selected={availableTo} onChange={setAvailableTo} /></fieldset>
            <div className="set-actions"><Button>Create paused schedule</Button></div>
        </form></details></>;
}
