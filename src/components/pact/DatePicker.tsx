"use client";
import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`;
const todayIso = () => { const now = new Date(); return iso(now.getFullYear(), now.getMonth(), now.getDate()); };
const parts = (value: string) => { const [y, m, d] = value.split("-").map(Number); return { y, m: m - 1, d }; };
const valid = (y: number, m: number, d: number) => { const date = new Date(y, m, d); return y >= 1900 && y <= 2200 && date.getFullYear() === y && date.getMonth() === m && date.getDate() === d; };
/** Dates are plain calendar days (YYYY-MM-DD). They are never converted through a time zone. */
const shortLabel = (value: string) => { const { y, m, d } = parts(value); return `${MONTHS[m]} ${d}${y === new Date().getFullYear() ? "" : `, ${y}`}`; };
const typedLabel = (value: string) => { const { y, m, d } = parts(value); return `${pad(m + 1)}/${pad(d)}/${y}`; };
function parseTyped(text: string): string | null {
    const t = text.trim();
    let match = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (match) { const [, mm, dd, yyyy] = match.map(Number); return valid(yyyy, mm - 1, dd) ? iso(yyyy, mm - 1, dd) : null; }
    match = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (match) { const [, yyyy, mm, dd] = match.map(Number); return valid(yyyy, mm - 1, dd) ? iso(yyyy, mm - 1, dd) : null; }
    return null;
}

type Choice = { current: string | null; label: string; choose: (next: string | null) => Promise<void> };
/** A calendar popover for a task date. It renders in a portal and flips or shifts to stay inside the window,
 *  so it is never clipped by the board's scrolling area. Choosing a day saves at once. */
export function DatePicker({ value, onChange, label, disabled = false, variant = "cell" }: { value: string | null | undefined; onChange: (value: string | null) => void | Promise<void>; label: string; disabled?: boolean; variant?: "cell" | "field" }) {
    const [open, setOpen] = useState(false);
    const current = value || null;
    const choose = async (next: string | null) => { setOpen(false); if (next !== current) await onChange(next); };
    return <Popover open={open} onOpenChange={next => { if (!disabled) setOpen(next); }}>
        <div className={`date-picker date-picker-${variant}${current ? " has-value" : ""}`}>
            <PopoverTrigger asChild><button type="button" className="date-picker-trigger" disabled={disabled} aria-label={`${label}: ${current ? shortLabel(current) : "empty"}. Choose a date`}>{current ? shortLabel(current) : <span className="muted" aria-hidden="true">{variant === "field" ? "Set date" : "—"}</span>}</button></PopoverTrigger>
            {current && !disabled && <button type="button" className="date-picker-clear" aria-label={`Clear ${label}`} onClick={() => void onChange(null)}><X size={12} /></button>}
        </div>
        <PopoverContent className="date-popover" align="start" side="bottom" sideOffset={4} collisionPadding={12} avoidCollisions sticky="always" aria-label={`Choose ${label}`}><Calendar current={current} label={label} choose={choose} /></PopoverContent>
    </Popover>;
}
/** The open calendar. A board shows a date picker on every row, so none of this is worked out until one is opened. */
function Calendar({ current, label, choose }: Choice) {
    const start = current ? parts(current) : parts(todayIso());
    const [view, setView] = useState({ y: start.y, m: start.m });
    const [typed, setTyped] = useState(current ? typedLabel(current) : "");
    const [invalid, setInvalid] = useState(false);
    const today = todayIso();
    const weeks = useMemo(() => {
        const first = new Date(view.y, view.m, 1), offset = (first.getDay() + 6) % 7, cells: { y: number; m: number; d: number; outside: boolean }[] = [];
        for (let i = 0; i < 42; i++) { const date = new Date(view.y, view.m, 1 - offset + i); cells.push({ y: date.getFullYear(), m: date.getMonth(), d: date.getDate(), outside: date.getMonth() !== view.m }); }
        return Array.from({ length: 6 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
    }, [view]);
    const years = useMemo(() => { const base = new Date().getFullYear(); const list: number[] = []; for (let y = Math.min(base - 5, view.y); y <= Math.max(base + 10, view.y); y++) list.push(y); return list; }, [view.y]);
    const move = (delta: number) => setView(v => { const date = new Date(v.y, v.m + delta, 1); return { y: date.getFullYear(), m: date.getMonth() }; });
    const commitTyped = () => { if (!typed.trim()) { void choose(null); return; } const parsed = parseTyped(typed); if (parsed) void choose(parsed); else setInvalid(true); };

    return <>
        <div className="date-popover-top"><button type="button" className="date-today" onClick={() => void choose(today)}>Today</button>{current && <button type="button" className="date-clear-link" onClick={() => void choose(null)}>Clear</button>}</div>
        <input className="date-typed" aria-label={`${label}, month, day and year`} aria-invalid={invalid || undefined} placeholder="MM/DD/YYYY" value={typed} autoFocus onFocus={e => e.currentTarget.select()} onChange={e => { setTyped(e.target.value); setInvalid(false); const parsed = parseTyped(e.target.value); if (parsed) { const p = parts(parsed); setView({ y: p.y, m: p.m }); } }} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); commitTyped(); } }} />
        {invalid && <p className="date-error" role="alert">Enter a date as MM/DD/YYYY.</p>}
        <div className="date-nav">
            <select aria-label="Month" value={view.m} onChange={e => setView(v => ({ ...v, m: Number(e.target.value) }))}>{MONTHS.map((name, index) => <option key={name} value={index}>{name}</option>)}</select>
            <select aria-label="Year" value={view.y} onChange={e => setView(v => ({ ...v, y: Number(e.target.value) }))}>{years.map(y => <option key={y} value={y}>{y}</option>)}</select>
            <span className="date-nav-arrows"><button type="button" aria-label="Previous month" onClick={() => move(-1)}><ChevronLeft size={16} /></button><button type="button" aria-label="Next month" onClick={() => move(1)}><ChevronRight size={16} /></button></span>
        </div>
        <table className="date-grid" role="grid" aria-label={`${MONTHS[view.m]} ${view.y}`}>
            <thead><tr>{WEEKDAYS.map(day => <th key={day} scope="col">{day}</th>)}</tr></thead>
            <tbody>{weeks.map((week, w) => <tr key={w}>{week.map(cell => { const id = iso(cell.y, cell.m, cell.d); return <td key={id}><button type="button" className={`date-day${cell.outside ? " is-outside" : ""}${id === today ? " is-today" : ""}`} aria-pressed={id === current} aria-label={`${MONTHS[cell.m]} ${cell.d}, ${cell.y}`} onClick={() => void choose(id)}>{cell.d}</button></td>; })}</tr>)}</tbody>
        </table>
    </>;
}
