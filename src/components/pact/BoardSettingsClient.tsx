"use client";
import { RecurringTasksSettings } from "./RecurringTasksSettings";
import { useWorkspace } from "./workspace-data";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CheckRow, Field as FormField, SaveStatus, SettingsSection } from "@/components/settings/kit";
import { optionSwatches } from "@/lib/board-colors";
import { PageHeader } from "./PageHeader";
import { api, operationKey } from "./api";
import { ListSkeleton } from "./Loading";
import type { Board } from "@/modules/tasks/service";
import { BOARD_GUIDE_LIMIT } from "@/modules/tasks/board-guide";
import type { Definition, Field } from "@/modules/tasks/contracts";
import { startingOptions } from "@/modules/tasks/starting-options";

const FIELD_TYPES: Field["type"][] = ["text", "long-text", "number", "checkbox", "date", "single-select", "multi-select", "person", "url"];
const CATEGORIES = ["backlog", "active", "blocked", "review", "done", "canceled"] as const;
type Category = typeof CATEGORIES[number];
type Option = { id: string; label: string; category?: Category; retired?: boolean };
const GUIDE_PLACEHOLDER = ["Who does what", "- Name who decides scope, who builds and who owns which documents", "", "How we record work", "- Comment at milestones, not at every step", "- One ask per task", "", "Clock", "- Comment times read as UTC; the team works in several timezones"].join("\n");
const TYPE_LABELS: Record<Field["type"], string> = { text: "Short text", "long-text": "Long text", number: "Number", checkbox: "Checkbox", date: "Date", "single-select": "One choice", "multi-select": "Several choices", person: "Person", url: "Link" };
const sentence = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
type Configure = (input: Record<string, unknown>, message?: string) => Promise<boolean>;

/** A stable ID for a new option, from its label, that no existing option on the list already uses. */
function optionId(label: string, taken: { id: string }[]) {
    const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 90) || crypto.randomUUID().slice(0, 8);
    let candidate = base;
    for (let n = 2; taken.some(o => o.id === candidate); n++) candidate = `${base}-${n}`;
    return candidate;
}
function move<T>(items: T[], index: number, by: number) {
    const next = [...items], target = index + by;
    if (target < 0 || target >= next.length) return items;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
}

/** Board-specific configuration. Every save carries the board's schema version so a concurrent
 *  change from another administrator or an agent is rejected rather than overwritten. */
export function BoardSettingsClient({ boardId }: { boardId: string }) {
    const { me } = useWorkspace();
    const [board, setBoard] = useState<Board>(), [error, setError] = useState(""), [notice, setNotice] = useState("");
    const [name, setName] = useState("");
    const [prefix, setPrefix] = useState("");
    const [timezone, setTimezone] = useState("");
    const [guide, setGuide] = useState("");
    const [label, setLabel] = useState(""), [type, setType] = useState<Field["type"]>("text"), [options, setOptions] = useState(""), [required, setRequired] = useState(false), [defaultValue, setDefaultValue] = useState(""), [help, setHelp] = useState("");
    const load = () => api<Board[]>("boards.list").then(rows => { const found = rows.find(b => b.id === boardId); if (!found) throw new Error("Board not found"); setBoard(found); setName(found.name); setPrefix(current => current || found.task_prefix); setTimezone(found.timezone); setGuide(found.guide ?? ""); }).catch(e => setError(e.message));
    useEffect(() => { void load(); }, [boardId]);
    const configure: Configure = async (input, message = "Saved.") => {
        if (!board) return false; setError(""); setNotice("");
        try { await api("boards.configure", { boardId, expectedSchemaVersion: board.schema_version, idempotencyKey: operationKey(), ...input }); await load(); setNotice(message); return true; }
        // Reload either way, so inputs show what the board holds rather than the refused edit. Reload before reporting the refusal, so an edit made after the message appears is not overwritten by the reload.
        catch (e) { const message = e instanceof Error ? e.message : "That was not saved. Try again."; await load().catch(() => undefined); setError(message); return false; }
    };
    const saveDefinition = (patch: Partial<Definition>, message: string) => board ? configure({ definition: { ...board.definition, ...patch } }, message) : Promise.resolve(false);
    const addField = (event: React.FormEvent) => {
        event.preventDefault(); if (!board) return;
        let value: unknown = defaultValue || undefined;
        if (type === "number" && defaultValue) value = Number(defaultValue);
        if (type === "checkbox" && defaultValue) value = defaultValue === "true";
        if (type === "multi-select" && defaultValue) value = defaultValue.split(",").map(v => v.trim());
        const choices: Option[] = [];
        for (const text of options.split(",").map(v => v.trim()).filter(Boolean)) choices.push({ id: optionId(text, choices), label: text });
        const field = { id: crypto.randomUUID(), label, type, required, retired: false, default: value, ...(help.trim() ? { help: help.trim() } : {}), options: choices };
        void saveDefinition({ fields: [...board.definition.fields, field] }, `Added field ${label}.`).then(ok => { if (ok) { setLabel(""); setOptions(""); setDefaultValue(""); setHelp(""); setRequired(false); } });
    };
    const starting = board && startingOptions(board.definition);
    const [zones, setZones] = useState<string[]>([]);
    useEffect(() => setZones(["UTC", ...Intl.supportedValuesOf("timeZone")]), []);
    const clear = useCallback(() => { setNotice(""); setError(""); }, []);
    return <main className="pact-page settings-page board-settings">
        <Link className="back-link" href={board ? `/tasks?boardId=${board.id}` : "/boards"}><ArrowLeft size={15} />{board ? "Back to the board" : "All boards"}</Link>
        <PageHeader title={board ? `${board.name} settings` : "Board settings"} meta={board?.archived ? "Archived" : undefined} lede="What belongs to this board alone. Changes reach everyone on it, and the agents too." />
        <SaveStatus notice={notice} error={error} onDone={clear} />
        {!board && !error && <ListSkeleton rows={3} />}
        {board && starting && <>
            <SettingsSection title="Board" description="Renaming the board keeps every task key. Changing the prefix renames them, and the numbers stay.">
                <form className="save-row" aria-label="Board name" onSubmit={event => { event.preventDefault(); void configure({ name }, "Board renamed."); }}>
                    <FormField label="Name"><input value={name} onChange={e => setName(e.target.value)} maxLength={200} required /></FormField>
                    <Button disabled={!name.trim() || name.trim() === board.name}>Save name</Button>
                </form>
                <form className="save-row" aria-label="Board key prefix" onSubmit={event => { event.preventDefault(); void configure({ taskPrefix: prefix }, "Prefix saved. This board's task keys were renamed to match."); }}>
                    <FormField label="Task key prefix" hint={<>Follows the project prefix set under <Link href="/settings">General</Link>.</>}><input value={prefix} onChange={e => setPrefix(e.target.value.toUpperCase())} maxLength={12} required pattern="[A-Z0-9]{1,12}" /></FormField>
                    <Button disabled={!prefix || prefix === board.task_prefix}>Save prefix</Button>
                </form>
                <form className="save-row" aria-label="Board timezone" onSubmit={event => { event.preventDefault(); void configure({ timezone }, "Timezone saved."); }}>
                    <FormField label="Timezone" hint="Sets when the board's day and week begin, and its daily summary. Task dates and recurring tasks stay as they are."><input value={timezone} onChange={e => setTimezone(e.target.value)} maxLength={100} required placeholder="America/Chicago" list="timezones" /></FormField>
                    <datalist id="timezones">{zones.map(zone => <option key={zone} value={zone} />)}</datalist>
                    <Button disabled={!timezone.trim() || timezone.trim() === board.timezone}>Save timezone</Button>
                </form>
                <dl className="board-facts fact-list"><div><dt>Board key</dt><dd>{board.key}</dd></div><div><dt>Timezone</dt><dd>{board.timezone}</dd></div><div><dt>State</dt><dd>{board.archived ? "Archived" : "Open"}</dd></div><div><dt>Settings version</dt><dd>{board.schema_version}</dd></div></dl>
            </SettingsSection>
            <SettingsSection title="Guide" id="guide" description="The working rules for this board: who decides, who builds, how work is recorded. Agents receive it when they connect and are told to follow it.">
                <form aria-label="Board guide" onSubmit={event => { event.preventDefault(); void configure({ guide }, guide.trim() ? "Guide saved." : "Guide cleared."); }}>
                    <FormField label="Guide" hint={`${board.guide_updated_at ? `Last changed ${new Date(board.guide_updated_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}. ` : "No guide yet. "}Plain text or markdown, ${guide.length.toLocaleString("en-US")} of ${BOARD_GUIDE_LIMIT.toLocaleString("en-US")} characters.`}><textarea className="board-guide-text" value={guide} onChange={e => setGuide(e.target.value)} maxLength={BOARD_GUIDE_LIMIT} placeholder={GUIDE_PLACEHOLDER} /></FormField>
                    <div className="set-actions"><Button disabled={guide.trim() === (board.guide ?? "")}>Save guide</Button></div>
                </form>
            </SettingsSection>
            <OptionList title="Statuses" noun="status" options={board.definition.statuses} version={board.schema_version} startingId={starting.statusId} categories
                description="The steps work moves through, in order. The kind behind each one drives reports and automation, and is set when the status is added."
                save={(statuses, message) => saveDefinition({ statuses: statuses as Definition["statuses"] }, message)} />
            <OptionList title="Priorities" noun="priority" options={board.definition.priorities} version={board.schema_version} startingId={starting.priorityId}
                description="Lowest first. This is how tasks sort by priority."
                save={(priorities, message) => saveDefinition({ priorities }, message)} />
            <OptionList title="Types" noun="type" options={board.definition.types} version={board.schema_version} startingId={starting.type}
                description="The kinds of work this board tracks, such as Bug or Request."
                save={(types, message) => saveDefinition({ types }, message)} />
            <SettingsSection title="Custom fields" description="Each one is a column on the board and a field on every task. Retiring a field hides it and keeps what was filled in.">
                {board.definition.fields.length ? <div className="option-list">{board.definition.fields.map((field, index) => <FieldRow key={`${field.id}-${board.schema_version}`} field={field} index={index} board={board} saveDefinition={saveDefinition} />)}</div> : <p className="form-note">No custom fields yet.</p>}
                <details className="add-details"><summary><Plus size={16} />Add a field</summary>
                    <form onSubmit={addField} aria-label="Add a custom field">
                        <div className="field-pair"><FormField label="Field name"><input value={label} required maxLength={100} onChange={e => setLabel(e.target.value)} /></FormField>
                            <FormField label="Type"><select value={type} onChange={e => setType(e.target.value as Field["type"])}>{FIELD_TYPES.map(t => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}</select></FormField></div>
                        {(type === "single-select" || type === "multi-select") && <FormField label="Choices" hint="Separate them with commas."><input value={options} onChange={e => setOptions(e.target.value)} /></FormField>}
                        <FormField label="Help text" optional hint="Says what belongs in the field."><input value={help} maxLength={1000} onChange={e => setHelp(e.target.value)} /></FormField>
                        <FormField label="Starting value" optional={!required} hint={required ? "Every existing task gets this value." : "Goes on existing and new tasks."}><input value={defaultValue} onChange={e => setDefaultValue(e.target.value)} /></FormField>
                        <CheckRow label="Required on every task" checked={required} onChange={e => setRequired(e.target.checked)} />
                        <div className="set-actions"><Button>Add field</Button></div>
                    </form>
                </details>
            </SettingsSection>
            {!board.archived && <SettingsSection title="Recurring tasks" description="PACT creates these on their schedule. Each one starts paused, so you can check it first."><RecurringTasksSettings key={board.id} board={board} owner={me.id} /></SettingsSection>}
            <SettingsSection title={board.archived ? "Restore" : "Archive"} description={board.archived ? "The board comes back to the menu and its tasks can be edited again." : "The board leaves the menu, its tasks become read-only and its recurring tasks pause. You can restore it any time."}>
                <div className="set-actions"><Button type="button" variant="outline" onClick={() => void configure({ archived: !board.archived }, board.archived ? "Board restored." : "Board archived.")}>{board.archived ? "Restore board" : "Archive board"}</Button></div>
            </SettingsSection>
            <p className="form-note">Pull requests can move tasks on this board to review when they merge. <Link href={`/admin/github?boardId=${board.id}`}>Set it up under GitHub</Link>.</p>
        </>}
    </main>;
}

/** One custom field: its name, place in the order, whether it is required, its help text and, for
 *  select fields, its choices. */
function FieldRow({ field, index, board, saveDefinition }: { field: Field; index: number; board: Board; saveDefinition: (patch: Partial<Definition>, message: string) => Promise<boolean> }) {
    const fields = board.definition.fields;
    const replace = (patch: Partial<Field>, message: string) => saveDefinition({ fields: fields.map(f => f.id === field.id ? { ...f, ...patch } : f) }, message);
    const select = field.type === "single-select" || field.type === "multi-select";
    return <div className={`option-field${field.retired ? " is-retired" : ""}`}>
        <div className="option-row">
            <input aria-label={`Name for ${field.label}`} defaultValue={field.label} maxLength={100} onBlur={e => { const value = e.target.value.trim(); if (value && value !== field.label) void replace({ label: value }, "Field renamed."); }} />
            <span className="option-note">{TYPE_LABELS[field.type]}{field.retired ? ", retired" : ""}</span>
            <label><input type="checkbox" className="check" checked={field.required} onChange={e => void replace({ required: e.target.checked }, e.target.checked ? "Field is now required." : "Field is now optional.")} />Required</label>
            <MoveButtons label={field.label} index={index} count={fields.length} onMove={by => void saveDefinition({ fields: move(fields, index, by) }, "Fields reordered.")} />
            <Button variant="ghost" size="sm" onClick={() => void replace({ retired: !field.retired }, field.retired ? "Field restored." : "Field retired.")}>{field.retired ? "Restore" : "Retire"}</Button>
        </div>
        <details className="quiet-details">
            <summary>{select ? "Help text and choices" : "Help text"}</summary>
            <FormField label="Help text" optional><input aria-label={`Help text for ${field.label}`} defaultValue={field.help ?? ""} maxLength={1000} onBlur={e => { const value = e.target.value.trim(); if (value !== (field.help ?? "")) void replace({ help: value || undefined }, "Help text saved."); }} /></FormField>
            {select && <OptionList title={`Choices for ${field.label}`} noun="choice" nested options={field.options} version={board.schema_version}
                description="A retired choice stays on tasks that have it and cannot be picked again."
                save={(options, message) => replace({ options }, message)} />}
        </details>
    </div>;
}

function MoveButtons({ label, index, count, onMove }: { label: string; index: number; count: number; onMove: (by: number) => void }) {
    return <span className="move-buttons">
        <Button variant="ghost" size="icon-sm" aria-label={`Move ${label} up`} title="Move up" disabled={index === 0} onClick={() => onMove(-1)}><ArrowUp size={15} /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={`Move ${label} down`} title="Move down" disabled={index === count - 1} onClick={() => onMove(1)}><ArrowDown size={15} /></Button>
    </span>;
}

/** An ordered list of options: statuses, types, priorities or a select field's choices. Options are
 *  renamed and retired, never removed, because tasks, views, schedules and email routes refer to them by ID. */
function OptionList({ title, noun, description, options, version, save, categories, startingId, nested }: {
    title: string; noun: string; description: string; options: Option[]; version: number; save: (options: Option[], message: string) => Promise<boolean>;
    categories?: boolean; startingId?: string; nested?: boolean;
}) {
    const [label, setLabel] = useState(""), [category, setCategory] = useState<Category>("active");
    const active = options.filter(o => !o.retired).length;
    const add = (event: React.FormEvent) => {
        event.preventDefault(); const text = label.trim(); if (!text) return;
        const option: Option = { id: optionId(text, options), label: text, ...(categories ? { category } : {}) };
        void save([...options, option], `Added ${noun} ${text}.`).then(ok => { if (ok) setLabel(""); });
    };
    const list = <>
        <div className="option-list">{options.map((option, index) => {
            const locked = !option.retired && active === 1;
            return <div className={`option-row${option.retired ? " is-retired" : ""}`} key={`${option.id}-${version}`}>
                {option.category && <span className="option-dot" style={{ background: optionSwatches("status", [option])[option.id].bg }} />}
                <input aria-label={`${title} ${option.label}`} defaultValue={option.label} maxLength={100} onBlur={e => { const value = e.target.value.trim(); if (value && value !== option.label) void save(options.map(o => o.id === option.id ? { ...o, label: value } : o), `Renamed ${noun} to ${value}.`); }} />
                <span className="option-note">{[option.category && sentence(option.category), option.retired && "retired", option.id === startingId && "new tasks start here"].filter(Boolean).join(", ").replace(/^./, first => first.toUpperCase())}</span>
                <MoveButtons label={option.label} index={index} count={options.length} onMove={by => void save(move(options, index, by), `${title} reordered.`)} />
                <Button variant="ghost" size="sm" disabled={locked} title={locked ? `Keep at least one active ${noun}` : undefined}
                    onClick={() => void save(options.map(o => o.id === option.id ? { ...o, retired: !o.retired } : o), option.retired ? `Restored ${noun} ${option.label}.` : `Retired ${noun} ${option.label}.`)}>{option.retired ? "Restore" : "Retire"}</Button>
            </div>;
        })}</div>
        <form className="option-add" onSubmit={add} aria-label={`Add a ${noun}`}>
            <input aria-label={`New ${noun} name`} placeholder={`New ${noun}`} value={label} maxLength={100} onChange={e => setLabel(e.target.value)} />
            {categories && <select aria-label="Category" value={category} onChange={e => setCategory(e.target.value as Category)}>{CATEGORIES.map(c => <option key={c} value={c}>{sentence(c)}</option>)}</select>}
            <Button variant="outline" disabled={!label.trim()}><Plus />Add {noun}</Button>
        </form>
    </>;
    return nested ? <div className="nested-options"><strong>{title}</strong><p className="form-note">{description}</p>{list}</div> : <SettingsSection title={title} description={description}>{list}</SettingsSection>;
}
