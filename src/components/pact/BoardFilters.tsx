"use client";
import { personalView } from "@/lib/task-query";
import { useState } from "react";
import { ArrowDownUp, Bookmark, CalendarClock, Check, ChevronDown, Columns3, Flag, Layers, MoreHorizontal, Search, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { TaskQuery } from "@/modules/tasks/contracts";
import type { Swatch } from "@/lib/board-colors";
import { Avatar, personName } from "./Avatar";

export type FilterColumn = { id: string; label: string; type: string; hidden: boolean; width: number; options?: { id: string; label: string }[]; colors?: Record<string, Swatch> };
export type FilterPerson = { id: string; email: string; handle?: string | null; displayName?: string | null; avatar?: string | null; disabled: boolean; kind?: "person" | "agent" };
type Rule = TaskQuery["filters"][number];
const dueViews: { id: TaskQuery["view"]; label: string }[] = [{ id: "all", label: "Any time" }, { id: "week", label: "Due this week" }, { id: "overdue", label: "Overdue" }, { id: "review", label: "Review due" }];

function selectedFor(query: TaskQuery, field: string): string[] { const rule = query.filters.find(f => f.field === field && f.op === "in"); return Array.isArray(rule?.value) ? rule.value.map(String) : []; }
function withSelection(query: TaskQuery, field: string, values: string[]): TaskQuery {
    const others = query.filters.filter(f => !(f.field === field && f.op === "in"));
    return { ...query, filters: values.length ? [...others, { field, op: "in", value: values } as Rule] : others };
}

/** One dropdown per option column: a checkbox list, colored where the column has colors, that filters as you tick. */
function ChoiceFilter({ column, query, setQuery, icon }: { column: FilterColumn; query: TaskQuery; setQuery: (q: TaskQuery) => void; icon?: React.ReactNode }) {
    const selected = selectedFor(query, column.id);
    const toggle = (id: string, on: boolean) => setQuery(withSelection(query, column.id, on ? [...selected, id] : selected.filter(v => v !== id)));
    return <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" className={selected.length ? "is-active" : undefined}>{icon}{column.label}{selected.length ? <span className="filter-count">{selected.length}</span> : null}<ChevronDown size={14} className="opacity-60" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent className="min-w-56">
            <DropdownMenuLabel>{column.label}</DropdownMenuLabel>
            {(column.options ?? []).map(o => { const s = column.colors?.[o.id]; return <DropdownMenuCheckboxItem key={o.id} checked={selected.includes(o.id)} onSelect={e => e.preventDefault()} onCheckedChange={on => toggle(o.id, on)}>{s && <span className="filter-swatch" style={{ background: s.bg }} aria-hidden="true" />}{o.label}</DropdownMenuCheckboxItem>; })}
            {selected.length > 0 && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setQuery(withSelection(query, column.id, []))}><X size={14} />Clear {column.label.toLowerCase()}</DropdownMenuItem></>}
        </DropdownMenuContent>
    </DropdownMenu>;
}

/** Milestones narrow the board by key, or to work in none ("No milestone" is the empty rule). A subtask counts in its parent's. */
function MilestoneFilter({ milestones, query, setQuery }: { milestones: { id: string; key: string; title: string; status: string }[]; query: TaskQuery; setQuery: (q: TaskQuery) => void }) {
    const selected = selectedFor(query, "milestone"), none = query.filters.some(f => f.field === "milestone" && f.op === "empty");
    const others = query.filters.filter(f => f.field !== "milestone");
    const pick = (keys: string[], empty: boolean) => setQuery({ ...query, filters: empty ? [...others, { field: "milestone", op: "empty" } as Rule] : keys.length ? [...others, { field: "milestone", op: "in", value: keys } as Rule] : others });
    const shown = milestones.filter(m => m.status === "planned" || m.status === "active" || selected.includes(m.key));
    return <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" className={selected.length || none ? "is-active" : undefined}><Flag size={14} />Milestone{selected.length || none ? <span className="filter-count">{none ? 1 : selected.length}</span> : null}<ChevronDown size={14} className="opacity-60" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent className="min-w-64">
            <DropdownMenuLabel>Milestone</DropdownMenuLabel>
            <DropdownMenuCheckboxItem checked={none} onSelect={e => e.preventDefault()} onCheckedChange={on => pick([], on)}>No milestone</DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            {shown.map(m => <DropdownMenuCheckboxItem key={m.id} checked={selected.includes(m.key)} onSelect={e => e.preventDefault()} onCheckedChange={on => pick(on ? [...selected, m.key] : selected.filter(k => k !== m.key), false)}>{m.key} · {m.title}{m.status !== "planned" && m.status !== "active" ? <span className="muted"> {m.status}</span> : null}</DropdownMenuCheckboxItem>)}
            {shown.length === 0 && <p className="muted milestone-filter-empty">No planned or active milestones.</p>}
            {(selected.length > 0 || none) && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => pick([], false)}><X size={14} />Clear milestone</DropdownMenuItem></>}
        </DropdownMenuContent>
    </DropdownMenu>;
}

/** Board toolbar on one row: search, people, status, priority, type, due, custom choice fields, sort, group, columns and views. */
export function BoardFilters({ previewLabel, onPersonalView, columns, milestones = [], people, meId, query, setQuery, setColumns, views, activeView, onSelectView, onSaveView, canSave, onReload, onExport, loading }: {
    previewLabel?: string; onPersonalView: (view: "my" | "my-open" | "available", id?: string) => void;
    columns: FilterColumn[]; milestones?: { id: string; key: string; title: string; status: string }[]; people: FilterPerson[]; meId?: string; query: TaskQuery; setQuery: (q: TaskQuery) => void; setColumns: (c: FilterColumn[]) => void;
    views: { id: string; name: string }[]; activeView?: string; onSelectView: (id: string) => void; onSaveView: (name: string) => Promise<void>; canSave: boolean; onReload: () => void; onExport: () => void; loading: boolean;
}) {
    const [viewName, setViewName] = useState("");
    const selectedPeople = selectedFor(query, "assigneeId");
    const unassigned = query.view === "unassigned", myOpen = query.view === "my-open";
    const togglePerson = (id: string, on: boolean) => setQuery({ ...withSelection(query, "assigneeId", on ? [...selectedPeople, id] : selectedPeople.filter(v => v !== id)), view: query.view === "unassigned" || query.view === "available" || myOpen || query.view === "my" ? "all" : query.view });
    const activePeople = people.filter(p => !p.disabled || selectedPeople.includes(p.id));
    const me = people.find(p => p.id === meId);
    const choiceColumns = columns.filter(c => c.options?.length && c.id !== "assigneeId" && (c.type === "select" || c.type === "single-select" || c.type === "creator"));
    const core = ["statusId", "priorityId", "type"];
    const chips: { key: string; label: string; clear: () => void }[] = [];
    for (const c of columns) { const sel = selectedFor(query, c.id); if (!sel.length) continue; const names = sel.map(v => c.id === "assigneeId" ? (people.find(p => p.id === v) ? personName(people.find(p => p.id === v)!) : v) : c.options?.find(o => o.id === v)?.label ?? v); chips.push({ key: c.id, label: `${c.label}: ${names.join(", ")}`, clear: () => setQuery(withSelection(query, c.id, [])) }); }
    if (query.filters.some(f => f.field === "milestone" && f.op === "empty")) chips.push({ key: "milestone-none", label: "Milestone: none", clear: () => setQuery({ ...query, filters: query.filters.filter(f => f.field !== "milestone") }) });
    if (query.view !== "all") chips.push({ key: "view", label: previewLabel ?? (query.view === "unassigned" ? "Unassigned" : query.view === "available" ? "Available to me" : query.view === "my-open" ? "My open work" : query.view === "my" ? "My work" : dueViews.find(v => v.id === query.view)?.label ?? query.view), clear: () => setQuery({ ...query, view: "all" }) });
    if (query.search) chips.push({ key: "search", label: `Search: ${query.search}`, clear: () => setQuery({ ...query, search: "" }) });
    const sortColumn = columns.find(c => c.id === query.sorts[0]?.field);
    return <section className="board-tools" aria-label="Board tools">
        <div className="board-toolbar-row">
            <label className="board-search"><Search size={14} aria-hidden="true" /><input type="search" placeholder="Search tasks" aria-label="Search tasks" value={query.search} onChange={e => setQuery({ ...query, search: e.target.value })} /></label>
            {/* On a phone the controls scroll sideways in one line; elsewhere this wrapper has no box of its own. */}
            <div className="board-filter-strip">
            <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="outline" className={selectedPeople.length || unassigned || personalView(query.view) ? "is-active" : undefined}><Users size={14} />People{selectedPeople.length ? <span className="filter-count">{selectedPeople.length}</span> : null}<ChevronDown size={14} className="opacity-60" /></Button></DropdownMenuTrigger>
                <DropdownMenuContent className="min-w-64">
                    <DropdownMenuLabel>Assigned to</DropdownMenuLabel>
                    {me && <>
                        <DropdownMenuCheckboxItem checked={!previewLabel && query.view === "available"} onCheckedChange={on => on ? onPersonalView("available") : setQuery({ ...query, view: "all" })}>Available to me</DropdownMenuCheckboxItem>
                        <DropdownMenuCheckboxItem checked={!previewLabel && myOpen} onCheckedChange={on => on ? onPersonalView("my-open") : setQuery({ ...query, view: "all" })}><Avatar person={me} size={20} />My open work<span className="muted"> not done</span></DropdownMenuCheckboxItem>
                        <DropdownMenuCheckboxItem checked={!previewLabel && query.view === "my"} onCheckedChange={on => on ? onPersonalView("my") : setQuery({ ...query, view: "all" })}><Avatar person={me} size={20} />My work</DropdownMenuCheckboxItem>
                    </>}
                    <DropdownMenuCheckboxItem checked={unassigned} onSelect={e => e.preventDefault()} onCheckedChange={on => setQuery({ ...withSelection(query, "assigneeId", []), view: on ? "unassigned" : "all" })}>Unassigned</DropdownMenuCheckboxItem>
                    <DropdownMenuSeparator />
                    {activePeople.filter(p => p.id !== meId).map(p => <div key={p.id} className="flex items-center justify-between gap-2"><DropdownMenuCheckboxItem className="flex-1" checked={selectedPeople.includes(p.id)} onSelect={e => e.preventDefault()} onCheckedChange={on => togglePerson(p.id, on)}><Avatar person={p} size={20} />{personName(p)}{p.kind === "agent" && <span className="muted"> agent</span>}</DropdownMenuCheckboxItem>
                        {!p.disabled && <DropdownMenuItem className="text-xs text-muted-foreground" aria-label={`See their open work: ${personName(p)}`} onSelect={() => onPersonalView("my-open", p.id)}>See their open work</DropdownMenuItem>}
                    </div>)}
                    {selectedPeople.length > 0 && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setQuery(withSelection(query, "assigneeId", []))}><X size={14} />Clear people</DropdownMenuItem></>}
                </DropdownMenuContent>
            </DropdownMenu>
            {core.map(id => columns.find(c => c.id === id)).filter((c): c is FilterColumn => !!c).map(c => <ChoiceFilter key={c.id} column={c} query={query} setQuery={setQuery} />)}
            <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="outline" className={["week", "overdue", "review"].includes(query.view) ? "is-active" : undefined}><CalendarClock size={14} />{dueViews.find(v => v.id === query.view)?.label ?? "Due"}<ChevronDown size={14} className="opacity-60" /></Button></DropdownMenuTrigger>
                <DropdownMenuContent><DropdownMenuLabel>Due</DropdownMenuLabel><DropdownMenuRadioGroup value={["week", "overdue", "review"].includes(query.view) ? query.view : "all"} onValueChange={v => setQuery({ ...query, view: v as TaskQuery["view"] })}>{dueViews.map(v => <DropdownMenuRadioItem key={v.id} value={v.id}>{v.label}</DropdownMenuRadioItem>)}</DropdownMenuRadioGroup></DropdownMenuContent>
            </DropdownMenu>
            <MilestoneFilter milestones={milestones} query={query} setQuery={setQuery} />
            {choiceColumns.filter(c => !core.includes(c.id)).map(c => <ChoiceFilter key={c.id} column={c} query={query} setQuery={setQuery} />)}
            <span className="board-toolbar-spacer" />
            <Select value={query.sorts[0]?.field ?? "none"} onValueChange={v => setQuery({ ...query, sorts: v === "none" ? [] : [{ field: v, direction: query.sorts[0]?.direction ?? "asc" }] })}>
                <SelectTrigger aria-label="Sort by" size="sm"><ArrowDownUp size={14} /><SelectValue placeholder="Sort" /></SelectTrigger>
                <SelectContent><SelectItem value="none">Sort</SelectItem>{columns.filter(c => c.type !== "relation").map(c => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}</SelectContent>
            </Select>
            {sortColumn && <Button variant="outline" size="sm" aria-label="Toggle sort direction" onClick={() => setQuery({ ...query, sorts: [{ field: sortColumn.id, direction: query.sorts[0].direction === "asc" ? "desc" : "asc" }] })}>{query.sorts[0].direction === "asc" ? "↑" : "↓"}</Button>}
            <Select value={query.group ?? "none"} onValueChange={v => setQuery({ ...query, group: v === "none" ? null : v })}>
                <SelectTrigger aria-label="Group by" size="sm"><Layers size={14} /><SelectValue placeholder="Group" /></SelectTrigger>
                <SelectContent><SelectItem value="none">Group</SelectItem>{columns.filter(c => ["statusId", "type", "assigneeId", "createdBy"].includes(c.id) || c.type === "single-select").map(c => <SelectItem key={c.id} value={c.id}>{c.label}</SelectItem>)}</SelectContent>
            </Select>
            <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="outline" size="sm" aria-label="Columns" title="Columns"><Columns3 size={15} /></Button></DropdownMenuTrigger>
                <DropdownMenuContent><DropdownMenuLabel>Show columns</DropdownMenuLabel>{columns.map(c => <DropdownMenuCheckboxItem key={c.id} checked={!c.hidden} disabled={c.id === "title" || c.id === "key"} onSelect={e => e.preventDefault()} onCheckedChange={on => setColumns(columns.map(v => v.id === c.id ? { ...v, hidden: !on } : v))}>{c.label}</DropdownMenuCheckboxItem>)}<DropdownMenuSeparator /><DropdownMenuCheckboxItem checked={query.archived} onSelect={e => e.preventDefault()} onCheckedChange={on => setQuery({ ...query, archived: on })}>Archived tasks</DropdownMenuCheckboxItem></DropdownMenuContent>
            </DropdownMenu>
            <Popover>
                <PopoverTrigger asChild><Button variant="outline" size="sm" aria-label="Views" title={views.find(v => v.id === activeView)?.name ?? "Shared views"} className={activeView && views.some(v => v.id === activeView) ? "is-active" : undefined}><Bookmark size={15} /></Button></PopoverTrigger>
                <PopoverContent className="w-72" align="end">
                    <p className="ui-popover-title">Shared views</p>
                    {views.length === 0 && <p className="muted">No shared views yet. Set up filters, then save them here.</p>}
                    <ul className="view-list">{views.map(v => <li key={v.id}><button type="button" className={v.id === activeView ? "is-active" : undefined} onClick={() => onSelectView(v.id)}>{v.id === activeView && <Check size={12} />}{v.name}</button></li>)}</ul>
                    <form className="view-save" onSubmit={async e => { e.preventDefault(); if (!viewName.trim()) return; await onSaveView(viewName.trim()); setViewName(""); }}><input aria-label="Shared view name" placeholder="Save current setup as…" value={viewName} onChange={e => setViewName(e.target.value)} /><Button variant="outline" size="sm" disabled={!canSave || !viewName.trim()}>Save</Button></form>
                </PopoverContent>
            </Popover>
            <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="outline" size="sm" aria-label="More actions" title="More actions"><MoreHorizontal size={15} /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end"><DropdownMenuItem disabled={loading} onSelect={onReload}>Reload</DropdownMenuItem><DropdownMenuItem disabled={!!previewLabel} onSelect={onExport}>Export CSV</DropdownMenuItem></DropdownMenuContent>
            </DropdownMenu>
            </div>
        </div>
        {chips.length > 0 && <div className="filter-chips" aria-label="Active filters">
            {chips.map(chip => <span key={chip.key} className="filter-chip">{chip.label}<button type="button" aria-label={`Remove ${chip.label}`} onClick={chip.clear}><X size={12} /></button></span>)}
            <Button variant="ghost" size="sm" onClick={() => setQuery({ ...query, filters: [], search: "", view: "all" })}>Clear all</Button>
        </div>}
    </section>;
}
