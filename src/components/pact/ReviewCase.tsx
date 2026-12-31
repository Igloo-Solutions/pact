"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Avatar } from "./Avatar";
import { api, operationKey, SaveError } from "./api";
import { ChangeDiff, DIFF_VIEWS, type DiffView } from "./ChangeDiff";
import { QueueDecisionTask } from "./QueueDecisionTask";
import { agreement, decisionSettled, latestVote, personName, actorName, type Member, type People, type Proposal } from "./people";
import { formatDate, proposalKindLabel, proposalStateLabel, taskStatusLabel } from "@/lib/labels";
import { paramOne, useViewParams } from "@/lib/view-params";
import { buildDiff, mergeSelected } from "@/lib/text-diff";
import { renderMarkdown } from "@/lib/markdown-html";
import { statusSwatches, type Swatch } from "@/lib/board-colors";
import type { Board } from "@/modules/tasks/service";
import { changesFromText, applyDocumentChanges } from "@/lib/document-changes";
import { DocumentFindings, DocumentPreflightReview, useDocumentPreflight } from "./DocumentPreflight";
import { RenewComparisons } from "./RenewComparisons";
import { AgentDecisionReview } from "./AgentDecisionReview";
import type { ComparedRecord } from "@/lib/document-comparisons";

const stateSwatch = (state: string): Swatch => statusSwatches[{ open: "active", deferred: "review", draft: "backlog", applied: "done" }[state] ?? "canceled"];

/** One change, in full: what it would do to the document, who has to agree, and what this reader can
 *  do about it. The wording is shown as the document it becomes, not as its markdown source. */
export function ReviewCase({ proposal: p, members, people, me, act, reload }: {
    proposal: Proposal; members: Member[]; people: People; me?: { id: string; role: string }; act: (op: string, input: unknown) => Promise<void>; reload: () => Promise<void>;
}) {
    const routeParams = useSearchParams();
    const [, setParams] = useViewParams();
    const view = paramOne<DiffView>(routeParams, "diff", DIFF_VIEWS, "unified");
    const diff = useMemo(() => buildDiff(p.base_body, p.body), [p.base_body, p.body]);
    const [picking, setPicking] = useState(false);
    const [selected, setSelected] = useState<ReadonlySet<number>>(() => new Set(diff.hunks.map(h => h.index)));
    // A new wording means new changes; start again from all of them selected.
    useEffect(() => { setSelected(new Set(diff.hunks.map(h => h.index))); setPicking(false); }, [diff]);
    const facilitates = !!me && (me.id === p.owner || me.role === "admin");
    const canRevise = facilitates && ["admin", "editor", "contributor"].includes(me!.role) && ["draft", "open"].includes(p.state);
    const canPick = canRevise && p.state === "open" && !p.stale && p.preflight?.allowed!==false && diff.hunks.length > 1;
    const [renewing, setRenewing] = useState(false);
    const [rewrite, setRewrite] = useState<{ proposalId: string; revision: number; request: number; references: ComparedRecord[] }>();
    const activeRewrite = rewrite?.proposalId === p.id && rewrite.revision === p.revision ? rewrite : undefined;
    const comparisonWarnings = p.preflight?.findings.some(finding => ["stale-comparison", "compare-related-masters"].includes(finding.code));
    const swatch = stateSwatch(p.state);
    const applied = p.state === "applied";
    return <article className="review-case">
        <header className="review-head">
            <div className="review-head-line">
                {p.decision_key && <span className="decision-key">{p.decision_key}</span>}
                <span className="change-pill" style={{ ["--pill-bg" as string]: swatch.bg, ["--pill-fg" as string]: swatch.fg }}>{proposalStateLabel(p.state)}</span>
                <span className="review-kind">{p.provenance ? "Uploaded update" : proposalKindLabel(p.kind)}</span>
                {p.category && <span className="review-kind">{p.category}</span>}
            </div>
            {p.stale && <p className="review-stale" role="status">The document has moved on to version {p.record_revision} since this was written, so it cannot be agreed as it stands. Its facilitator rebases it onto the current version, and approvals given before that are void.</p>}
            <h2>{p.title}</h2>
            <p className="review-target">
                {p.base_revision ? <>Amends <Link href={`/knowledge?id=${p.record_id}&revision=${p.base_revision}`}>{p.title}</Link> at baseline revision {p.base_revision}{applied ? ` · applied as version ${p.applied_revision}` : ` · would become version ${p.base_revision + 1}`}</> : <>Proposed new document.</>}
            </p>
            <dl className="review-facts">
                <div><dt>Raised by</dt><dd>{actorName(people, p.proposer)}</dd></div>
                <div><dt>Facilitator</dt><dd>{personName(people, p.owner)}</dd></div>
                <div><dt>Next action</dt><dd>{p.next_action}</dd></div>
                <div><dt>Review on</dt><dd>{p.review_on ? formatDate(p.review_on) : "Not scheduled"}</dd></div>
                {p.provenance && <div><dt>From</dt><dd>{p.provenance.originPath}</dd></div>}
            </dl>
        </header>
        {p.preflight&&!p.preflight.allowed&&<div className="review-stale" role="alert">
            <p>{comparisonWarnings ? p.prepared_review?.ready ? "Prepared comparison evidence is ready to save." : "Prepare a review brief before approval." : "This decision needs correction before approval."}</p>
            {comparisonWarnings && <p>{p.prepared_review?.ready ? "Read the recommendation below, then choose Use prepared review to save its comparison evidence before human approval." : "Ask your agent to explain the proposal and recommend how it fits with related documents. Shared title words alone do not establish a contradiction."}</p>}
            <DocumentFindings findings={p.preflight.findings.filter(finding => finding.blocking && !finding.comparison)}/>
            {comparisonWarnings && !canRevise && <p>The facilitator, {personName(people, p.owner)}, or an administrator saves the prepared comparison evidence before human approval.</p>}
        </div>}
        {(["draft", "open"].includes(p.state) || p.prepared_review) && <AgentDecisionReview key={`${p.id}:${p.revision}`} proposal={p} people={people} reload={reload} canRevise={canRevise}
            onNeedsChanges={references => setRewrite(previous => ({ proposalId: p.id, revision: p.revision, request: (previous?.request ?? 0) + 1, references }))}/>}
        {comparisonWarnings && <details className="review-detail manual-document-review"><summary>Review documents yourself</summary>
            <p>Read and compare each related document here if you prefer to prepare this review yourself.</p>
            <details className="review-detail"><summary>Documents needing attention</summary><DocumentFindings findings={p.preflight!.findings.filter(finding => finding.blocking && finding.comparison)}/></details>
            {canRevise && !p.base_revision && <Button type="button" variant="outline" size="sm" aria-expanded={renewing} onClick={() => setRenewing(!renewing)}>Review document changes</Button>}
            {renewing && canRevise && !p.base_revision && <RenewComparisons key={`${p.id}:${p.revision}`} proposal={p} reload={reload} onDone={() => setRenewing(false)} onNeedsChanges={references => { setRewrite(previous => ({ proposalId: p.id, revision: p.revision, request: (previous?.request ?? 0) + 1, references })); setRenewing(false); }}/>}
        </details>}
        {p.document_justification?.newDocumentReason&&<p>Why a distinct document: {p.document_justification.newDocumentReason}</p>}
        {p.document_justification?.removalReason&&<p>Why these removals: {p.document_justification.removalReason}</p>}
        <BlockedWork proposal={p} people={people} />
        <section className="review-why" aria-labelledby={`why-${p.id}`}>
            <h3 id={`why-${p.id}`}>Why this change</h3>
            {p.rationale ? <div className="wiki-prose review-why-body" dangerouslySetInnerHTML={{ __html: renderMarkdown(p.rationale) }} /> : <p className="review-why-missing">No reason was recorded when this was raised.</p>}
        </section>
        <Agreement proposal={p} people={people} me={me} act={act} />
        <div className="review-diff">
            {canPick && <div className="pick-bar">
                <Button variant="outline" size="sm" aria-pressed={picking} onClick={() => setPicking(!picking)}><ListChecks size={14} />{picking ? "Take the whole change" : "Accept only some of it"}</Button>
                {picking
                    ? <p>Tick the changes to keep. What you leave out stays as the document reads today.</p>
                    : <p>Agreement is on the whole wording. To keep part of it, choose the changes and send a revised wording back for agreement.</p>}
            </div>}
            <ChangeDiff diff={diff} after={p.body} view={view} onView={next => setParams({ diff: next === "unified" ? null : next })}
                selected={picking ? selected : undefined} onSelect={picking ? (hunk, on) => setSelected(prev => { const next = new Set(prev); if (on) next.add(hunk); else next.delete(hunk); return next; }) : undefined} />
            {picking && <PartialAccept proposal={p} diff={diff} selected={selected} act={act} onDone={() => setPicking(false)} />}
            <details className="review-detail"><summary>Complete resulting document</summary><div className="wiki-prose" dangerouslySetInnerHTML={{__html:renderMarkdown(p.body)}}/></details>
        </div>
        <section className="review-more">
            {applied && <div className="review-applied">
                <p><Link href={`/knowledge?id=${p.record_id}&revision=${p.applied_revision}`}>Read the approved wording</Link> · applied {formatDate(p.applied_at, true)} as version {p.applied_revision}</p>
                {me?.role !== "reader" && p.application_id && <QueueDecisionTask change={{ id: p.application_id, record_id: p.record_id, revision: p.applied_revision ?? p.base_revision + 1, created_at: p.applied_at ?? "", title: p.title }} />}
                <details className="review-detail"><summary>Technical reference</summary><p>Decision receipt <code>{p.application_id}</code></p></details>
            </div>}
            <p className="review-links"><Link href={`/knowledge?id=${p.record_id}`}>Open the document</Link> · <Link href={`/explore?kind=record&id=${p.record_id}${p.base_revision ? `&revision=${p.base_revision}` : ""}`}>Inspect affected tasks and evidence</Link></p>
            {(p.tasks?.length ?? 0) > 0 && <p className="change-tasks">{p.tasks!.map(t => <Link key={t.id} href={`/tasks?boardId=${t.board_id}&taskId=${t.id}`} title={t.title}>{t.task_key} · {personName(people, t.assigneeId)}{t.statusId === "waiting-on-decision" ? " · waiting on this decision" : ""}</Link>)}</p>}
            {(p.applicability?.scope || p.applicability?.components.length || p.base_applicability?.scope || p.base_applicability?.components.length) ? <details className="review-detail"><summary>Where this applies</summary>
                <p>Approved today: {p.base_applicability?.scope ?? "all scopes"} · {p.base_applicability?.components.join(", ") || "no components"}</p>
                <p>Proposed: {p.applicability?.scope ?? "all scopes"} · {p.applicability?.components.join(", ") || "no components"}</p>
            </details> : null}
            {p.state !== "applied" && me?.role !== "reader" && <TrackAsTask proposal={p} people={people} reload={reload} />}
            {p.state !== "applied" && me?.role === "admin" && <TriageForm proposal={p} members={members} act={act} />}
            {canRevise && <ReviseOrClose key={p.revision} proposal={p} act={act} rewriteRequest={activeRewrite?.request ?? 0} reviewedReferences={activeRewrite?.references} />}
            {p.votes.length > 0 && <details className="review-detail"><summary>Every response, including earlier wordings</summary>
                <ul className="vote-history">{p.votes.map(v => <li key={v.id}><Avatar person={members.find(m => m.id === v.user_id) ?? { id: v.user_id }} size={20} /><span>{personName(people, v.user_id)}{v.key_id ? ` via ${v.agent_id ? actorName(people, `agent:${v.agent_id}`) : "MCP key"}` : ""}</span><span className={`vote-chip is-${v.decision}`}>{v.decision === "approve" ? "Approved" : "Objected"}</span><span className="vote-when">wording {v.revision}{v.created_at ? ` · ${formatDate(v.created_at, true)}` : ""}</span>{v.reason && <q>{v.reason}</q>}</li>)}</ul>
            </details>}
        </section>
    </article>;
}

/** Who has to agree, what each of them has said, and the one button this reader owns. Nobody should
 *  have to read a list of names to work out whether it is their turn. */
function Agreement({ proposal: p, people, me, act }: { proposal: Proposal; people: People; me?: { id: string; role: string }; act: (op: string, input: unknown) => Promise<void> }) {
    const { named, deciders, approved, objections, allAgreed } = agreement(p);
    const [objecting, setObjecting] = useState(false), [reason, setReason] = useState(""), [note, setNote] = useState(""), [noting, setNoting] = useState(false), [busy, setBusy] = useState(false);
    const applied = p.state === "applied";
    const mine = !!me && p.approvers.includes(me.id), myVote = me ? latestVote(p, me.id) : undefined;
    // Agreement applies itself, so a fully agreed case that is still open was agreed before that was
    // true. The button stays for those, and for nothing else.
    const canApply = allAgreed && p.state === "open" && !!me && me.role !== "reader";
    // Whether this reader's approval is the one the document is waiting for.
    const lastWord = mine && !applied && p.state === "open" && myVote?.decision !== "approve" && !p.stale
        && p.approvers.every(id => id === me!.id || latestVote(p, id)?.decision === "approve");
    const vote = async (decision: "approve" | "object") => {
        setBusy(true);
        try { await act("context.vote", { proposalId: p.id, revision: p.revision, policyRevision: p.policy_revision, baseRevision: p.base_revision, decision, reason: decision === "object" ? reason : note, idempotencyKey: operationKey() }); setObjecting(false); setReason(""); setNote(""); setNoting(false); }
        finally { setBusy(false); }
    };
    const status = applied ? "This wording was agreed and applied." : !named ? "Nobody has been named to decide this yet. An administrator confirms who has to agree."
        : allAgreed ? "Everyone named has agreed. This one was raised before agreement applied itself, so it still has to be applied to the document."
            : `${approved.length} of ${p.approvers.length} agreed. The last agreement applies this wording to the document.`;
    const shown = applied ? (p.application_evidence?.approvers ?? p.approvers) : deciders;
    return <section className="agreement" aria-label="Who has to agree">
        <header>
            <h3>Agreement</h3>
            {named && !applied && <span className="agreement-progress" aria-hidden="true"><span style={{ width: `${(approved.length / p.approvers.length) * 100}%` }} /></span>}
            <p>{status}</p>
        </header>
        {objections.length > 0 && !applied && <p role="alert" className="agreement-objection">{objections.length} objection{objections.length === 1 ? "" : "s"} on this wording. The wording has to change before it can be applied.</p>}
        <ul className="agreement-list">{shown.map(id => {
            const member = people.members.find(m => m.id === id);
            const v = applied ? undefined : latestVote(p, id);
            const state = applied || v?.decision === "approve" ? "approved" : v?.decision === "object" ? "objected" : named ? "waiting" : "suggested";
            const isMe = me?.id === id;
            return <li key={id} className={`is-${state}${isMe ? " is-me" : ""}`}>
                {member ? <Avatar person={member} size={28} /> : <span className="avatar-initials avatar-former" aria-hidden="true">?</span>}
                <span className="agreement-who"><strong>{personName(people, id)}{isMe ? " (you)" : ""}</strong>{v?.reason && <q>{v.reason}</q>}</span>
                <span className={`vote-chip is-${state}`}>{{ approved: "Approved", objected: "Objected", waiting: "Waiting", suggested: "Suggested" }[state]}</span>
                {isMe && !applied && p.state === "open" && <span className="agreement-mine">
                    {myVote?.decision !== "approve" && <Button size="sm" disabled={busy||p.stale||p.preflight?.allowed===false} onClick={() => void vote("approve")}>{myVote?.decision === "object" ? "Approve after all" : "I approve"}</Button>}
                    {myVote?.decision !== "object" && <Button variant="outline" size="sm" disabled={busy} onClick={() => setObjecting(!objecting)}>Object</Button>}
                    {myVote?.decision !== "approve" && !noting && <button type="button" className="link-button" onClick={() => setNoting(true)}>Add a note</button>}
                </span>}
            </li>;
        })}</ul>
        {lastWord && <p className="agreement-hint">Yours is the last agreement this needs. Approving writes this wording to the document as version {p.base_revision + 1}.</p>}
        {mine && noting && !objecting && <label className="agreement-note">A note to record with your approval<textarea rows={2} value={note} onChange={e => setNote(e.target.value)} /></label>}
        {mine && objecting && <form className="agreement-object" onSubmit={e => { e.preventDefault(); void vote("object"); }}>
            <label>Why this wording should not go in<textarea required rows={3} value={reason} onChange={e => setReason(e.target.value)} /></label>
            <div className="board-toolbar"><Button size="sm" variant="outline" disabled={busy || !reason.trim()}>Record objection</Button><Button size="sm" variant="ghost" type="button" onClick={() => setObjecting(false)}>Cancel</Button></div>
        </form>}
        {!named && me?.role === "admin" && !applied && <p className="agreement-hint">Confirm the deciders below to open this for agreement.</p>}
        {canApply && <div className="agreement-apply"><Button disabled={busy||p.stale||p.preflight?.allowed===false} onClick={() => void act("context.apply", { proposalId: p.id, expectedRevision: p.revision, idempotencyKey: operationKey() })}>Apply to the document</Button><span>Agreement now applies itself; this one was agreed earlier. Applying writes version {p.base_revision + 1} and keeps the receipt.</span></div>}
    </section>;
}

/** Keeping part of a proposed wording. The changes that are left out go back to how the document
 *  reads today; the result is sent back as a revised wording, which everyone agrees to again. */
function PartialAccept({ proposal: p, diff, selected, act, onDone }: { proposal: Proposal; diff: ReturnType<typeof buildDiff>; selected: ReadonlySet<number>; act: (op: string, input: unknown) => Promise<void>; onDone: () => void }) {
    const [reason, setReason] = useState(""), [busy, setBusy] = useState(false);
    const [removalReason, setRemovalReason] = useState(p.document_justification?.removalReason ?? "");
    const dropped = diff.hunks.length - selected.size;
    const body = useMemo(() => mergeSelected(diff.rows, selected), [diff, selected]);
    const nothingLeft = body.trim() === "" || body === p.base_body;
    const content = { baseRevision: p.base_revision, ...(p.base_revision ? { changes: changesFromText(p.base_body ?? "", body) } : { body }), ...p.document_justification, ...(removalReason.trim() ? { removalReason } : {}) };
    const review = useDocumentPreflight({ ...content, documentMode: p.base_revision ? "amend" : "new", recordId: p.record_id, title: p.title });
    return <form className="pick-accept" onSubmit={async e => {
        e.preventDefault(); if (!review.current || !review.result?.allowed) return; setBusy(true);
        try {
            await act("context.revise", { proposalId: p.id, expectedRevision: p.revision, ...content, applicability: p.applicability ?? { scope: null, components: [] }, sources: p.sources ?? [], owner: p.owner, nextAction: "Agree the revised wording", reviewOn: p.review_on, reason, idempotencyKey: operationKey() });
            onDone();
        } finally { setBusy(false); }
    }}>
        <p className="pick-count"><strong>{selected.size} of {diff.hunks.length} changes kept.</strong> {dropped === 0 ? "Nothing is left out — approve the change as it stands instead." : dropped === 1 ? "One change left out, so that part stays as the document reads today." : `${dropped} changes left out, so those parts stay as the document reads today.`}</p>
        <label>Why these and not the others<textarea required rows={2} value={reason} onChange={e => setReason(e.target.value)} placeholder="The team reads this with the revised wording" /></label>
        <DocumentPreflightReview review={review} baseline={p.base_body} removalReason={removalReason} onRemovalReason={setRemovalReason}/>
        <div className="board-toolbar">
            <Button size="sm" variant="outline" disabled={busy || dropped === 0 || nothingLeft || !reason.trim() || !review.current || !review.result?.allowed}>Send the kept changes back for agreement</Button>
            <span>Everyone named approves again, because the wording is not the one they saw.</span>
        </div>
    </form>;
}

/** Changing the wording by hand, or closing the change without applying it. */
function ReviseOrClose({ proposal: p, act, rewriteRequest, reviewedReferences }: { proposal: Proposal; act: (op: string, input: unknown) => Promise<void>; rewriteRequest: number; reviewedReferences?: ComparedRecord[] }) {
    const [expanded, setExpanded] = useState(false);
    const wording = useRef<HTMLTextAreaElement>(null);
    const [scope, setScope] = useState(p.applicability?.scope ?? ""), [components, setComponents] = useState(p.applicability?.components.join(", ") ?? "");
    const [reason, setReason] = useState(""), [edited, setEdited] = useState(p.body), [rationale, setRationale] = useState(p.rationale ?? ""), [reviewOn, setReviewOn] = useState(p.review_on ?? "");
    const [baseline,setBaseline]=useState({body:p.base_body,revision:p.base_revision}),[rebaseMessage,setRebaseMessage]=useState("");
    const [removalReason,setRemovalReason]=useState(p.document_justification?.removalReason??""),[newDocumentReason,setNewDocumentReason]=useState(p.document_justification?.newDocumentReason??""),[comparedRecords,setComparedRecords]=useState(p.document_justification?.comparedRecords??[]);
    useEffect(() => { if (rewriteRequest) { setExpanded(true); if (reviewedReferences) setComparedRecords(reviewedReferences); } }, [rewriteRequest, reviewedReferences]);
    useEffect(() => { if (rewriteRequest && expanded) { wording.current?.scrollIntoView({ block: "center" }); wording.current?.focus({ preventScroll: true }); } }, [rewriteRequest, expanded]);
    const edits={baseRevision:baseline.revision,...(baseline.revision?{changes:changesFromText(baseline.body??"",edited),...(removalReason.trim()?{removalReason}:{})}:{body:edited,newDocumentReason:newDocumentReason.trim()||undefined,comparedRecords})};
    const review=useDocumentPreflight({...edits,documentMode:baseline.revision?"amend":"new",recordId:p.record_id,title:p.title});
    const rebase=async()=>{try{const [master]=await api<{body:string;revision:number}[]>("context.read",{area:"records",id:p.record_id});if(!master)return;setBaseline({body:master.body,revision:master.revision});try{setEdited(applyDocumentChanges(master.body,p.document_changes??changesFromText(p.base_body??"",p.body)));setRebaseMessage("Edits carried onto the current master. Review the line changes and send them for renewed agreement.");}catch{setEdited(master.body);setRebaseMessage("The earlier edits conflict with the current master. Edit its current text below, using the earlier diff above to recover the intended changes.");}}catch(error){setRebaseMessage(error instanceof Error?error.message:"Could not load the current master");}};
    return <details className="review-detail" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}><summary>Rewrite, defer or reject</summary>
        <p>Changing the wording requires renewed agreement from everyone named.</p>
        {p.stale&&<><Button type="button" variant="outline" onClick={()=>void rebase()}>Rebase onto current master</Button><p role="status">{rebaseMessage}</p></>}
        <label>Reason, recorded with whatever you do here<textarea rows={2} value={reason} onChange={e => setReason(e.target.value)} /></label>
        <label>Why this change (shown above the wording)<textarea rows={3} value={rationale} onChange={e => setRationale(e.target.value)} /></label>
        <label>Revised wording<textarea ref={wording} rows={10} value={edited} onChange={e => setEdited(e.target.value)} /></label>
        {!baseline.revision&&<label>Why this is a distinct subject<textarea rows={3} value={newDocumentReason} onChange={e=>setNewDocumentReason(e.target.value)}/></label>}
        <DocumentPreflightReview review={review} baseline={baseline.body} comparedRecords={comparedRecords} onCompare={(recordId,revision,checked,reference)=>setComparedRecords(previous=>[...previous.filter(ref=>ref.recordId!==recordId),...(checked?[reference??{recordId,revision}]:[])])} removalReason={removalReason} onRemovalReason={setRemovalReason}/>
        <label>Scope<select value={scope} onChange={e => setScope(e.target.value)}><option value="">All scopes</option><option value="prototype">Prototype</option><option value="production">Production</option></select></label>
        <label>Components<input value={components} onChange={e => setComponents(e.target.value)} /></label>
        <div className="board-toolbar">
            <Button variant="outline" size="sm" disabled={!reason.trim()||!review.current||!review.result?.allowed} onClick={() => void act("context.revise", { proposalId: p.id, expectedRevision: p.revision,...edits, applicability: { scope: scope || null, components: components.split(",").map(s => s.trim()).filter(Boolean) }, sources: p.sources ?? [], owner: p.owner, nextAction: p.next_action, reviewOn: p.review_on, reason, ...(rationale.trim() && rationale.trim() !== (p.rationale ?? "") ? { rationale: rationale.trim() } : {}), idempotencyKey: operationKey() })}>Submit revised wording</Button>
        </div>
        <label>Review date<input type="date" value={reviewOn} onChange={e => setReviewOn(e.target.value)} /></label>
        <div className="board-toolbar">
            <Button variant="outline" size="sm" disabled={!reason.trim() || !reviewOn} onClick={() => void act("context.state", { proposalId: p.id, expectedRevision: p.revision, state: "deferred", reason, reviewOn: reviewOn || null, nextAction: "Facilitator to revisit", idempotencyKey: operationKey() })}>Defer to that date</Button>
            <Button variant="outline" size="sm" disabled={!reason.trim()} onClick={() => void act("context.state", { proposalId: p.id, expectedRevision: p.revision, state: "rejected", reason, reviewOn: null, nextAction: "Retain in history", idempotencyKey: operationKey() })}>Reject</Button>
        </div>
    </details>;
}

/** The work this decision is holding up. Named first, because it is the cost of leaving the decision unmade:
 *  a reader deciding what to do today should see the tasks stopped by it before the wording itself. */
function BlockedWork({ proposal: p, people }: { proposal: Proposal; people: People }) {
    const tasks = p.tasks ?? [];
    if (!tasks.length) return null;
    const blocked = tasks.filter(t => t.blocking !== false);
    const reading = tasks.filter(t => t.blocking === false);
    const settled = decisionSettled(p);
    return <section className="blocked-work" aria-label={settled ? "Work linked to this decision" : "Work waiting on this decision"}>
        <h3>{settled ? "Linked work" : blocked.length ? `${blocked.length} task${blocked.length === 1 ? "" : "s"} blocked` : "Linked work"}{reading.length && !settled ? ` · ${reading.length} linked for reading` : ""}</h3>
        <ul>{tasks.map(t => <li key={t.id} className={t.blocking === false ? "is-reading" : undefined}>
            <a href={`/tasks?boardId=${t.board_id}&taskId=${t.id}`}><span className="task-key-chip">{t.task_key}</span><span className="blocked-title">{t.title}</span></a>
            <span className="blocked-meta">{personName(people, t.assigneeId)} · {taskStatusLabel(t.statusId)}{t.blocking === false && !settled ? " · not blocked" : ""}</span>
        </li>)}</ul>
    </section>;
}

/** Who raised a change, who decides it, and which tasks track it. Used in lists beside the title. */
export function ChangePeople({ proposal: p, people, full = false }: { proposal: Proposal; people: People; full?: boolean }) {
    const { named, deciders } = agreement(p);
    return <div className="change-people"><p><span>Raised by <strong>{actorName(people, p.proposer)}</strong></span><span>{named ? "Decides" : "Suggested to decide"}: <strong>{deciders.length ? deciders.map(id => personName(people, id)).join(", ") : "nobody named yet"}</strong>{!named && <em> · an administrator confirms the deciders</em>}</span>{full && <span>Facilitator: <strong>{personName(people, p.owner)}</strong></span>}</p>
        {(p.tasks?.length ?? 0) > 0 && <p className="change-tasks">{p.tasks!.map(t => <a key={t.id} href={`/tasks?boardId=${t.board_id}&taskId=${t.id}`} title={t.title} className={t.blocking === false ? "is-reading" : undefined}>{t.task_key} · {personName(people, t.assigneeId)}</a>)}</p>}</div>;
}

/** Put a pending decision on the board so it has an owner and a due date like any other work. */
function TrackAsTask({ proposal: p, people, reload }: { proposal: Proposal; people: People; reload: () => Promise<void> }) {
    const first = p.approvers[0] ?? p.suggested_approvers?.[0] ?? "";
    const [open, setOpen] = useState(false), [boards, setBoards] = useState<Board[]>([]), [boardId, setBoardId] = useState(""), [assigneeId, setAssigneeId] = useState(first), [dueDate, setDueDate] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState(false);
    useEffect(() => { if (open) void api<Board[]>("boards.list").then(items => { const live = items.filter(b => !b.archived); setBoards(live); setBoardId(live[0]?.id ?? ""); }).catch(e => setMessage(e.message)); }, [open]);
    const board = boards.find(b => b.id === boardId);
    return <details className="review-detail" onToggle={e => setOpen(e.currentTarget.open)}><summary>Track this decision as a task</summary><form className="pact-form" onSubmit={async e => {
        e.preventDefault(); if (!board) return; setBusy(true); setMessage("");
        try { const create = (notDuplicate?: Record<string, string>) => api<{ task_key: string }>("tasks.create", { ...(notDuplicate ? { notDuplicate } : {}), boardId, schemaVersion: board.schema_version, idempotencyKey: operationKey(), decisions: [{ decision: p.decision_key ?? p.id }], patch: { title: "Get the linked decision agreed", ...(board.definition.statuses.some(s => s.id === "waiting-on-decision" && !s.retired) ? { statusId: "waiting-on-decision" } : {}), assigneeId: assigneeId || null, dueDate: dueDate || null, description: "A change to the wiki is waiting for its deciders. The decision is linked to this task; people who can read documents open it from the task." } });
            // Every tracking task has the same generic title, so the duplicate check matches earlier ones. A match that already
            // tracks this decision is reported; a match tracking another decision is named as different work and created.
            let task: { task_key: string };
            try { task = await create(); }
            catch (err) {
                if (!(err instanceof SaveError) || err.code !== "POSSIBLE_DUPLICATE") throw err;
                const matches = (err.details as { matches?: { key: string; sameDecision?: boolean }[] } | undefined)?.matches ?? [];
                // The server marks matches that already track this decision. Any other match only shares the generic title.
                const tracked = matches.filter(m => m.sameDecision);
                if (tracked.length) { setMessage(`Already tracked by ${tracked.map(m => m.key).join(", ")}.`); return; }
                task = await create(Object.fromEntries(matches.map(m => [m.key, "Tracks this decision; the other task is not linked to it"])));
            }
            setMessage(`Created ${task.task_key}.`); await reload(); }
        catch (err) { setMessage(err instanceof Error ? err.message : "Task could not be created"); } finally { setBusy(false); }
    }}>
        <p>The task links back to this change, and this change lists the task. The task's title and description do not name the decision, so people who can see the board but not documents learn only that it waits on one. Closing the task does not decide the change; the named people still record their agreement here.</p>
        <label>Board<select value={boardId} onChange={e => setBoardId(e.target.value)}>{boards.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <label>Assign to<select value={assigneeId} onChange={e => setAssigneeId(e.target.value)}><option value="">Unassigned</option>{people.members.filter(m => !m.disabled).map(m => <option key={m.id} value={m.id}>{personName(people, m.id)}</option>)}</select></label>
        <label>Due<input type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} /></label>
        <Button variant="outline" disabled={busy || !board}>Create task</Button><p role="status">{message}</p>
    </form></details>;
}

/** Who has to agree. An administrator confirms the people a proposer suggested, or changes them. */
function TriageForm({ proposal: p, members, act }: { proposal: Proposal; members: Member[]; act: (op: string, input: unknown) => Promise<void> }) {
    const [approvers, setApprovers] = useState(p.approvers.length ? p.approvers : (p.suggested_approvers ?? [])), [reason, setReason] = useState("");
    return <details className="review-detail" open={p.approvers.length === 0}><summary>{p.state === "draft" ? "Name the deciders" : "Change who decides, or reopen"}</summary>
        <p>This records a new policy revision and invalidates earlier approvals. State the reason for the authority change.</p>
        <form className="pact-form" onSubmit={async e => { e.preventDefault(); await act("context.triage", { proposalId: p.id, expectedRevision: p.revision, kind: p.kind, approvers, owner: p.owner, nextAction: "Collect agreement on current revision", reviewOn: p.review_on, reason, idempotencyKey: operationKey() }); }}>
            <fieldset><legend>Everyone who has to agree</legend>{members.filter(m => !m.disabled).map(m => <label key={m.id}><input type="checkbox" checked={approvers.includes(m.id)} onChange={e => setApprovers(e.target.checked ? [...approvers, m.id] : approvers.filter(id => id !== m.id))} />{m.email}</label>)}</fieldset>
            <label>Reason<textarea required value={reason} onChange={e => setReason(e.target.value)} /></label>
            <Button variant="outline" disabled={!approvers.length || !reason.trim()}>Record who decides and open for agreement</Button>
        </form>
    </details>;
}

/** Everything a reader has to know about a change that is no longer moving, kept short. */
export function changeStanding(p: Proposal): string {
    const { named, approved, objections } = agreement(p);
    if (p.state === "applied") return "Applied";
    if (!named) return "Waiting for an administrator to name the deciders";
    if (objections.length) return `${objections.length} objection${objections.length === 1 ? "" : "s"}`;
    return `${approved.length} of ${p.approvers.length} agreed`;
}
