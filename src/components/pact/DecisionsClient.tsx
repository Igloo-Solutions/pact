"use client";
import { PageHeader } from "./PageHeader";
import { scheduleDecisionRead } from "./decision-read";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LoadingStatus, TableSkeletonRows } from "./Loading";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Check, ChevronDown, FilePlus2, FileText, Plus, RefreshCw, Search, Upload, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Avatar } from "./Avatar";
import { useWorkspace } from "./workspace-data";
import { api, operationKey } from "./api";
import { ContextClient } from "./ContextClient";
import { agreement, decisionSettled, actorName, latestVote, personName, type Member, type People, type Proposal } from "./people";
import { formatDate, proposalStateLabel, taskPriorityLabel } from "@/lib/labels";
import { paramFlag, paramNumber, useViewParams } from "@/lib/view-params";
import { changeSummary } from "@/lib/text-diff";
import { prioritySwatch, statusSwatches, type Swatch } from "@/lib/board-colors";
import { changesFromText } from "@/lib/document-changes";
import { DocumentPreflightReview, useDocumentPreflight } from "./DocumentPreflight";

const PAGE = 100;
const STATES = ["open", "deferred", "draft", "applied", "rejected", "dismissed", "duplicate"] as const;
type State = (typeof STATES)[number];
/** Pending is what a reader wants by default: anything still waiting on people. */
const PENDING: State[] = ["open", "deferred", "draft"];
const stateSwatch = (state: string): Swatch => statusSwatches[{ open: "active", deferred: "review", draft: "backlog", applied: "done" }[state] ?? "canceled"];
const split = (value: string | null) => (value ?? "").split(",").filter(Boolean);

/** Every open question about what the wiki says, as a table like the task board: one row per
 *  decision, saying which document it would change, how much of it moves, where it stands and who has
 *  to agree. The whole row opens the decision. Filters sit on one line and live in the address. */
export function DecisionsClient() {
    const routeParams = useSearchParams();
    const [, setParams] = useViewParams();
    const selected = routeParams.get("id");
    const legacyTab = routeParams.get("tab");
    const search = routeParams.get("q") ?? "", offset = paramNumber(routeParams, "from"), mine = paramFlag(routeParams, "mine");
    const states = split(routeParams.get("state")).filter((s): s is State => (STATES as readonly string[]).includes(s));
    const who = split(routeParams.get("who"));
    const effectiveStates = states.length ? states : PENDING;
    const [items, setItems] = useState<Proposal[]>([]), [error, setError] = useState(""), [loading, setLoading] = useState(true);
    const { members, allAgents: agents, me } = useWorkspace();
    const [proposing, setProposing] = useState(false);
    const people: People = { members, agents };
    // Old links used tabs; the state filter says the same thing.
    useEffect(() => { if (legacyTab) setParams({ tab: null, state: legacyTab === "applied" ? "applied" : null }); }, [legacyTab, setParams]);
    const requestKey = JSON.stringify({ search, offset, states: effectiveStates, who, awaiting: mine ? me?.id : undefined });
    const requestId = useRef(0);
    const load = useCallback(async () => {
        const input = JSON.parse(requestKey) as { search: string; offset: number; states: State[]; who: string[]; awaiting?: string };
        const current = ++requestId.current;
        setLoading(true);
        try {
            const rows = await api<Proposal[]>("context.read", { area: "review", summary: true, history: true, search: input.search, offset: input.offset, limit: PAGE, states: input.states, ...(input.who.length ? { approvers: input.who } : {}), ...(input.awaiting ? { awaiting: input.awaiting } : {}) });
            if (current !== requestId.current) return;
            setItems(rows); setError("");
        } catch (e) { if (current === requestId.current) setError(e instanceof Error ? e.message : "Read failed"); }
        finally { if (current === requestId.current) setLoading(false); }
    }, [requestKey]);
    const previousSearch = useRef(search);
    useEffect(() => {
        const changed = previousSearch.current !== search;
        previousSearch.current = search;
        if (selected) return;
        return scheduleDecisionRead(changed, load, requestId);
    }, [load, selected, search]);
    const canEdit = !!me && me.role !== "reader";
    const setStates = (next: State[]) => setParams({ state: next.join(",") || null, from: null });
    const toggleState = (s: State, on: boolean) => setStates(on ? [...effectiveStates, s] : effectiveStates.filter(v => v !== s));
    const toggleWho = (id: string, on: boolean) => setParams({ who: (on ? [...who, id] : who.filter(v => v !== id)).join(",") || null, from: null });
    const deciders = members.filter(m => !m.disabled || who.includes(m.id));
    const chips: { key: string; label: string; clear: () => void }[] = [];
    if (states.length && states.join() !== PENDING.join()) chips.push({ key: "state", label: `State: ${effectiveStates.map(s => proposalStateLabel(s)).join(", ")}`, clear: () => setStates([]) });
    if (mine) chips.push({ key: "mine", label: "Needs my decision", clear: () => setParams({ mine: null, from: null }) });
    if (who.length) chips.push({ key: "who", label: `Decided by: ${who.map(id => personName(people, id)).join(", ")}`, clear: () => setParams({ who: null, from: null }) });
    if (search) chips.push({ key: "search", label: `Search: ${search}`, clear: () => setParams({ q: null, from: null }) });
    const stateLabel = states.length === 0 ? "Pending" : states.length === 1 ? proposalStateLabel(states[0]) : `${states.length} states`;
    // Every row's size is read once, and each bar is drawn against the largest change on the page.
    const sized = useMemo(() => items.map(p => ({ proposal: p, summary: p.change_summary ?? changeSummary(p.base_body, p.body) })), [items]);
    const biggest = useMemo(() => Math.max(1, ...sized.map(s => s.summary.added + s.summary.removed)), [sized]);

    if (selected) return <main className="pact-page"><ContextClient area="review" embedded /></main>;
    return <main className="pact-page decisions-page">
        <PageHeader title="Decisions" lede="What the team has to agree on before the wiki says it: which document changes, by how much, and who still has to agree. Settled decisions stay as the record." />
        <section className="board-tools" aria-label="Decision filters">
            <div className="board-toolbar-row">
                <label className="board-search"><Search size={14} aria-hidden="true" /><input type="search" placeholder="Search decisions" aria-label="Search decisions" value={search} onChange={e => setParams({ q: e.target.value, from: null })} /></label>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="outline" className={states.length ? "is-active" : undefined}>{stateLabel}<ChevronDown size={14} className="opacity-60" /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent className="min-w-56">
                        <DropdownMenuLabel>State</DropdownMenuLabel>
                        {STATES.map(s => <DropdownMenuCheckboxItem key={s} checked={effectiveStates.includes(s)} onSelect={e => e.preventDefault()} onCheckedChange={on => toggleState(s, on)}><span className="filter-swatch" style={{ background: stateSwatch(s).bg }} aria-hidden="true" />{proposalStateLabel(s)}</DropdownMenuCheckboxItem>)}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={() => setStates([])}>Pending only</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => setStates([...STATES])}>Everything</DropdownMenuItem>
                    </DropdownMenuContent>
                </DropdownMenu>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="outline" className={mine || who.length ? "is-active" : undefined}><Users size={14} />People{who.length ? <span className="filter-count">{who.length}</span> : null}<ChevronDown size={14} className="opacity-60" /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent className="min-w-64">
                        <DropdownMenuLabel>Who decides</DropdownMenuLabel>
                        {me?.id && <DropdownMenuCheckboxItem checked={mine} onSelect={e => e.preventDefault()} onCheckedChange={on => setParams({ mine: on ? 1 : null, from: null })}>Needs my decision</DropdownMenuCheckboxItem>}
                        <DropdownMenuSeparator />
                        {deciders.map(m => <DropdownMenuCheckboxItem key={m.id} checked={who.includes(m.id)} onSelect={e => e.preventDefault()} onCheckedChange={on => toggleWho(m.id, on)}><Avatar person={m} size={20} />{personName(people, m.id)}</DropdownMenuCheckboxItem>)}
                        {who.length > 0 && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => setParams({ who: null, from: null })}><X size={14} />Clear people</DropdownMenuItem></>}
                    </DropdownMenuContent>
                </DropdownMenu>
                <span className="board-toolbar-spacer" />
                <Button variant="outline" size="sm" onClick={() => void load()} aria-label="Refresh" title="Refresh" disabled={loading}><RefreshCw size={14} /></Button>
                {canEdit && <Button variant="outline" size="sm" aria-pressed={proposing} onClick={() => setProposing(!proposing)}><Plus size={14} />Propose a change</Button>}
            </div>
            {chips.length > 0 && <div className="filter-chips" aria-label="Active filters">
                {chips.map(chip => <span key={chip.key} className="filter-chip">{chip.label}<button type="button" aria-label={`Remove ${chip.label}`} onClick={chip.clear}><X size={12} /></button></span>)}
                <Button variant="ghost" size="sm" onClick={() => setParams({ state: null, mine: null, who: null, q: null, from: null })}>Clear all</Button>
            </div>}
        </section>
        {proposing && canEdit && me && <ProposeForm members={members} me={me.id} onDone={async () => { setProposing(false); await load(); }} onError={setError} />}
        <p role="alert">{error}</p>
        {loading && <LoadingStatus label="Loading decisions..." />}
        {!loading && !error && items.length === 0 && <p className="empty-state">{mine ? "Nothing is waiting for your decision." : states.length ? "No decisions match." : "Nothing is waiting to be decided."}</p>}
        {(loading || items.length > 0) && <div className="board-table-wrap change-table-wrap" aria-busy={loading}>
            <table className="task-table change-table">
                <thead><tr>
                    <th className="col-change sticky-title">Change</th>
                    <th className="col-size">Size</th>
                    <th className="col-blocking">Blocking</th>
                    <th className="col-people">Agreement</th>
                    <th className="col-when">Raised</th>
                    <th className="col-state">State</th>
                </tr></thead>
                <tbody>{loading && items.length === 0 && <TableSkeletonRows columns={6} />}{sized.map(({ proposal, summary }) => <ChangeRow key={proposal.id} proposal={proposal} summary={summary} people={people} me={me} biggest={biggest} />)}</tbody>
            </table>
        </div>}
        {(offset > 0 || items.length >= PAGE) && <div className="board-toolbar"><Button variant="outline" disabled={offset === 0} onClick={() => setParams({ from: Math.max(0, offset - PAGE) || null })}>Previous</Button><span>Results {offset + 1} to {offset + items.length}</span><Button variant="outline" disabled={items.length < PAGE} onClick={() => setParams({ from: offset + PAGE })}>Next</Button></div>}
    </main>;
}

/** One change as a row. Clicking anywhere on it opens the change; the buttons inside it stay the
 *  reader's own, and the arrow on the left shows the changed lines without leaving the list. */
function ChangeRow({ proposal: p, summary, people, me, biggest }: {
    proposal: Proposal; summary: ReturnType<typeof changeSummary>; people: People; me?: { id: string; role: string }; biggest: number;
}) {
    const router = useRouter();
    const { named, deciders, approved, objections, allAgreed } = agreement(p);
    const iDecide = !!me && p.state === "open" && p.approvers.includes(me.id);
    const myVote = me ? latestVote(p, me.id) : undefined;
    const href = `/decisions?id=${p.id}`;
    const raiser = people.members.find(m => m.id === (p.proposer ?? "").replace(/^user:/, ""));
    const swatch = stateSwatch(p.state);
    const applied = p.state === "applied" && !!p.application_id;
    const size = summary.added + summary.removed;
    // The bar says at a glance how much of the document moves, against the largest change on the page.
    const width = (n: number) => `${Math.max(n > 0 ? 6 : 0, Math.round((n / biggest) * 100))}%`;
    const stop = (e: React.MouseEvent | React.KeyboardEvent) => e.stopPropagation();
    const tasks = p.tasks ?? [], blockedCount = decisionSettled(p) ? 0 : tasks.filter(t => t.blocking !== false).length;
    return <>
        <tr className={`change-row is-${p.state}`} onClick={() => { if (!window.getSelection()?.toString()) router.push(href); }} aria-label={p.title}>
            <td className="col-change sticky-title">
                {p.decision_key && <span className="decision-key">{p.decision_key}</span>}
                <Link href={href} className="change-title" onClick={stop}>{p.title}</Link>
                <span className="change-where">
                    <span className="change-kind">{summary.isNew ? <><FilePlus2 size={11} aria-hidden="true" />New document</> : <><FileText size={11} aria-hidden="true" />Version {p.base_revision} → {p.base_revision + 1}</>}</span>
                    {p.stale && <span className="change-stale">Rebase needed</span>}
                    {p.category && <span className="change-category">{p.category}</span>}
                    {p.provenance && <span className="change-source" title={p.provenance.originPath}><Upload size={11} aria-hidden="true" />Uploaded update</span>}
                </span>
                <span className="change-peek">{summary.isNew ? summary.firstAdded ?? "No text" : summary.firstAdded ?? summary.firstRemoved ?? "Formatting only"}</span>
            </td>
            <td className="col-size">
                <span className="size-bar" aria-hidden="true">{summary.added > 0 && <span className="size-add" style={{ width: width(summary.added) }} />}{summary.removed > 0 && <span className="size-remove" style={{ width: width(summary.removed) }} />}</span>
                <span className="size-count">{summary.isNew ? `${summary.added} lines` : <><span className="diff-tally-add">+{summary.added}</span> <span className="diff-tally-remove">−{summary.removed}</span></>}</span>
                <span className="sr-only">{size} lines change</span>
            </td>
            <td className="col-blocking" onClick={stop}>
                {tasks.length === 0
                    ? <span className="muted">Nothing waiting</span>
                    : <>
                        <span className="blocking-count">{blockedCount ? `${blockedCount} task${blockedCount === 1 ? "" : "s"} blocked` : "Linked only"}</span>
                        <span className="blocking-keys">{tasks.map(t => {
                            // Colored by how urgent the task is, the same scale the board uses, so the most pressing
                            // work a decision is holding up is the thing you see first.
                            const urgency = prioritySwatch(t.priorityId ?? "normal");
                            const label = taskPriorityLabel(t.priorityId);
                            return <Link key={t.id} href={`/tasks?boardId=${t.board_id}&taskId=${t.id}`} className={t.blocking === false ? "task-chip is-reading" : "task-chip"}
                                style={t.blocking === false ? { ["--chip-fg" as string]: urgency.bg } : { ["--chip-bg" as string]: urgency.bg, ["--chip-fg" as string]: urgency.fg }}
                                title={`${t.title} · ${label} priority · ${personName(people, t.assigneeId)}${t.blocking === false ? " · linked for reading, not blocked" : ""}`} onClick={stop}>{t.task_key}</Link>;
                        })}</span>
                    </>}
            </td>
            <td className="col-people">
                <span className="agreement-count">{applied ? "Agreed by" : named ? (allAgreed ? "All agreed" : `${approved.length} of ${p.approvers.length} agreed`) : deciders.length ? "Suggested deciders" : "No deciders yet"}</span>
                <ul className="decider-stack">{(applied ? (p.application_evidence?.approvers ?? p.approvers) : deciders).map(id => {
                    const m = people.members.find(x => x.id === id), v = applied ? undefined : latestVote(p, id);
                    const status = applied || v?.decision === "approve" ? "approved" : v?.decision === "object" ? "objected" : named ? "waiting" : "suggested";
                    const words = { approved: "approved", objected: "objected", waiting: "has not decided", suggested: "suggested, not yet confirmed" }[status];
                    return <li key={id} className={`is-${status}`} title={`${personName(people, id)} ${words}${v?.reason ? `: ${v.reason}` : ""}`}>
                        {m ? <Avatar person={m} size={22} /> : <span className="avatar-initials avatar-former" aria-hidden="true">?</span>}
                        <span className="sr-only">{personName(people, id)} {words}</span>
                        <span className="change-decider-mark" aria-hidden="true">{status === "approved" ? <Check size={10} /> : status === "objected" ? <X size={10} /> : null}</span>
                    </li>;
                })}</ul>
                {!named && me?.role === "admin" && p.state !== "applied" && <Link href={href} className="change-name-deciders" onClick={stop}>Name the deciders</Link>}
            </td>
            <td className="col-when">
                {/* Who raised it, as a face and a name, and always a date: the day it was raised, plus whatever
                    date matters next. Before this the cell could fall back to the kind and show no date at all. */}
                <span className="raised-by">{raiser ? <Avatar person={raiser} size={20} /> : <span className="avatar-initials avatar-former" aria-hidden="true">?</span>}<span>{actorName(people, p.proposer)}</span></span>
                <span className="change-when">Raised {formatDate(p.created_at)}</span>
                {(applied || p.review_on) && <span className="change-when">{applied ? `Applied ${formatDate(p.applied_at)}` : `Review ${formatDate(p.review_on)}`}</span>}
            </td>
            <td className="col-state">
                <span className="change-pill" style={{ ["--pill-bg" as string]: swatch.bg, ["--pill-fg" as string]: swatch.fg }}>{proposalStateLabel(p.state)}</span>
                {objections.length > 0 && p.state === "open" && <span className="change-objection">Needs revision, {objections.length} objection{objections.length === 1 ? "" : "s"}</span>}
                {/* Deciding happens on the decision itself, where the wording is. The row says whether this
                    reader is waited on; it never takes a vote from someone who has not read the change. */}
                {iDecide && (myVote || !objections.length) && <span className={myVote?.decision === "approve" ? "change-you" : myVote?.decision === "object" ? "change-you is-objected" : "change-you is-waiting"}>{myVote?.decision === "approve" ? <><Check size={13} aria-hidden="true" />You approved</> : myVote?.decision === "object" ? <><X size={13} aria-hidden="true" />You objected</> : "Waiting on you"}</span>}
            </td>
        </tr>
    </>;
}

/** A hand-written proposal. Uploads to an existing document go through the document itself. */
function ProposeForm({ members, me, onDone, onError }: { members: Member[]; me: string; onDone: () => Promise<void>; onError: (message: string) => void }) {
    type Master = { id: string; title: string; slug: string; revision: number; body: string };
    const [title, setTitle] = useState(""), [body, setBody] = useState(""), [sourceId, setSourceId] = useState(""), [recordId, setRecordId] = useState(""), [kind, setKind] = useState("ordinary"), [owner, setOwner] = useState(me), [approvers, setApprovers] = useState<string[]>([]), [nextAction, setNextAction] = useState("Review proposed line edits"), [reviewOn, setReviewOn] = useState(""), [rationale, setRationale] = useState("");
    const [mode,setMode]=useState<"amend"|"new">("amend"),[master,setMaster]=useState<Master|null>(null),[masters,setMasters]=useState<Master[]>([]),[loadingMaster,setLoadingMaster]=useState(false);
    const [newDocumentReason,setNewDocumentReason]=useState(""),[removalReason,setRemovalReason]=useState(""),[comparedRecords,setComparedRecords]=useState<{recordId:string;revision:number}[]>([]);
    const [scope, setScope] = useState(""), [components, setComponents] = useState(""), [editScope, setEditScope] = useState(false), [busy, setBusy] = useState(false);
    const baseRevision=mode==="amend"?master?.revision??0:0;
    const content={documentMode:mode,baseRevision,title,...(mode==="amend"?{recordId:master?.id,changes:changesFromText(master?.body??"",body),...(removalReason.trim()?{removalReason}:{})}:{body,newDocumentReason:newDocumentReason.trim()||undefined,comparedRecords})};
    const review=useDocumentPreflight(content);
    useEffect(()=>{let canceled=false;void(async()=>{try{const all:Master[]=[];let offset=0;for(;;){const page=await api<Master[]>("context.read",{area:"records",summary:true,offset,limit:200});all.push(...page);if(page.length<200)break;offset+=page.length;}if(!canceled)setMasters(all);}catch(error){if(!canceled)onError(error instanceof Error?error.message:"Could not list masters");}})();return()=>{canceled=true;};},[onError]);
    useEffect(()=>{let canceled=false;if(mode!=="amend"||!recordId){setMaster(null);return;}setLoadingMaster(true);setMaster(null);void api<Master[]>("context.read",{area:"records",id:recordId}).then(([record])=>{if(!canceled&&record){setMaster(record);setTitle(record.title);setBody(record.body??"");}}).catch(error=>{if(!canceled)onError(error instanceof Error?error.message:"Could not read the master");}).finally(()=>{if(!canceled)setLoadingMaster(false);});return()=>{canceled=true;};},[mode,recordId,onError]);
    const active = members.filter(m => !m.disabled);
    return <form className="pact-form" aria-label="Propose a change" onSubmit={async e => {
        e.preventDefault();if(!review.current||!review.result?.allowed)return; setBusy(true);
        try { await api("context.propose", { ...content, slug: master&&mode==="amend"?master.slug:title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""), kind, ...(editScope ? { applicability: { scope: scope || null, components: components.split(",").map(s => s.trim()).filter(Boolean) } } : {}), sources: [{ sourceId, revision: 1 }], owner, nextAction, reviewOn: reviewOn || null, approvers, rationale, idempotencyKey: operationKey() }); await onDone(); }
        catch (err) { onError(err instanceof Error ? err.message : "Proposal failed"); }
        finally { setBusy(false); }
    }}>
        <p>Keep one master per subject. Amend it with line edits, or explain the distinct subject of a new document.</p>
        <label>Document choice<select value={mode} onChange={e=>{setMode(e.target.value as "amend"|"new");setTitle("");setBody("");setComparedRecords([]);}}><option value="amend">Amend an existing master</option><option value="new">Create a distinct new document</option></select></label>
        {mode==="amend"?<><label>Master document<select required value={recordId} onChange={e=>setRecordId(e.target.value)}><option value="">Choose the master</option>{masters.map(record=><option key={record.id} value={record.id}>{record.title} · revision {record.revision}</option>)}</select></label>{loadingMaster?<LoadingStatus label="Loading master document..."/>:master&&<p><a href={`/knowledge?id=${master.id}&revision=${master.revision}`}>{master.title}</a> · baseline revision {master.revision}</p>}</>:<><label>Document title<input value={title} required onChange={e => setTitle(e.target.value)} /></label><label>Why this is a distinct subject<textarea required rows={3} value={newDocumentReason} onChange={e=>setNewDocumentReason(e.target.value)}/></label></>}
        <label>Review type<select value={kind} onChange={e => setKind(e.target.value)}><option value="ordinary">Ordinary proposal</option><option value="conflict">Confirmed conflict</option></select></label>
        <label>Source ID the wording is based on<input required value={sourceId} onChange={e => setSourceId(e.target.value)} /></label>
        <label>Why this change<textarea required rows={3} value={rationale} onChange={e => setRationale(e.target.value)} placeholder="What the source says, what the document says now, and why the new wording follows" /></label>
        <label>{mode==="amend"?"Edit the master document":"First complete document text"}<textarea required rows={16} disabled={loadingMaster||mode==="amend"&&!master} value={body} onChange={e => setBody(e.target.value)} /></label>
        <DocumentPreflightReview review={review} baseline={mode==="amend"?master?.body??"":null} comparedRecords={comparedRecords} onCompare={(id,revision,checked,reference)=>setComparedRecords(previous=>[...previous.filter(ref=>ref.recordId!==id),...(checked?[reference??{recordId:id,revision}]:[])])} removalReason={removalReason} onRemovalReason={setRemovalReason}/>
        <fieldset><legend>Requirement applicability</legend><label><input type="checkbox" checked={editScope} onChange={e => setEditScope(e.target.checked)} />Set scope and components in this proposal</label><p>Otherwise retain the approved applicability. Reviewers approve these fields with the wording.</p>{editScope && <><label>Scope<select value={scope} onChange={e => setScope(e.target.value)}><option value="">All scopes</option><option value="prototype">Prototype</option><option value="production">Production</option></select></label><label>Components<input value={components} onChange={e => setComponents(e.target.value)} placeholder="Comma-separated names" /></label></>}</fieldset>
        <label>Facilitator<select value={owner} onChange={e => setOwner(e.target.value)}>{active.map(m => <option key={m.id} value={m.id}>{m.email}</option>)}</select></label>
        <fieldset><legend>Required approvers</legend>{active.map(m => <label key={m.id}><input type="checkbox" checked={approvers.includes(m.id)} onChange={e => setApprovers(e.target.checked ? [...approvers, m.id] : approvers.filter(id => id !== m.id))} />{m.email}</label>)}</fieldset>
        <label>Next action<input value={nextAction} required onChange={e => setNextAction(e.target.value)} /></label>
        <label>Review date<input type="date" value={reviewOn} onChange={e => setReviewOn(e.target.value)} /></label>
        <Button variant="outline" disabled={busy||!review.current||!review.result?.allowed}>Create proposal</Button>
    </form>;
}
