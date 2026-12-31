"use client";
import { useState } from "react";
import { ArrowRight, Mail, Plus, Route as RouteIcon, Search, TriangleAlert } from "lucide-react";
import { MemberPicker, useChoices } from "@/components/pact/Assignee";
import { Button } from "@/components/ui/button";
import type { Board } from "@/modules/tasks/service";
import type { Field } from "@/modules/tasks/contracts";
import type { InboundEmailDefinition } from "@/modules/inbound-email/config";
import { MAPPED, blank, normalized, routeForAddress, routeProblems, type Assignable, type Route } from "./inbound-email-shared";

type Option = { id: string; label: string; retired?: boolean };
const active = <T extends { retired?: boolean }>(options: T[]) => options.filter(option => !option.retired);

/** A select over a board's options that still shows a saved value the board has since retired or dropped,
 *  so the route says what it will actually do instead of silently showing the first option. */
function OptionSelect({ label, value, options, onChange }: { label: string; value: string; options: Option[]; onChange: (value: string) => void }) {
    const current = options.find(option => option.id === value);
    return <label>{label}<select aria-label={label} value={value} onChange={event => onChange(event.target.value)}>
        {!value && <option value="" disabled>Choose…</option>}
        {value && (!current || current.retired) && <option value={value}>{current ? `${current.label} (retired)` : `${value} (missing)`}</option>}
        {active(options).map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
    </select></label>;
}

/** One fixed value for a custom field, edited with the control its type needs. Clearing it leaves the field unset. */
function FixedValue({ field, value, people, mapped, onChange }: { field: Field; value: unknown; people: Assignable[]; mapped: string | null; onChange: (value: unknown) => void }) {
    const label = <span className="intake-field-label">{field.label}{field.required && <abbr title="Required on this board"> *</abbr>}</span>;
    if (mapped) return <div className="intake-fixed is-mapped">{label}<small>Filled from the message: {mapped}</small></div>;
    const text = typeof value === "string" ? value : "";
    const set = (next: unknown) => onChange(next === "" || next === null || (Array.isArray(next) && !next.length) ? undefined : next);
    switch (field.type) {
        case "long-text": return <label className="intake-fixed is-wide">{label}<textarea rows={2} maxLength={10000} value={text} onChange={event => set(event.target.value)} /></label>;
        case "number": return <label className="intake-fixed">{label}<input type="number" value={typeof value === "number" ? value : ""} onChange={event => set(event.target.value === "" ? undefined : Number(event.target.value))} /></label>;
        case "date": return <label className="intake-fixed">{label}<input type="date" value={text} onChange={event => set(event.target.value)} /></label>;
        case "url": return <label className="intake-fixed">{label}<input type="url" maxLength={2000} placeholder="https://" value={text} onChange={event => set(event.target.value.trim())} /></label>;
        case "checkbox": return <label className="intake-fixed">{label}<select aria-label={field.label} value={value === true ? "true" : value === false ? "false" : ""} onChange={event => set(event.target.value === "" ? undefined : event.target.value === "true")}><option value="">Not set</option><option value="true">Checked</option><option value="false">Unchecked</option></select></label>;
        case "single-select": return <label className="intake-fixed">{label}<select aria-label={field.label} value={text} onChange={event => set(event.target.value)}><option value="">Not set</option>
            {text && !active(field.options).some(option => option.id === text) && <option value={text}>{text} (retired)</option>}
            {active(field.options).map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>;
        case "multi-select": {
            const chosen = Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
            // A choice retired since it was saved stays listed, checked, so it can be cleared.
            const stale = chosen.filter(id => !active(field.options).some(option => option.id === id));
            const toggle = (id: string, on: boolean) => set(on ? [...chosen, id] : chosen.filter(entry => entry !== id));
            return <fieldset className="intake-fixed is-wide intake-choices"><legend>{label}</legend>
                {active(field.options).map(option => <label key={option.id}><input type="checkbox" checked={chosen.includes(option.id)} onChange={event => toggle(option.id, event.target.checked)} />{option.label}</label>)}
                {stale.map(id => <label key={id} className="is-stale"><input type="checkbox" checked onChange={() => toggle(id, false)} />{field.options.find(option => option.id === id)?.label ?? id} (retired)</label>)}
            </fieldset>;
        }
        case "person": return <label className="intake-fixed">{label}<select aria-label={field.label} value={text} onChange={event => set(event.target.value)}><option value="">Not set</option>
            {text && !people.some(person => person.kind === "person" && person.id === text) && <option value={text}>Unavailable member</option>}
            {people.filter(person => person.kind === "person").map(person => <option key={person.id} value={person.id}>{person.label}</option>)}</select></label>;
        default: return <label className="intake-fixed">{label}<input maxLength={1000} value={text} onChange={event => set(event.target.value)} /></label>;
    }
}

/** Everything one route decides: the address, the board, what a new task starts as, what is copied from the
 *  message into the board's text fields, and fixed values for its other fields. */
function RouteEditor({ route, boards, people, onChange }: { route: Route; boards: Board[]; people: Assignable[]; onChange: (next: Route) => void }) {
    const board = boards.find(entry => entry.id === route.boardId);
    const textFields = board?.definition.fields.filter(field => !field.retired && ["text", "long-text"].includes(field.type)) ?? [];
    const pickBoard = (boardId: string) => {
        const next = boards.find(entry => entry.id === boardId);
        if (!next) return;
        const first = (options: Option[], wanted: string) => active(options).find(option => option.id === wanted)?.id ?? active(options)[0]?.id ?? "";
        // Field IDs belong to a board. A mapping survives only where the new board has the same text field.
        const fields = Object.fromEntries(Object.entries(route.fields ?? {}).filter(([, id]) => next.definition.fields.some(field => field.id === id && !field.retired && ["text", "long-text"].includes(field.type))));
        onChange({ ...route, boardId, type: first(next.definition.types, route.type), statusId: first(next.definition.statuses, route.statusId), priorityId: first(next.definition.priorities, route.priorityId), fields, customValues: {} });
    };
    const mappedTo = (fieldId: string) => MAPPED.find(entry => route.fields?.[entry.name] === fieldId)?.label ?? null;
    const setValue = (fieldId: string, value: unknown) => {
        const customValues = { ...route.customValues };
        if (value === undefined) delete customValues[fieldId]; else customValues[fieldId] = value;
        onChange({ ...route, customValues });
    };
    const strays = board ? Object.keys(route.customValues ?? {}).filter(key => !board.definition.fields.some(field => field.id === key && !field.retired)) : [];
    const choices = useChoices();
    const assignee = route.assigneeId ?? "";
    return <div className="intake-editor">
        <div className="intake-grid">
            {route.address !== undefined && <label className="is-wide">Recipient address<input type="email" required autoComplete="off" value={route.address} onChange={event => onChange({ ...route, address: event.target.value })} placeholder="support@your-domain" /></label>}
            <label>Board<select aria-label="Board" value={route.boardId} onChange={event => pickBoard(event.target.value)}><option value="" disabled>Choose a board</option>{boards.filter(entry => !entry.archived || entry.id === route.boardId).map(entry => <option key={entry.id} value={entry.id}>{entry.name}{entry.archived ? " (archived)" : ""}</option>)}</select></label>
            {board && <>
                <OptionSelect label="Type" value={route.type} options={board.definition.types} onChange={type => onChange({ ...route, type })} />
                <OptionSelect label="Status" value={route.statusId} options={board.definition.statuses} onChange={statusId => onChange({ ...route, statusId })} />
                <OptionSelect label="Priority" value={route.priorityId} options={board.definition.priorities} onChange={priorityId => onChange({ ...route, priorityId })} />
                <label>Assignee<select aria-label="Assignee" value={assignee} onChange={event => onChange({ ...route, assigneeId: event.target.value || null })}>
                    <option value="">Unassigned</option>
                    {assignee && !people.some(person => person.id === assignee) && <option value={assignee}>Unavailable assignee</option>}
                    {people.filter(person => person.kind === "person").length > 0 && <optgroup label="Members">{people.filter(person => person.kind === "person").map(person => <option key={person.id} value={person.id}>{person.label}</option>)}</optgroup>}
                    {people.some(person => person.kind === "agent") && <optgroup label="Agents">{people.filter(person => person.kind === "agent").map(person => <option key={person.id} value={person.id}>{person.label}</option>)}</optgroup>}
                </select></label>
            </>}
        </div>
        {board && <>
            <fieldset><legend>Make available to</legend><MemberPicker choices={choices} selected={route.availableTo} onChange={availableTo => onChange({ ...route, availableTo })} /></fieldset>
            <section className="intake-subsection" aria-label="Copy from the message">
                <h4>Copy from the message</h4>
                <p className="muted">The description always holds the sender, recipient, Message-ID and the text. Pick a text field to also file a value where the board can filter and sort it.</p>
                {textFields.length || MAPPED.some(entry => route.fields?.[entry.name]) ? <div className="intake-grid">
                    {MAPPED.map(entry => {
                        const current = route.fields?.[entry.name] ?? "";
                        return <label key={entry.name}>{entry.label}<small>{entry.hint}</small><select aria-label={`${entry.label} goes to`} value={current} onChange={event => onChange({ ...route, fields: { ...route.fields, [entry.name]: event.target.value || undefined } })}>
                            <option value="">Description only</option>
                            {current && !textFields.some(field => field.id === current) && <option value={current}>{current} (not an active text field)</option>}
                            {textFields.map(field => <option key={field.id} value={field.id}>{field.label}</option>)}</select></label>;
                    })}
                </div> : <p className="muted">{board.name} has no text fields to copy into. Add one in the board&apos;s settings to file the sender where it can be filtered.</p>}
            </section>
            <section className="intake-subsection" aria-label="Always set">
                <h4>Always set</h4>
                <p className="muted">Values every task from this route starts with, such as a source of Email. Leave a field not set to use the board&apos;s default.</p>
                {active(board.definition.fields).length ? <div className="intake-grid">
                    {active(board.definition.fields).map(field => <FixedValue key={field.id} field={field} value={route.customValues?.[field.id]} people={people} mapped={mappedTo(field.id)} onChange={value => setValue(field.id, value)} />)}
                </div> : <p className="muted">{board.name} has no custom fields.</p>}
                {strays.length > 0 && <p className="intake-inline-warning"><TriangleAlert size={14} aria-hidden="true" />Values for fields {board.name} no longer has: {strays.join(", ")}. <Button type="button" variant="link" size="xs" onClick={() => onChange({ ...route, customValues: Object.fromEntries(Object.entries(route.customValues ?? {}).filter(([key]) => !strays.includes(key))) })}>Remove them</Button></p>}
            </section>
        </>}
    </div>;
}

/** One route as a card: what it does at a glance, its problems, and its editor when open. */
function RouteCard({ route, index, routes, boards, people, open, onToggle, onChange, onRemove }: { route: Route; index: number | null; routes: Route[]; boards: Board[]; people: Assignable[]; open: boolean; onToggle: () => void; onChange: (next: Route) => void; onRemove: () => void }) {
    const board = boards.find(entry => entry.id === route.boardId);
    const fallback = route.address === undefined;
    const title = fallback ? "Any other address" : route.address?.trim() || "New route";
    const label = (list: Option[] | undefined, id: string) => list?.find(option => option.id === id)?.label ?? id;
    const audience = useChoices().filter(choice => route.availableTo.includes(choice.id)).map(choice => choice.name);
    const assignee = route.assigneeId ? people.find(person => person.id === route.assigneeId)?.label ?? "Unavailable assignee" : audience.length ? "Available to " + audience.join(", ") : "Unassigned";
    const copied = MAPPED.filter(entry => route.fields?.[entry.name]).map(entry => `${entry.label.toLowerCase()} to ${board?.definition.fields.find(field => field.id === route.fields?.[entry.name])?.label ?? route.fields?.[entry.name]}`);
    const fixed = Object.keys(route.customValues ?? {}).length;
    const problems = routeProblems(route, boards, routes, index);
    return <fieldset className={`inbound-route intake-route${open ? " is-open" : ""}${problems.length ? " has-problems" : ""}`}>
        <legend className="sr-only">{fallback ? "Fallback route" : title}</legend>
        <div className="intake-route__head">
            <span className="intake-route__icon" aria-hidden="true">{fallback ? <RouteIcon size={16} /> : <Mail size={16} />}</span>
            <div className="intake-route__summary">
                <strong>{title}</strong>
                <span className="intake-route__target"><ArrowRight size={13} aria-hidden="true" />{board ? board.name : route.boardId ? "Board unavailable" : "No board chosen"}</span>
                {board && <span className="intake-chips">
                    <span>{label(board.definition.types, route.type)}</span><span>{label(board.definition.statuses, route.statusId)}</span><span>{label(board.definition.priorities, route.priorityId)}</span><span>{assignee}</span>
                </span>}
                {(copied.length > 0 || fixed > 0) && <small>{[copied.length ? `Copies ${copied.join(", ")}` : "", fixed ? `${fixed} fixed value${fixed === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ")}</small>}
                {fallback && <small>Mail to an address no route names goes here.</small>}
            </div>
            <div className="intake-route__actions">
                <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={onToggle}>{open ? "Done" : "Edit"}</Button>
                <Button type="button" variant="ghost" size="sm" onClick={onRemove}>{fallback ? "Remove fallback" : "Remove route"}</Button>
            </div>
        </div>
        {problems.length > 0 && <ul className="intake-problems">{problems.map(problem => <li key={problem.text}><TriangleAlert size={13} aria-hidden="true" />{problem.text}</li>)}</ul>}
        {open && <RouteEditor route={route} boards={boards} people={people} onChange={onChange} />}
    </fieldset>;
}

/** Type an address and see where its mail would go under the routes as they stand, saved or not. */
function RouteTester({ definition, boards }: { definition: InboundEmailDefinition; boards: Board[] }) {
    const [address, setAddress] = useState("");
    const result = address.trim() ? routeForAddress(definition, address) : null;
    const boardName = (route: Route | null) => boards.find(entry => entry.id === route?.boardId)?.name ?? "a board not chosen yet";
    return <div className="intake-tester">
        <label><Search size={14} aria-hidden="true" /><span className="sr-only">Test where mail to an address goes</span><input type="email" value={address} onChange={event => setAddress(event.target.value)} placeholder="Test an address, such as sales+web@your-domain" /></label>
        {result && <p className={`intake-tester__result is-${result.how}`} aria-live="polite">
            {result.how === "exact" && <>Matches the route for <strong>{normalized(result.route?.address ?? "")}</strong> and becomes a task on <strong>{boardName(result.route)}</strong>.</>}
            {result.how === "plus" && <>Follows <strong>{normalized(result.route?.address ?? "")}</strong> (the part after + is ignored) and becomes a task on <strong>{boardName(result.route)}</strong>.</>}
            {result.how === "fallback" && <>No route names it, so the fallback route files it on <strong>{boardName(result.route)}</strong>.</>}
            {result.how === "none" && <>No route names it and there is no fallback, so it would wait under Unrouted.</>}
        </p>}
    </div>;
}

/** The Routes tab: every address that becomes work, the fallback, and a tester. */
export function RoutesPanel({ draft, boards, people, open, setOpen, patch }: { draft: InboundEmailDefinition; boards: Board[]; people: Assignable[]; open: string | null; setOpen: (key: string | null) => void; patch: (change: Partial<InboundEmailDefinition>) => void }) {
    const routes = draft.routes as Route[];
    const remove = (index: number) => {
        patch({ routes: draft.routes.filter((_, at) => at !== index) });
        const current = open === null || open === "fallback" ? null : Number(open);
        if (current !== null) setOpen(current === index ? null : current > index ? String(current - 1) : String(current));
    };
    return <div className="intake-panel">
        <div className="intake-panel__head">
            <div><h2>Routes</h2><p>The address a message was sent to picks its board, so aliases that share one mailbox still land in the right place. A +tag follows its address.</p></div>
            <Button type="button" onClick={() => { patch({ routes: [...draft.routes, { ...blank(), address: "" }] }); setOpen(String(draft.routes.length)); }}><Plus aria-hidden="true" />Add a route</Button>
        </div>
        {(routes.length > 0 || draft.fallback) && <RouteTester definition={draft} boards={boards} />}
        {!routes.length && <div className="empty-panel"><Mail aria-hidden="true" /><strong>No routes yet</strong><p>Add one for each address that should become tasks, such as support@ or sales@.</p></div>}
        <div className="intake-route-list">
            {routes.map((route, index) => <RouteCard key={index} route={route} index={index} routes={routes} boards={boards} people={people} open={open === String(index)}
                onToggle={() => setOpen(open === String(index) ? null : String(index))}
                onChange={next => patch({ routes: draft.routes.map((entry, at) => at === index ? { ...next, address: next.address ?? "" } : entry) })}
                onRemove={() => remove(index)} />)}
        </div>
        <div className="intake-fallback">
            <h3>Fallback</h3>
            {draft.fallback
                ? <RouteCard route={draft.fallback} index={null} routes={routes} boards={boards} people={people} open={open === "fallback"} onToggle={() => setOpen(open === "fallback" ? null : "fallback")}
                    onChange={next => { const { address: _address, ...target } = next; patch({ fallback: target }); }} onRemove={() => { patch({ fallback: null }); if (open === "fallback") setOpen(null); }} />
                : <div className="callout"><div>Mail to an address no route names waits under <strong>Unrouted</strong> until you add a route and retry it.</div>
                    <Button type="button" variant="outline" size="sm" onClick={() => { patch({ fallback: blank() }); setOpen("fallback"); }}>Add a fallback route</Button></div>}
        </div>
    </div>;
}
