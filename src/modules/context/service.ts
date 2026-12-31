import { awaitingDecisionSQL, currentObjectionSQL } from "./actionability";
import { sourceDocuments } from "./source-documents";
import { changeSummary } from "@/lib/text-diff";
import { applicability } from "./contracts";
import { z } from "zod";
import { transaction, id, receipt, fail, stable, type Transaction } from "../db";
import { authorize, activeUser, actorId, keyBoardIds, mayNameDeciders, type Actor } from "../identity";
import { date } from "../tasks/contracts";
import { sha256Text } from "@/lib/source-hashes";
import { requireReviewPolicy } from "./policy";
import { recordPublished, decisionApplied, decisionNotice, administrators } from "./events";
import { releaseTasksFor } from "../tasks/unblock";
import { event } from "../tasks/service";
import { assessDocument, assessDocumentSubject, assessStoredProposal, documentContentFields, documentJustification, preflightInput, requireDocumentPreflight, requireAvailableSubject, requireSubjectActivation, type CheckedProposal } from "./preflight";
import { comparisonReadInput, readComparison } from "./comparison";
import { comparisonMatches, comparisonReference } from "@/lib/document-comparisons";
import { reviewBriefInput, reviewReportInput, readPreparedReview } from "./review-preparation";
import { preparedReferences } from "@/lib/decision-review";
import { loadUserById } from "../accounts/sessions";
import { sessionPrincipalFromRole } from "@/lib/security";
import { keyHasDocumentation } from "../agent-access";

const sourceRef=z.object({sourceId:z.string().uuid(),revision:z.number().int().positive()}).strict();
const sources=z.array(sourceRef).min(1).max(100);
/** Why the change is proposed: what the source says, what the document says now, and why the new wording follows. */
const rationale=z.string({error:"Say why this change is proposed: rationale"}).trim().min(1,"Say why this change is proposed: rationale").max(5000);
const caseBody=z.object({applicability:applicability.optional(),...documentContentFields,sources,owner:z.string().min(1),nextAction:z.string().trim().min(1).max(2000),reviewOn:date.nullable()});
export async function auth(tx:Transaction,actor:Actor,write=false) {
    const user=await authorize(tx,actor,write,undefined,false,"wiki");
    // A key reads decisions and documents only while it holds the scope (wiki:read, or wiki:write for a write) and the
    // documentation section, and its sponsor still does: the same intersection authenticate.ts applies, read live so a
    // revoked sponsor takes effect at once.
    if(actor.keyId&&!(await keyHasDocumentation(tx,actor.keyId,write?"wiki:write":"wiki:read")))fail("FORBIDDEN","Documentation grant required");
    return user;
}
async function sourceCheck(tx:Transaction,refs:z.infer<typeof sources>) {
    for(const ref of refs)if(!(await tx.query("SELECT 1 FROM pact.sources WHERE id=$1 AND revision=$2",[ref.sourceId,ref.revision])).rowCount)fail("VALIDATION_ERROR","Source revision not found");
}
async function activity(tx:Transaction,actor:Actor,proposalId:string|null,operation:string,data:unknown) {
    await tx.query("INSERT INTO pact.context_activity(id,proposal_id,actor,operation,data) VALUES($1,$2,$3,$4,$5)",[id(),proposalId,actorId(actor),operation,JSON.stringify(data)]);
}
/** Sources are frozen originals: one version, captured once. A later upload of the same material is an update to
 *  the document built from it, not a second source revision. Matching originals are reported so the person
 *  can choose: update the document, or deliberately keep a separate source. */
const provenance=z.object({originPath:z.string().min(1).max(2000),type:z.string().max(100),conversionMethod:z.string().min(1).max(500),capturedAt:z.string().datetime().optional(),url:z.string().url().optional()}).strict();
async function documentsFor(tx:Transaction,sourceId:string) {
    return (await sourceDocuments(tx,[sourceId])).get(sourceId)??[];
}
const STOPWORDS=new Set("about above after again against because before being below between could doing during each every further having itself other should their theirs these those through under until where which while would there here with from this that they them then than have been were what when will your yours must shall into only also more most some such does document version section".split(" "));
/** The distinctive words of a text, used to find documents that already cover the same ground. */
export function distinctiveTerms(title:string,body:string,limit=16) {
    const counts=new Map<string,number>();
    const add=(text:string,weight:number,min:number)=>{for(const word of text.toLowerCase().match(/[a-z][a-z0-9]{2,}/g)??[])if(word.length>=min&&!STOPWORDS.has(word))counts.set(word,(counts.get(word)??0)+weight);};
    add(title,6,4);add(body.slice(0,200000),1,5);
    return [...counts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,limit).map(([word])=>word);
}
async function relatedDocuments(tx:Transaction,title:string,body:string,exclude:string[]=[],limit=8) {
    const terms=distinctiveTerms(title,body);
    if(!terms.length)return [];
    const rows=(await tx.query(`SELECT r.id AS "recordId",r.slug,r.title,r.category,r.revision,v.classification,
        ts_rank_cd(setweight(to_tsvector('simple',r.title),'A')||setweight(to_tsvector('simple',v.body),'B'),to_tsquery('simple',$1)) AS score,
        (SELECT count(*)::int FROM unnest($2::text[]) term WHERE to_tsvector('simple',r.title||' '||v.body) @@ to_tsquery('simple',term)) AS "termsMatched",
        ts_headline('simple',v.body,to_tsquery('simple',$1),'StartSel="", StopSel="", MaxWords=40, MinWords=12, MaxFragments=1') AS excerpt
        FROM pact.records r JOIN pact.record_revisions v ON v.record_id=r.id AND v.revision=r.revision
        WHERE r.revision>0 AND r.archived_at IS NULL AND NOT (r.id=ANY($3::uuid[]))
          AND to_tsvector('simple',r.title||' '||v.body) @@ to_tsquery('simple',$1)
        ORDER BY "termsMatched" DESC,score DESC,r.title LIMIT $4`,[terms.join(" | "),terms,exclude,limit*3])).rows;
    // A document sharing only one or two common words is noise, not overlap.
    const floor=Math.max(3,Math.ceil(terms.length/3));
    return rows.filter(row=>row.termsMatched>=floor).slice(0,limit).map(row=>({...row,termsTotal:terms.length}));
}
const INTAKE_GUIDANCE="Decide with the person before anything becomes a document. 1) If this is a newer version of something listed under duplicates, update that document (context.update). 2) If related documents already cover the subject, keep this as a source only and propose the specific changes it implies to those documents (context.propose or context.update, citing this source); meetings, calls, chats, status notes and evidence are always handled this way. 3) Create a new document (context.promote) only when no existing document should own the content. 4) If the material contradicts a current document, raise it as a conflict proposal rather than choosing a winner.";
/** Read-only intake check: what PACT already holds that this material duplicates or overlaps. Run before capturing. */
export const intakeInput=z.object({title:z.string().trim().min(1).max(500),body:z.string().min(1).max(500000),originPath:z.string().max(2000).optional()}).strict();
export async function intake(actor:Actor,input:unknown) {
    const args=intakeInput.parse(input);
    return transaction(async tx=>{
        await auth(tx,actor);
        const contentHash=sha256Text(args.body);
        const matches=(await tx.query("SELECT id,title,created_at,content_hash,provenance->>'originPath' AS origin FROM pact.sources WHERE revision=1 AND NOT retired AND (lower(title)=lower($1) OR provenance->>'originPath'=$2 OR ($4 AND content_hash=$3) OR id::text IN (SELECT v.sources->0->>'sourceId' FROM pact.records r JOIN pact.record_revisions v ON v.record_id=r.id AND v.revision=r.revision WHERE r.revision>0 AND lower(r.title)=lower($1))) ORDER BY created_at DESC LIMIT 10",[args.title,args.originPath??"",contentHash,args.body.length>=200])).rows;
        const duplicates=[];for(const m of matches)duplicates.push({sourceId:m.id,title:m.title,capturedAt:m.created_at,originPath:m.origin,identical:m.content_hash===contentHash,documents:await documentsFor(tx,m.id)});
        return {duplicates,related:await relatedDocuments(tx,args.title,args.body),guidance:INTAKE_GUIDANCE};
    });
}
export { preflightInput };
export async function comparison(actor: Actor, input: unknown) {
    const args = comparisonReadInput.parse(input);
    return transaction(async tx => { await auth(tx, actor); return readComparison(tx, args); });
}
export async function reviewBrief(actor: Actor, input: unknown) {
    const args = reviewBriefInput.parse(input);
    return transaction(async tx => {
        await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await auth(tx, actor);
        const proposal = (await tx.query("SELECT p.*,r.title,r.revision AS record_revision,v.body AS base_body,v.classification AS base_classification,current.body AS record_body,current.classification AS record_classification FROM pact.proposals p JOIN pact.records r ON r.id=p.record_id LEFT JOIN pact.record_revisions v ON v.record_id=p.record_id AND v.revision=p.base_revision LEFT JOIN pact.record_revisions current ON current.record_id=r.id AND current.revision=r.revision WHERE p.id=$1", [args.proposalId])).rows[0];
        if (!proposal) fail("NOT_FOUND", "Decision not found");
        const preflight = await assessStoredProposal(tx, proposal);
        const documents = [];
        for (const comparison of preflight.comparisons) {
            const saved = proposal.document_justification?.comparedRecords?.find((ref: { recordId: string }) => ref.recordId === comparison.recordId);
            const wording = comparison.status === "unavailable" ? { currentBody: null, previousBody: null, previousUnavailable: true }
                : await readComparison(tx, { recordId: comparison.recordId, ...(saved ? { saved } : {}) });
            const classification = comparison.currentRevision ? (await tx.query("SELECT classification FROM pact.record_revisions WHERE record_id=$1 AND revision=$2", [comparison.recordId, comparison.currentRevision])).rows[0]?.classification ?? null : null;
            documents.push({ ...comparison, classification, reference: comparisonReference({ recordId: comparison.recordId, revision: comparison.currentRevision ?? comparison.savedRevision ?? 0, pending: comparison.pending }),
                currentBody: wording.currentBody, previousBody: wording.previousBody, previousUnavailable: wording.previousUnavailable });
        }
        const evidence = (await tx.query('SELECT s.id,s.revision,s.title,s.body,s.provenance FROM pact.sources s JOIN jsonb_to_recordset($1::jsonb) AS refs("sourceId" uuid,revision int) ON s.id=refs."sourceId" AND s.revision=refs.revision ORDER BY s.id,s.revision', [JSON.stringify(proposal.sources ?? [])])).rows;
        const missingSources = (proposal.sources ?? []).filter((ref: { sourceId: string; revision: number }) => !evidence.some(source => source.id === ref.sourceId && source.revision === ref.revision));
        return { proposal, preflight, documents, evidence, missingSources, preparedReview: await readPreparedReview(tx, proposal, preflight),
            instructions: "Read the complete texts. Save a plain-language summary, a reconciliation recommendation and outstanding human choices with context.review_report. The title-based shortlist is incomplete; search for further relevant context. Preparation cannot approve or publish policy." };
    });
}
export async function reviewReport(actor: Actor, input: unknown) {
    const args = reviewReportInput.parse(input);
    return transaction(async tx => {
        await auth(tx, actor);
        await auth(tx, actor, true);
        return receipt(tx, actorId(actor), "context.review_report", args.idempotencyKey, args, async () => {
            const proposal = (await tx.query("SELECT * FROM pact.proposals WHERE id=$1 FOR UPDATE", [args.proposalId])).rows[0];
            if (!proposal) fail("NOT_FOUND", "Decision not found");
            if (!["draft", "open"].includes(proposal.state)) fail("VALIDATION_ERROR", "Prepare a draft or open decision");
            if (proposal.revision !== args.expectedRevision) fail("VERSION_CONFLICT", "The decision changed. Read a fresh review brief before reporting.");
            const preflight = await assessStoredProposal(tx, proposal);
            const ids = args.comparisons.map(item => item.reference.recordId);
            if (new Set(ids).size !== ids.length || ids.length !== preflight.comparisons.length || preflight.comparisons.some(item => !ids.includes(item.recordId)))
                fail("VALIDATION_ERROR", "Report each document in the fresh review brief exactly once");
            const comparisons = [];
            for (const item of args.comparisons) {
                const current = preflight.comparisons.find(comparison => comparison.recordId === item.reference.recordId)!;
                if (item.outcome === "remove") {
                    if (current.required) fail("VALIDATION_ERROR", "A required document cannot be removed from the review");
                } else if (item.outcome === "unavailable") {
                    if (current.status !== "unavailable" && (current.currentRevision !== 0 || current.pending)) fail("VALIDATION_ERROR", "Readable wording must be reviewed instead of marked unavailable");
                } else {
                    if (!comparisonMatches(current, item.reference)) fail("VERSION_CONFLICT", "A related document changed. Read a fresh review brief before reporting.", { preflight });
                    if ((await readComparison(tx, { recordId: current.recordId })).currentBody === null) fail("VALIDATION_ERROR", "The related wording is unavailable");
                }
                comparisons.push({ ...item, title: current.title });
            }
            await activity(tx, actor, proposal.id, "context.review_report", { proposalId: args.proposalId, expectedRevision: args.expectedRevision,
                summary: args.summary, recommendation: args.recommendation, humanChoices: args.humanChoices, comparisons });
            return readPreparedReview(tx, proposal, preflight);
        });
    });
}
export async function preflight(actor:Actor,input:unknown) {
    const args=preflightInput.parse(input);
    return transaction(async tx=>{await auth(tx,actor);let exclude:string|undefined;
        if(args.documentMode==="new"&&args.recordId){const record=(await tx.query("SELECT revision,title FROM pact.records WHERE id=$1",[args.recordId])).rows[0];if(!record||record.revision!==0)fail("VALIDATION_ERROR","Choose the published master for an amendment, or omit recordId for a distinct new document.");exclude=args.recordId;args.title=record.title;}
        return assessDocument(tx,args,exclude);});
}
export const captureInput=z.object({sourceId:z.string().uuid().optional(),expectedRevision:z.number().int().positive().optional(),title:z.string().trim().min(1).max(500),body:z.string().min(1).max(500000),newDocumentReason:documentContentFields.newDocumentReason,comparedRecords:documentContentFields.comparedRecords,provenance,duplicate:z.enum(["check","new-source"]).default("check"),category:z.string().trim().min(1).max(120).optional(),createDocument:z.boolean().default(false),idempotencyKey:z.string()}).strict();
export async function capture(actor:Actor,input:unknown) {
    const args=captureInput.parse(input);
    if(args.sourceId||args.expectedRevision)fail("VALIDATION_ERROR","Sources are frozen after capture. To change project knowledge, update the document built from this source with context.update, or capture a new source.");
    return transaction(async tx=>{
        await auth(tx,actor,true);
        return receipt(tx,actorId(actor),"context.capture",args.idempotencyKey,args,async()=>{
            const contentHash=sha256Text(args.body);
            if(args.duplicate==="check"){
                // Identical text only counts as a re-upload when it is long enough to be a real document, not a stock phrase.
                // A match is a source with the same title, origin path or (long) identical text, or a document whose title matches: people name the document, not the file.
                const matches=(await tx.query("SELECT id,title,created_at,content_hash,provenance->>'originPath' AS origin FROM pact.sources WHERE revision=1 AND NOT retired AND (lower(title)=lower($1) OR provenance->>'originPath'=$2 OR ($4 AND content_hash=$3) OR id::text IN (SELECT v.sources->0->>'sourceId' FROM pact.records r JOIN pact.record_revisions v ON v.record_id=r.id AND v.revision=r.revision WHERE r.revision>0 AND lower(r.title)=lower($1))) ORDER BY created_at DESC LIMIT 10",[args.title,args.provenance.originPath,contentHash,args.body.length>=200])).rows;
                if(matches.length){
                    const details=[];for(const m of matches)details.push({sourceId:m.id,title:m.title,capturedAt:m.created_at,originPath:m.origin,identical:m.content_hash===contentHash,documents:await documentsFor(tx,m.id)});
                    fail("DUPLICATE_SOURCE","This looks like material PACT already holds. Decide with the person: update the existing document from it (context.update), or capture it as a deliberately separate source (duplicate:\"new-source\").",{matches:details,choices:["update-document","new-source"]});
                }
            }
            const sourceId=id();
            const result=(await tx.query("INSERT INTO pact.sources(id,revision,title,body,provenance,content_hash,actor) VALUES($1,1,$2,$3,$4,$5,$6) RETURNING *",[sourceId,args.title,args.body,JSON.stringify(args.provenance),contentHash,actorId(actor)])).rows[0];
            await activity(tx,actor,null,"context.capture",{sourceId,revision:1});
            if(args.createDocument)result.document=await promoteSource(tx,actor,sourceId,args.category,undefined,documentJustification(args));
            result.related=await relatedDocuments(tx,args.title,args.body,result.document?[result.document.id]:[]);
            result.guidance=INTAKE_GUIDANCE;
            return result;
        });
    });
}
async function uniqueSlug(tx:Transaction,title:string) {
    const base=title.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,180)||"document";
    let slug=base,n=1;
    while((await tx.query("SELECT 1 FROM pact.records WHERE slug=$1",[slug])).rowCount){n+=1;slug=`${base}-${n}`;}
    return slug;
}
async function promoteSource(tx:Transaction,actor:Actor,sourceId:string,category:string|undefined,title:string|undefined,justification:Parameters<typeof documentJustification>[0]) {
    const source=(await tx.query("SELECT * FROM pact.sources WHERE id=$1 AND revision=1 FOR UPDATE",[sourceId])).rows[0];
    if(!source)fail("NOT_FOUND","Source not found");
    const existing=await documentsFor(tx,sourceId);
    if(existing.length)fail("VALIDATION_ERROR","A document already exists for this source. Update that document instead.",{documents:existing});
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('pact.document-subjects'))");
    requireDocumentPreflight(await assessDocument(tx,{documentMode:"new",baseRevision:0,title:title??source.title,body:source.body,...justification}));
    const record=(await tx.query("INSERT INTO pact.records(id,slug,title,revision,category) VALUES($1,$2,$3,1,$4) RETURNING *",[id(),await uniqueSlug(tx,title??source.title),title??source.title,category??null])).rows[0];
    await tx.query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification,receipt_id,applicability) VALUES($1,1,$2,$3,'promoted',NULL,$4)",[record.id,source.body,JSON.stringify([{sourceId,revision:1}]),JSON.stringify({scope:null,components:[]})]);
    await recordPublished(tx,actor,{recordId:record.id,slug:record.slug,title:record.title,revision:1,classification:"promoted",receiptId:null,contentHash:sha256Text(source.body)});
    await activity(tx,actor,null,"context.promote",{sourceId,recordId:record.id});
    return record;
}
/** Turn a captured source into a document verbatim. The document is labeled as promoted, not approved;
 *  every later change goes through review. Nothing about the source changes. */
export const promoteInput=z.object({sourceId:z.string().uuid(),title:z.string().trim().min(1).max(500).optional(),category:z.string().trim().min(1).max(120).optional(),newDocumentReason:documentContentFields.newDocumentReason,comparedRecords:documentContentFields.comparedRecords,idempotencyKey:z.string()}).strict();
export async function promote(actor:Actor,input:unknown) {
    const args=promoteInput.parse(input);
    return transaction(async tx=>{
        await auth(tx,actor,true);
        return receipt(tx,actorId(actor),"context.promote",args.idempotencyKey,args,()=>promoteSource(tx,actor,args.sourceId,args.category,args.title,documentJustification(args)));
    });
}
function lineDiff(before:string,after:string) {
    const a=before.split(/\r?\n/),b=after.split(/\r?\n/),countA=new Map<string,number>(),countB=new Map<string,number>();
    for(const line of a)countA.set(line,(countA.get(line)??0)+1);
    for(const line of b)countB.set(line,(countB.get(line)??0)+1);
    let removed=0,added=0;
    for(const [line,n] of countA)removed+=Math.max(0,n-(countB.get(line)??0));
    for(const [line,n] of countB)added+=Math.max(0,n-(countA.get(line)??0));
    return {linesAdded:added,linesRemoved:removed,linesBefore:a.length,linesAfter:b.length};
}
/** A document takes one decision at a time. Two open cases on the same wording cannot both apply: the first to
 *  apply moves the document, and from that moment the other cannot even be voted on, because a vote is cast
 *  against a baseline. Rather than let people collect approvals that quietly become void, a second case is
 *  refused and the open one is named. The exception is a contradiction: a conflict may always be recorded over
 *  ordinary updates, because the wiki must be able to say that two things it holds disagree. */
export async function openCases(tx:Transaction,recordId:string) {
    return (await tx.query("SELECT id,decision_key,kind,revision,state,owner FROM pact.proposals WHERE record_id=$1 AND state IN ('draft','open') ORDER BY decision_number",[recordId])).rows as {id:string;decision_key:string;kind:string;revision:number;state:string;owner:string}[];
}
const waitingAlready=(open:{decision_key:string}[])=>`${open.map(o=>o.decision_key).join(" and ")} ${open.length===1?"is":"are"} already waiting for a decision on this document, and only one can apply.`;
/** A re-upload or edit of an existing document. The new text becomes a proposal against the current version,
 *  citing the same original sources, and carries where the update came from. Review decides whether it applies. */
export const updateInput=z.object({recordId:z.string().uuid(),expectedRevision:z.number().int().nonnegative(),...documentContentFields,rationale,provenance,owner:z.string().min(1).optional(),approvers:z.array(z.string().min(1)).max(20).optional(),suggestedApprovers:z.array(z.string().min(1)).max(20).default([]),nextAction:z.string().trim().min(1).max(2000).optional(),reviewOn:date.nullable().optional(),replaceProposalId:z.string().uuid().optional(),idempotencyKey:z.string()}).strict();
export async function update(actor:Actor,input:unknown) {
    const args=updateInput.parse(input);
    return transaction(async tx=>{
        await auth(tx,actor,true);
        return receipt(tx,actorId(actor),"context.update",args.idempotencyKey,args,async()=>{
            const record=(await tx.query("SELECT * FROM pact.records WHERE id=$1 FOR UPDATE",[args.recordId])).rows[0];
            if(!record)fail("NOT_FOUND","Document not found");
            if(record.revision<1&&!args.replaceProposalId)fail("VALIDATION_ERROR","This document has no version yet; propose its first wording instead, or correct the waiting draft with replaceProposalId.");
            if(record.archived_at)fail("VALIDATION_ERROR","This document is archived. Update the document that replaced it, or restore it first.",{mergedInto:record.merged_into});
            if(args.expectedRevision!==undefined&&args.expectedRevision!==record.revision)fail("VERSION_CONFLICT","The document changed; read the current version before updating it");
            const current=(await tx.query("SELECT * FROM pact.record_revisions WHERE record_id=$1 AND revision=$2",[record.id,record.revision])).rows[0]??{body:"",sources:[],applicability:null};
            const checked=await assessDocument(tx,{...args,title:record.title,documentMode:record.revision?"amend":"new",baseRevision:record.revision},record.id);
            requireDocumentPreflight(checked);
            const body=checked.body;
            const open=await openCases(tx,record.id);
            if(args.replaceProposalId){
                // The sender corrects a draft nobody has triaged yet. Once it is open, reviewers may have read it, so it is revised or resolved instead.
                const draft=(await tx.query("SELECT * FROM pact.proposals WHERE id=$1 AND record_id=$2 FOR UPDATE",[args.replaceProposalId,record.id])).rows[0];
                if(!draft)fail("NOT_FOUND","No update with that ID waits on this document");
                if(draft.state!=="draft")fail("VALIDATION_ERROR","Only a draft still waiting for triage can be replaced; revise or resolve an open case instead");
                if(actor.userId!==draft.owner&&actor.role!=="admin")fail("FORBIDDEN","Only the sender or an administrator can replace this draft");
                const diff=lineDiff(current.body,body);
                // A first wording has no published sources to inherit, so the draft keeps the sources it cited.
                const sources=record.revision>0?current.sources:draft.sources;
                const result=(await tx.query("UPDATE pact.proposals SET revision=revision+1,base_revision=$1,body=$2,sources=$3,provenance=$4,next_action=COALESCE($5,next_action),rationale=$7,document_changes=$8,document_justification=$9 WHERE id=$6 RETURNING *",[record.revision,body,JSON.stringify(sources),JSON.stringify({...args.provenance,contentHash:sha256Text(body),diff}),args.nextAction??null,draft.id,args.rationale,JSON.stringify(args.changes??null),JSON.stringify(documentJustification(args))])).rows[0];
                await activity(tx,actor,draft.id,"context.update",{recordId:record.id,baseRevision:record.revision,provenance:args.provenance,diff,replaced:{revision:draft.revision,contentHash:draft.provenance?.contentHash??null},before:draft,after:result});
                return {...result,diff,preflight:checked};
            }
            if(open.length)fail("VALIDATION_ERROR",`${waitingAlready(open)} If an uploaded draft is your own and not yet triaged, send the corrected text with replaceProposalId. Otherwise revise or resolve it first.`,{proposals:open});
            // The same triage authority as context.propose: a key opens the update only when it names who decides.
            const triaged=await mayNameDeciders(tx,actor)&&(!actor.keyId||!!args.approvers?.length);
            const owner=args.owner??actor.userId!;
            const approvers=triaged?args.approvers??[actor.userId!]:[];
            const suggested=[...new Set([...args.suggestedApprovers,...(triaged?[]:args.approvers??[])])];
            const named=args.approvers??approvers;
            if(new Set(named).size!==named.length||(triaged&&approvers.length<1))fail("VALIDATION_ERROR","Name at least one approver");
            for(const user of [...approvers,...suggested,owner])await activeUser(tx,user);
            const diff=lineDiff(current.body,body);
            const result=(await tx.query("INSERT INTO pact.proposals(id,record_id,base_revision,kind,state,body,sources,approvers,owner,next_action,review_on,applicability,provenance,rationale,document_changes,document_justification) VALUES($1,$2,$3,'ordinary',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *",[id(),record.id,record.revision,triaged?"open":"draft",body,JSON.stringify(current.sources),JSON.stringify(approvers),owner,args.nextAction??`Review the line edits from ${args.provenance.originPath}`,args.reviewOn??null,JSON.stringify(current.applicability??{scope:null,components:[]}),JSON.stringify({...args.provenance,contentHash:sha256Text(body),diff}),args.rationale,JSON.stringify(args.changes??null),JSON.stringify(documentJustification(args))])).rows[0];
            if(suggested.length){await tx.query("UPDATE pact.proposals SET suggested_approvers=$1 WHERE id=$2",[JSON.stringify(suggested),result.id]);result.suggested_approvers=suggested;}
            await activity(tx,actor,result.id,"context.update",{recordId:record.id,baseRevision:record.revision,provenance:args.provenance,diff,after:result,...(triaged?{authorizedPolicy:{revision:result.policy_revision,kind:result.kind,approvers:result.approvers}}:{})});
            if(result.state==="draft")await decisionNotice(tx,actor,result,"decision.drafted",await administrators(tx),{reason:"triage",suggestedApprovers:result.suggested_approvers??[]});
            else await noticeDeciders(tx,actor,result.id);
            return {...result,diff,preflight:checked};
        });
    });
}
const metadataVersion=z.number().int().positive().describe("The document's metadata_version from context.read; independent of its content revision");
export const renamePreflightInput=z.object({recordId:z.string().uuid(),title:z.string().trim().min(1).max(500),expectedMetadataVersion:metadataVersion,comparedRecords:documentContentFields.comparedRecords}).strict();
export const renameInput=renamePreflightInput.extend({idempotencyKey:z.string().min(1).max(200)}).strict();
function requireMetadataVersion(record:{metadata_version:number},expected:number|undefined) {
    if(expected!==undefined&&record.metadata_version!==expected)fail("VERSION_CONFLICT","Document metadata changed. Read the document again before saving.",{currentMetadataVersion:record.metadata_version,expectedMetadataVersion:expected});
}
async function renameCheck(tx:Transaction,args:z.infer<typeof renamePreflightInput>,record:{id:string;title:string;metadata_version:number}) {
    requireMetadataVersion(record,args.expectedMetadataVersion);
    return assessDocumentSubject(tx,{title:args.title,comparedRecords:args.comparedRecords},record.id);
}
/** Read-only subject preparation; the write repeats these checks under the subject lock. */
export async function renamePreflight(actor:Actor,input:unknown) {
    const args=renamePreflightInput.parse(input);
    return transaction(async tx=>{
        await auth(tx,actor);
        const record=(await tx.query("SELECT id,title,metadata_version FROM pact.records WHERE id=$1",[args.recordId])).rows[0];
        if(!record)fail("NOT_FOUND","Document not found");
        return renameCheck(tx,args,record);
    });
}
/** A retained display-title correction. Wording, decisions and approval evidence never change. */
export async function rename(actor:Actor,input:unknown) {
    const args=renameInput.parse(input);
    return transaction(async tx=>{
        await auth(tx,actor,true);
        return receipt(tx,actorId(actor),"context.rename",args.idempotencyKey,args,async()=>{
            const before=(await tx.query("SELECT id,slug,title,revision,category,metadata_version FROM pact.records WHERE id=$1 FOR UPDATE",[args.recordId])).rows[0];
            if(!before)fail("NOT_FOUND","Document not found");
            requireMetadataVersion(before,args.expectedMetadataVersion);
            if(before.title===args.title)return {...before,changed:[]};
            await tx.query("SELECT pg_advisory_xact_lock(hashtext('pact.document-subjects'))");
            const checked=await renameCheck(tx,args,before);
            requireDocumentPreflight(checked);
            const result=(await tx.query("UPDATE pact.records SET title=$1 WHERE id=$2 RETURNING id,slug,title,revision,category,metadata_version",[args.title,args.recordId])).rows[0];
            await activity(tx,actor,null,"context.rename",{recordId:result.id,before:{title:before.title,metadataVersion:before.metadata_version},after:{title:result.title,metadataVersion:result.metadata_version},comparedRecords:args.comparedRecords??[],userId:actor.userId,keyId:actor.keyId??null,agentId:actor.agentId??null});
            return {...result,changed:["title"]};
        });
    });
}
/** Reading organization only. The optional token preserves existing category callers. */
export const organizeInput=z.object({recordId:z.string().uuid(),category:z.string().trim().min(1).max(120).nullable(),expectedMetadataVersion:metadataVersion.optional(),idempotencyKey:z.string()}).strict();
export async function organize(actor:Actor,input:unknown) {
    const args=organizeInput.parse(input);
    return transaction(async tx=>{
        await auth(tx,actor,true);
        return receipt(tx,actorId(actor),"context.organize",args.idempotencyKey,args,async()=>{
            const before=(await tx.query("SELECT metadata_version FROM pact.records WHERE id=$1 FOR UPDATE",[args.recordId])).rows[0];
            if(!before)fail("NOT_FOUND","Document not found");
            requireMetadataVersion(before,args.expectedMetadataVersion);
            const result=(await tx.query("UPDATE pact.records SET category=$1 WHERE id=$2 RETURNING id,slug,title,revision,category,metadata_version",[args.category,args.recordId])).rows[0];
            await activity(tx,actor,null,"context.organize",{recordId:result.id,category:args.category});
            return result;
        });
    });
}
/** Archive or restore a document. Archiving hides it from the wiki, search and intake; every version stays readable by link.
 *  It removes nothing and approves nothing. */
export const archiveInput=z.object({recordId:z.string().uuid(),archived:z.boolean().default(true),reason:z.string().trim().min(1).max(2000),mergedInto:z.string().uuid().nullable().optional(),expectedMetadataVersion:metadataVersion.optional(),idempotencyKey:z.string()}).strict();
export async function archive(actor:Actor,input:unknown) {
    const args=archiveInput.parse(input);
    return transaction(async tx=>{
        await auth(tx,actor,true);
        return receipt(tx,actorId(actor),"context.archive",args.idempotencyKey,args,async()=>{
            const record=(await tx.query("SELECT title,archived_at,metadata_version FROM pact.records WHERE id=$1 FOR UPDATE",[args.recordId])).rows[0];
            if(!record)fail("NOT_FOUND","Document not found");
            requireMetadataVersion(record,args.expectedMetadataVersion);
            if(!args.archived){
                await tx.query("SELECT pg_advisory_xact_lock(hashtext('pact.document-subjects'))");
                if(record.archived_at)await requireAvailableSubject(tx,record.title,args.recordId);
            }
            if(args.mergedInto){
                if(args.mergedInto===args.recordId)fail("VALIDATION_ERROR","A document cannot be merged into itself");
                const target=(await tx.query("SELECT archived_at FROM pact.records WHERE id=$1",[args.mergedInto])).rows[0];
                if(!target)fail("NOT_FOUND","Replacement document not found");
                if(target.archived_at)fail("VALIDATION_ERROR","The replacement document is itself archived");
            }
            const result=(await tx.query("UPDATE pact.records SET archived_at=CASE WHEN $2 THEN COALESCE(archived_at,now()) ELSE NULL END,archived_reason=CASE WHEN $2 THEN $3 ELSE NULL END,merged_into=CASE WHEN $2 THEN $4::uuid ELSE NULL END WHERE id=$1 RETURNING id,slug,title,revision,category,archived_at,archived_reason,merged_into,metadata_version",[args.recordId,args.archived,args.reason,args.mergedInto??null])).rows[0];
            if(!result)fail("NOT_FOUND","Document not found");
            await activity(tx,actor,null,"context.archive",{recordId:result.id,archived:args.archived,reason:args.reason,mergedInto:args.mergedInto??null});
            return result;
        });
    });
}
export const categoriesInput=z.object({}).strict();
export async function categories(actor:Actor,input:unknown) {
    categoriesInput.parse(input??{});
    return transaction(async tx=>{await auth(tx,actor);return (await tx.query("SELECT category,count(*)::int AS documents FROM pact.records WHERE revision>0 AND archived_at IS NULL GROUP BY category ORDER BY category NULLS LAST")).rows;});
}
export const proposeInput=caseBody.extend({documentMode:z.enum(["amend","new"]),rationale,recordId:z.string().uuid().optional(),slug:z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(200),title:z.string().trim().min(1).max(500),baseRevision:z.number().int().nonnegative(),kind:z.enum(["ordinary","conflict"]),approvers:z.array(z.string().min(1)).max(20).default([]),suggestedApprovers:z.array(z.string().min(1)).max(20).default([]),idempotencyKey:z.string()}).strict();
export async function propose(actor:Actor,input:unknown) {
    const args=proposeInput.parse(input);
    return transaction(async tx=>{
        await auth(tx,actor,true);
        return receipt(tx,actorId(actor),"context.propose",args.idempotencyKey,args,async()=>{
            // Naming who decides is triage authority: an administrator, or a key carrying wiki:decide under an administrator
            // sponsor. A key without approvers still leaves a draft. Anyone else's named people become suggestions.
            const triaged=await mayNameDeciders(tx,actor)&&(!actor.keyId||args.approvers.length>0);
            const approvers=triaged?args.approvers:[];
            const suggested=[...new Set([...args.suggestedApprovers,...(triaged?[]:args.approvers)])];
            if(new Set(args.approvers).size!==args.approvers.length || triaged && (approvers.length<1 || args.kind==="conflict" && approvers.length<2))fail("VALIDATION_ERROR","Conflicts need at least two distinct named approvers");
            for(const user of [...approvers,...suggested,args.owner])await activeUser(tx,user);
            await sourceCheck(tx,args.sources);
            if(args.documentMode==="new"&&args.recordId)fail("VALIDATION_ERROR","A new document cannot target an existing record. Amend that master or revise its pending first wording.");
            // Serializes subject checks with every route that creates a document.
            if(args.documentMode==="new")await tx.query("SELECT pg_advisory_xact_lock(hashtext('pact.document-subjects'))");
            let record;
            if(args.recordId)record=(await tx.query("SELECT * FROM pact.records WHERE id=$1 FOR UPDATE",[args.recordId])).rows[0];
            const checked=await assessDocument(tx,args);
            requireDocumentPreflight(checked);
            if(!args.recordId)record=(await tx.query("INSERT INTO pact.records(id,slug,title) VALUES($1,$2,$3) RETURNING *",[id(),args.slug,args.title])).rows[0];
            if(!record)fail("NOT_FOUND","Record not found");
            if(record.revision!==args.baseRevision)fail("VERSION_CONFLICT","Record changed; rebase the proposal");
            const waiting=args.recordId?await openCases(tx,record.id):[];
            // A conflict is the one thing that may join a queue: a contradiction has to be recordable whatever
            // else is in flight. Everything else waits, because two cases on one document cannot both apply.
            const blocked=args.kind==="conflict"?waiting.filter(open=>open.kind==="conflict"):waiting;
            if(blocked.length)fail("VALIDATION_ERROR",`${waitingAlready(blocked)} Revise that one to carry this wording, or resolve it first with context.state.`,{proposals:blocked});
            const result=(await tx.query("INSERT INTO pact.proposals(id,record_id,base_revision,kind,body,sources,approvers,owner,next_action,review_on,rationale,document_changes,document_justification) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *",[id(),record.id,args.baseRevision,args.kind,checked.body,JSON.stringify(args.sources),JSON.stringify(approvers),args.owner,args.nextAction,args.reviewOn,args.rationale,JSON.stringify(args.changes??null),JSON.stringify(documentJustification(args))])).rows[0];
            const inherited=record.revision?(await tx.query("SELECT applicability FROM pact.record_revisions WHERE record_id=$1 AND revision=$2",[record.id,record.revision])).rows[0]?.applicability:undefined;
            result.applicability=args.applicability??inherited??{scope:null,components:[]};
            await tx.query("UPDATE pact.proposals SET applicability=$1 WHERE id=$2",[JSON.stringify(result.applicability),result.id]);
            if(suggested.length){await tx.query("UPDATE pact.proposals SET suggested_approvers=$1 WHERE id=$2",[JSON.stringify(suggested),result.id]);result.suggested_approvers=suggested;}
            if(!triaged){
                await tx.query("UPDATE pact.proposals SET state='draft' WHERE id=$1",[result.id]);result.state="draft";
                // Suggesting deciders is not reaching them: the administrators who name them are told a draft is waiting.
                await decisionNotice(tx,actor,result,"decision.drafted",await administrators(tx),{reason:"triage",suggestedApprovers:result.suggested_approvers??[]});
            }
            // A conflict raised over updates already waiting says so, because settling it decides what those updates rebase onto.
            if(waiting.length)result.alsoWaiting=waiting.map(open=>open.decision_key);
            await activity(tx,actor,result.id,"context.propose",result);
            if(triaged)await noticeDeciders(tx,actor,result.id);
            return {...result,preflight:checked};
        });
    });
}
export const reviseInput=caseBody.extend({reviewReportId:z.string().uuid().optional(),rationale:rationale.optional(),proposalId:z.string().uuid(),expectedRevision:z.number().int().positive(),baseRevision:z.number().int().nonnegative(),approvers:z.array(z.string()).min(1).max(20).optional(),reason:z.string().trim().min(1).max(2000),idempotencyKey:z.string()}).strict();
export async function revise(actor:Actor,input:unknown) {
    const args=reviseInput.parse(input);
    return transaction(async tx=>{
        await auth(tx,actor,true);
        return receipt(tx,actorId(actor),"context.revise",args.idempotencyKey,args,async()=>{
            const proposal=(await tx.query("SELECT * FROM pact.proposals WHERE id=$1 FOR UPDATE",[args.proposalId])).rows[0];
            if(!proposal)fail("NOT_FOUND","Proposal not found");
            // A draft nobody has triaged is the sender's to correct; once it is open, reviewers may have read it, so the facilitator revises it.
            const draft=proposal.state==="draft";
            if(!draft&&proposal.state!=="open")fail("VALIDATION_ERROR","Only a draft or an open proposal can be revised");
            if(proposal.revision!==args.expectedRevision)fail("VERSION_CONFLICT","Proposal changed");
            if(actor.userId!==proposal.owner && actor.role!=="admin")fail("FORBIDDEN","Case owner required");
            if(args.approvers && !(await mayNameDeciders(tx,actor)))fail("FORBIDDEN","Changing who decides needs an administrator, or a key with the wiki:decide grant sponsored by one");
            if(draft&&args.approvers)fail("VALIDATION_ERROR","Name the deciders of a draft with context.triage, not context.revise");
            if(!draft&&!args.approvers)await requireReviewPolicy(tx,proposal);
            const approvers=args.approvers??proposal.approvers;
            if(!draft&&(!approvers.length || new Set(approvers).size!==approvers.length || proposal.kind==="conflict"&&approvers.length<2))fail("VALIDATION_ERROR","Invalid approver policy");
            for(const user of [...approvers,args.owner])await activeUser(tx,user);
            await sourceCheck(tx,args.sources);
            const record=(await tx.query("SELECT revision FROM pact.records WHERE id=$1 FOR UPDATE",[proposal.record_id])).rows[0];
            if(record.revision!==args.baseRevision)fail("VERSION_CONFLICT","Record changed; rebase required");
            const justification=documentJustification({...proposal.document_justification,...args});
            const title=(await tx.query("SELECT title FROM pact.records WHERE id=$1",[proposal.record_id])).rows[0].title;
            if(!record.revision)await tx.query("SELECT pg_advisory_xact_lock(hashtext('pact.document-subjects'))");
            const checked=await assessDocument(tx,{...args,...justification,title,recordId:proposal.record_id,documentMode:record.revision?"amend":"new"},proposal.record_id);
            if (args.reviewReportId) {
                const prepared = await readPreparedReview(tx, proposal, await assessStoredProposal(tx, proposal));
                if (!prepared || prepared.id !== args.reviewReportId || !prepared.ready || prepared.used)
                    fail("VERSION_CONFLICT", "This review brief needs an update or contains unresolved choices. Ask the agent to prepare it again.");
                if (checked.body !== proposal.body || args.baseRevision !== proposal.base_revision || args.approvers
                    || args.owner !== proposal.owner || args.nextAction !== proposal.next_action || args.reviewOn !== proposal.review_on
                    || stable(args.sources) !== stable(proposal.sources) || stable(args.applicability ?? proposal.applicability) !== stable(proposal.applicability)
                    || (args.rationale ?? proposal.rationale) !== proposal.rationale || justification.newDocumentReason !== proposal.document_justification?.newDocumentReason
                    || justification.removalReason !== proposal.document_justification?.removalReason || stable(justification.comparedRecords ?? []) !== stable(preparedReferences(prepared)))
                    fail("VALIDATION_ERROR", "Using a review brief only renews its prepared comparison evidence. Edit proposed wording separately.");
            }
            requireDocumentPreflight(checked);
            const result=(await tx.query("UPDATE pact.proposals SET revision=revision+1,policy_revision=policy_revision+$1,base_revision=$2,body=$3,sources=$4,approvers=$5,owner=$6,next_action=$7,review_on=$8,reason=$9,rationale=COALESCE($11,rationale),document_changes=$12,document_justification=$13 WHERE id=$10 RETURNING *",[args.approvers?1:0,args.baseRevision,checked.body,JSON.stringify(args.sources),JSON.stringify(approvers),args.owner,args.nextAction,args.reviewOn,args.reason,proposal.id,args.rationale??null,JSON.stringify(args.changes??null),JSON.stringify(justification)])).rows[0];
            await tx.query("UPDATE pact.proposals SET applicability=$1 WHERE id=$2",[JSON.stringify(args.applicability??proposal.applicability),result.id]);result.applicability=args.applicability??proposal.applicability;
            const carried=await carryVotes(tx,proposal,result.id);
            if(carried.length)result.carriedVotes=carried;
            await activity(tx,actor,proposal.id,"context.revise",{before:proposal,after:result,reason:args.reason,...(args.reviewReportId?{reviewReportId:args.reviewReportId}:{}),...(carried.length?{carriedVotes:carried}:{})});
            if(carried.length){const applied=await applyIfAgreed(tx,actor,proposal.id);if(applied)result.applied=applied;}
            // New wording needs everyone again; a change only to who decides reaches just the newly named.
            const reworded=result.body!==proposal.body||result.base_revision!==proposal.base_revision||JSON.stringify(result.sources)!==JSON.stringify(proposal.sources)||JSON.stringify(result.applicability)!==JSON.stringify(proposal.applicability)||JSON.stringify(result.document_changes)!==JSON.stringify(proposal.document_changes)||JSON.stringify(result.document_justification)!==JSON.stringify(proposal.document_justification)||(result.rationale??null)!==(proposal.rationale??null);
            if(!result.applied)await noticeDeciders(tx,actor,proposal.id,user=>reworded||!proposal.approvers.includes(user));
            return {...result,preflight:checked};
        });
    });
}
export const voteInput=z.object({proposalId:z.string().uuid(),revision:z.number().int().positive(),policyRevision:z.number().int().positive(),baseRevision:z.number().int().nonnegative(),decision:z.enum(["approve","object"]),reason:z.string().max(5000),idempotencyKey:z.string()}).strict();
export async function vote(actor:Actor,input:unknown) {
    const args=voteInput.parse(input);
    return transaction(async tx=>{
        if(actor.serviceId || actor.agentId&&!actor.keyId)fail("FORBIDDEN","A member or explicitly delegated credential must record the decision");
        // Permission changes and revocation lock this same row. Complete this vote
        // before those changes commit, or observe their committed denial.
        if(actor.keyId)await tx.query("SELECT id FROM api_keys WHERE key_id=$1 FOR SHARE",[actor.keyId]);
        await auth(tx,actor);
        if(actor.keyId && !(await tx.query("SELECT 1 FROM api_keys k JOIN api_keys_scopes s ON s.parent_id=k.id WHERE k.key_id=$1 AND s.value='wiki:approve'",[actor.keyId])).rowCount)fail("FORBIDDEN","The sponsor must enable wiki:approve on this credential to record their decision through MCP");
        if(actor.keyId){
            const sponsor=await loadUserById(tx,actor.userId!);
            if(!sponsor || !sessionPrincipalFromRole(sponsor).sectionScopes.includes("documentation"))fail("FORBIDDEN","The sponsor needs current documentation access to delegate a decision");
        }
        // An identity can have credentials sponsored by different members. Each
        // sponsor's decision needs its own receipt, even for the same agent/request.
        const voter=actor.keyId?`${actorId(actor)}:voter:${actor.userId}`:actorId(actor);
        return receipt(tx,voter,"context.vote",args.idempotencyKey,args,async()=>{
            const proposal=(await tx.query("SELECT * FROM pact.proposals WHERE id=$1 FOR UPDATE",[args.proposalId])).rows[0];
            if(!proposal)fail("NOT_FOUND","Proposal not found");
            if(proposal.state!=="open" || proposal.revision!==args.revision || proposal.policy_revision!==args.policyRevision || proposal.base_revision!==args.baseRevision)fail("VERSION_CONFLICT","Review the current proposal revision");
            await requireReviewPolicy(tx,proposal);
            if(!proposal.approvers.includes(actor.userId))fail("FORBIDDEN","You are not a named approver");
            const record=(await tx.query("SELECT revision FROM pact.records WHERE id=$1",[proposal.record_id])).rows[0];
            if(record.revision!==args.baseRevision)fail("VERSION_CONFLICT","The target record changed");
            if(args.decision==="approve")requireDocumentPreflight(await assessStoredProposal(tx,proposal));
            const result=(await tx.query("INSERT INTO pact.votes(id,proposal_id,revision,policy_revision,base_revision,user_id,decision,reason,key_id,agent_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *",[id(),proposal.id,args.revision,args.policyRevision,args.baseRevision,actor.userId,args.decision,args.reason,actor.keyId??null,actor.agentId??null])).rows[0];
            await activity(tx,actor,proposal.id,"context.vote",result);
            if(args.decision==="object")result.notified=await objectionReachesPeople(tx,actor,proposal,result);
            // The agreement is the decision; writing it to the document is the consequence. When this
            // approval is the last one the confirmed policy needs, the wording becomes the document's next
            // version in this same transaction, so wording everyone has already agreed to never sits
            // waiting for someone to remember to apply it. An objection, an approval still missing or a
            // baseline that has moved leaves the decision open exactly as before.
            if(args.decision==="approve"&&!(await missingApprovals(tx,proposal)).missing.length)result.applied=await applyAgreement(tx,actor,proposal);
            return result;
        });
    });
}
/** An objection puts the next move with the decision's owner, who has to revise the wording, and with the people
 *  whose work waits on it. The owner is notified, and every task the decision blocks gets an activity entry that
 *  its assignee and followers are notified of. The task keeps its status: it is still waiting on the decision,
 *  and tasks.get and tasks.list now show the objection standing on it. */
async function objectionReachesPeople(tx:Transaction,actor:Actor,proposal:StoredProposal&{owner:string},vote:{id:string;user_id:string;reason:string}) {
    const detail={voteId:vote.id,objectedBy:vote.user_id,objection:vote.reason,revision:proposal.revision};
    await decisionNotice(tx,actor,proposal,"decision.objected",[proposal.owner],{reason:"owner",...detail});
    const tasks=(await tx.query(`SELECT t.id,t.board_id,t.task_key FROM pact.task_decisions d JOIN pact.tasks t ON t.id=d.task_id AND NOT t.archived
        JOIN pact.boards b ON b.id=t.board_id AND NOT b.archived WHERE d.proposal_id=$1 AND d.blocking ORDER BY t.task_key`,[proposal.id])).rows as {id:string;board_id:string;task_key:string}[];
    for(const task of tasks)await event(tx,actor,task.board_id,task.id,"decision.objected",{proposalId:proposal.id,decisionKey:proposal.decision_key,owner:proposal.owner,...detail});
    return {owner:proposal.owner,tasks:tasks.map(task=>task.task_key)};
}
type StoredProposal=CheckedProposal&{id:string;state:string;kind:string;revision:number;policy_revision:number;approvers:string[];sources:unknown;applicability:unknown;decision_key:string};
/** Naming who decides should be cheap to correct. A change that leaves everything the deciders read
 *  untouched (wording, sources, baseline, applicability and the stated reason) moves the revision but not
 *  the question, so each remaining approver's latest vote is carried to the new revision instead of being
 *  voided. Someone no longer named loses their vote, and any change a decider would read voids them all,
 *  as before. Carried votes are new rows at the new revision; the returned list, recorded in the receipt
 *  and the activity log, names each one and the vote it came from. */
export async function carryVotes(tx:Transaction,before:StoredProposal&{rationale?:string|null},afterId:string) {
    if(before.state!=="open")return [];
    const after=(await tx.query("SELECT * FROM pact.proposals WHERE id=$1",[afterId])).rows[0];
    const same=(a:unknown,b:unknown)=>JSON.stringify(a??null)===JSON.stringify(b??null);
    if(after.state!=="open"||after.body!==before.body||after.base_revision!==before.base_revision||!same(after.sources,before.sources)||!same(after.applicability,before.applicability)||!same(after.document_changes,before.document_changes)||!same(after.document_justification,before.document_justification)||(after.rationale??null)!==(before.rationale??null))return [];
    const votes=(await tx.query("SELECT DISTINCT ON(user_id) * FROM pact.votes WHERE proposal_id=$1 AND revision=$2 AND policy_revision=$3 AND base_revision=$4 ORDER BY user_id,created_at DESC,id DESC",[before.id,before.revision,before.policy_revision,before.base_revision])).rows;
    const carried:{userId:string;decision:string;fromVoteId:string;voteId:string}[]=[];
    for(const vote of votes) {
        if(!after.approvers.includes(vote.user_id))continue;
        const voteId=id();
        await tx.query("INSERT INTO pact.votes(id,proposal_id,revision,policy_revision,base_revision,user_id,decision,reason,key_id,agent_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",[voteId,after.id,after.revision,after.policy_revision,after.base_revision,vote.user_id,vote.decision,vote.reason,vote.key_id,vote.agent_id]);
        carried.push({userId:vote.user_id,decision:vote.decision,fromVoteId:vote.id,voteId});
    }
    return carried;
}
/** A decision put up for agreement reaches each named decider who has still to agree, once. `only` narrows
 *  that to the people a change actually concerns, so renaming one decider does not remind the rest. */
export async function noticeDeciders(tx:Transaction,actor:Actor,proposalId:string,only:(user:string)=>boolean=()=>true) {
    const proposal=(await tx.query("SELECT * FROM pact.proposals WHERE id=$1",[proposalId])).rows[0];
    if(!proposal||proposal.state!=="open")return;
    if((await tx.query(`SELECT 1 FROM pact.proposals p WHERE p.id=$1 AND ${currentObjectionSQL}`,[proposalId])).rowCount)return;
    const {missing}=await missingApprovals(tx,proposal);
    await decisionNotice(tx,actor,proposal,"decision.review",missing.filter(only),{reason:"decider",rationale:proposal.rationale??null});
}
/** Who has still to approve this exact wording, policy and baseline, and the votes read to say so. A vote
 *  counts only for the revision it was cast on, so a rewording empties the list again. */
async function missingApprovals(tx:Transaction,proposal:StoredProposal) {
    const votes=(await tx.query("SELECT DISTINCT ON(user_id) * FROM pact.votes WHERE proposal_id=$1 AND revision=$2 AND policy_revision=$3 AND base_revision=$4 ORDER BY user_id,created_at DESC,id DESC",[proposal.id,proposal.revision,proposal.policy_revision,proposal.base_revision])).rows;
    return {votes,missing:proposal.approvers.filter(user=>!votes.some(v=>v.user_id===user&&v.decision==="approve"))};
}
/** Write the agreed wording as the document's next version. The authority is the policy an administrator
 *  confirmed and the votes already cast, so the same checks, the same receipt and the same events run
 *  whether the last approval reached this or a caller asked for it. */
/** Apply a decision whose named approvers have all agreed, when a change of deciders is what completed it:
 *  taking off the one person who had not yet agreed leaves an agreement, and agreement applies itself. */
export async function applyIfAgreed(tx:Transaction,actor:Actor,proposalId:string) {
    const proposal=(await tx.query("SELECT * FROM pact.proposals WHERE id=$1",[proposalId])).rows[0];
    if(proposal.state!=="open"||(await missingApprovals(tx,proposal)).missing.length)return undefined;
    const record=(await tx.query("SELECT revision FROM pact.records WHERE id=$1",[proposal.record_id])).rows[0];
    if(record.revision!==proposal.base_revision)return undefined;
    return applyAgreement(tx,actor,proposal);
}
async function applyAgreement(tx:Transaction,actor:Actor,proposal:StoredProposal) {
    if(proposal.state!=="open")fail("VALIDATION_ERROR","Proposal is not open");
    await requireReviewPolicy(tx,proposal);
    const record=(await tx.query("SELECT * FROM pact.records WHERE id=$1 FOR UPDATE",[proposal.record_id])).rows[0];
    if(record.revision!==proposal.base_revision)fail("VERSION_CONFLICT","Target changed; rebase and renew approvals");
    if(!record.revision)await tx.query("SELECT pg_advisory_xact_lock(hashtext('pact.document-subjects'))");
    const checked=await assessStoredProposal(tx,proposal);
    requireDocumentPreflight(checked);
    const approvers:string[]=proposal.approvers;
    for(const user of approvers)await activeUser(tx,user);
    const {votes,missing}=await missingApprovals(tx,proposal);
    if(missing.length)fail("FORBIDDEN","Every required person must approve this revision");
    const receiptId=id(), revision=record.revision+1;
    await tx.query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification,receipt_id) VALUES($1,$2,$3,$4,'approved',$5)",[record.id,revision,checked.body,JSON.stringify(proposal.sources),receiptId]);
    await tx.query("UPDATE pact.record_revisions SET applicability=$1 WHERE record_id=$2 AND revision=$3",[JSON.stringify(proposal.applicability),record.id,revision]);
    await tx.query("UPDATE pact.records SET revision=$1 WHERE id=$2",[revision,record.id]);
    const result=(await tx.query("INSERT INTO pact.applications(id,proposal_id,record_id,revision,evidence) VALUES($1,$2,$3,$4,$5) RETURNING *",[receiptId,proposal.id,record.id,revision,JSON.stringify({proposalRevision:proposal.revision,policyRevision:proposal.policy_revision,baseRevision:proposal.base_revision,approvers,votes,sources:proposal.sources,applicability:proposal.applicability})])).rows[0];
    await tx.query("UPDATE pact.proposals SET state='applied',next_action='Applied' WHERE id=$1",[proposal.id]);
    // Knowledge changed, so anything following this document is told in the same transaction.
    await recordPublished(tx,actor,{recordId:record.id,slug:record.slug,title:record.title,revision,classification:"approved",receiptId,contentHash:sha256Text(proposal.body)});
    await decisionApplied(tx,actor,{decisionKey:proposal.decision_key,proposalId:proposal.id,recordId:record.id,appliedRevision:revision,applicationId:receiptId});
    // The decision is settled, so the work it was holding becomes workable again in the same transaction.
    const released=await releaseTasksFor(tx,actor,proposal.id);
    if(released.length)result.released=released;
    await activity(tx,actor,proposal.id,"context.apply",{...result,released});
    return result;
}
export const applyInput=z.object({proposalId:z.string().uuid(),expectedRevision:z.number().int().positive(),idempotencyKey:z.string()}).strict();
export async function apply(actor:Actor,input:unknown) {
    const args=applyInput.parse(input);
    return transaction(async tx=>{
        await auth(tx,actor,true);
        return receipt(tx,actorId(actor),"context.apply",args.idempotencyKey,args,async()=>{
            const proposal=(await tx.query("SELECT * FROM pact.proposals WHERE id=$1 FOR UPDATE",[args.proposalId])).rows[0];
            if(!proposal)fail("NOT_FOUND","Proposal not found");
            if(proposal.revision!==args.expectedRevision)fail("VERSION_CONFLICT","Proposal changed");
            // The last approval applies the decision itself, so by the time a caller asks the work is
            // usually already done. Its receipt is the answer, rather than an error.
            const existing=(await tx.query("SELECT * FROM pact.applications WHERE proposal_id=$1",[proposal.id])).rows[0];if(existing)return existing;
            return applyAgreement(tx,actor,proposal);
        });
    });
}
export const stateInput=z.object({proposalId:z.string().uuid(),expectedRevision:z.number().int().positive(),state:z.enum(["rejected","deferred","dismissed","duplicate","open"]),reason:z.string().trim().min(1).max(5000),reviewOn:date.nullable(),nextAction:z.string().trim().min(1).max(2000),idempotencyKey:z.string()}).strict();
export async function setState(actor:Actor,input:unknown) {
    const args=stateInput.parse(input);
    if(args.state==="deferred"&&!args.reviewOn)fail("VALIDATION_ERROR","Deferral requires a review date");
    return transaction(async tx=>{
        await auth(tx,actor,true);
        return receipt(tx,actorId(actor),"context.state",args.idempotencyKey,args,async()=>{
            const old=(await tx.query("SELECT * FROM pact.proposals WHERE id=$1 FOR UPDATE",[args.proposalId])).rows[0];
            if(!old)fail("NOT_FOUND","Proposal not found");
            if(old.state==="applied")fail("VALIDATION_ERROR","Create a follow-up proposal for an applied decision");
            if(old.revision!==args.expectedRevision)fail("VERSION_CONFLICT","Proposal changed");
            if(actor.userId!==old.owner && actor.role!=="admin")fail("FORBIDDEN","Case owner required");
            if(args.state==="open")await requireReviewPolicy(tx,old);
            if(["open","deferred"].includes(args.state)&&["duplicate","dismissed","rejected"].includes(old.state))await requireSubjectActivation(tx,old.record_id);
            const result=(await tx.query("UPDATE pact.proposals SET state=$1,reason=$2,review_on=$3,next_action=$4,revision=revision+1 WHERE id=$5 RETURNING *",[args.state,args.reason,args.reviewOn,args.nextAction,old.id])).rows[0];
            // Closing a decision without applying it settles it too, so it stops holding work. Deferring and
            // reopening leave it open, and the tasks waiting on it stay where they are.
            const released=["rejected","dismissed","duplicate"].includes(args.state)?await releaseTasksFor(tx,actor,old.id):[];
            if(released.length)result.released=released;
            await activity(tx,actor,old.id,"context.state",{before:old,after:result,released});return result;
        });
    });
}
/** Published so a caller is told the selectors before it sends one that does not exist. */
export const readContextInput=z.object({area:z.enum(["sources","records","review","changes"]),summary:z.boolean().default(false),excerptLength:z.number().int().min(100).max(2000).default(2000),history:z.boolean().default(false),archived:z.boolean().default(false),sort:z.enum(["title","recent"]).default("title"),search:z.string().max(500).default(""),id:z.string().uuid().optional(),slug:z.string().trim().min(1).max(200).optional(),key:z.string().trim().max(40).optional(),revision:z.number().int().positive().optional(),offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(200).default(50),states:z.array(z.enum(["draft","open","deferred","rejected","dismissed","duplicate","applied"])).max(7).optional(),approvers:z.array(z.string().max(100)).max(20).optional(),awaiting:z.string().max(100).optional()}).strict();
export async function readContext(actor:Actor,input:unknown) {
    const args=readContextInput.parse(input);
    if(args.key&&args.area!=="review")fail("VALIDATION_ERROR","A decision key reads one decision: use area review");
    if(args.slug&&args.area!=="records")fail("VALIDATION_ERROR","A slug reads one document: use area records. Sources carry no slug; read one by id.");
    return transaction(async tx=>{
        await auth(tx,actor);
        // A slug is the identifier people and configuration files use. It selects one document exactly as an
        // id does; recordId stays the stable pin, because a slug can be renamed.
        const selectedId=args.slug?((await tx.query("SELECT id FROM pact.records WHERE slug=$1",[args.slug])).rows[0]?.id??fail("NOT_FOUND",`No document has the slug ${args.slug}`)):args.id;
        if(args.area==="sources"){const rows=(await tx.query("SELECT "+(args.summary&&!selectedId?"s.id,s.revision,s.title,s.provenance,s.content_hash,s.actor,s.created_at,left(s.body,"+args.excerptLength+") AS excerpt":"s.*")+", 1 AS current_revision FROM pact.sources s WHERE ($1::uuid IS NULL OR id=$1) AND ($2::int IS NULL OR revision=$2) AND ($2::int IS NOT NULL OR revision=1) AND (title ILIKE $3 OR body ILIKE $3) ORDER BY created_at DESC,id LIMIT $4 OFFSET $5",[selectedId,args.revision,`%${args.search}%`,args.limit,args.offset])).rows;const links=await sourceDocuments(tx,rows.map(row=>row.id));for(const row of rows){row.documents=links.get(row.id)??[];if(args.summary&&!selectedId)delete row.body;}return rows;}
        if(args.area==="records"){const rows=(await tx.query("SELECT r.*,"+(args.summary&&!selectedId?"left(v.body,"+args.excerptLength+") AS excerpt":"v.body")+",v.sources,v.applicability,v.classification,v.receipt_id,v.revision AS selected_revision,v.created_at AS revision_created_at,EXISTS(SELECT 1 FROM pact.proposals p WHERE p.record_id=r.id AND p.kind='conflict' AND p.state='open') AS conflicted,(SELECT count(*)::int FROM pact.proposals p WHERE p.record_id=r.id AND p.state IN ('draft','open','deferred')) AS pending_review,(SELECT m.title FROM pact.records m WHERE m.id=r.merged_into) AS merged_into_title FROM pact.records r LEFT JOIN pact.record_revisions v ON v.record_id=r.id AND ($2::int IS NOT NULL AND v.revision=$2 OR $2::int IS NULL AND ($6 OR v.revision=r.revision)) WHERE ($1::uuid IS NULL OR r.id=$1) AND ($6 OR $1::uuid IS NOT NULL OR r.revision>0) AND ($7 OR $1::uuid IS NOT NULL OR r.archived_at IS NULL) AND (r.title ILIKE $3 OR v.body ILIKE $3) ORDER BY "+(args.sort==="recent"?"v.created_at DESC NULLS LAST,":"")+"r.title,r.id,v.revision DESC LIMIT $4 OFFSET $5",[selectedId,args.revision,`%${args.search}%`,args.limit,args.offset,args.history,args.archived])).rows;
            if(selectedId && rows.length){
                const originals=await tx.query(`SELECT refs.ord::int AS pos,s.id AS "sourceId",s.title,s.created_at,s.provenance->>'originPath' AS origin
                    FROM (SELECT DISTINCT r.ord,source.value->>'sourceId' AS source_id
                        FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY AS r(items,ord)
                        CROSS JOIN LATERAL jsonb_array_elements(r.items) AS source) refs
                    JOIN pact.sources s ON s.revision=1 AND s.id::text=refs.source_id
                    ORDER BY refs.ord,s.created_at`,[JSON.stringify(rows.map(row=>row.sources??[]))]);
                const history=(await tx.query("SELECT id,actor,created_at,data FROM pact.context_activity WHERE operation='context.rename' AND data->>'recordId'=$1 ORDER BY created_at,id",[selectedId])).rows;
                for(const row of rows){row.originals=[];row.metadata_history=history;}
                for(const {pos,...source} of originals.rows)rows[pos-1].originals.push(source);
            }
            return rows;
        }
        if(args.area==="changes")return (await tx.query("SELECT a.*,r.title FROM pact.applications a JOIN pact.records r ON r.id=a.record_id WHERE ($5::uuid IS NULL OR a.id=$5) AND ($3='' OR r.title ILIKE $4) ORDER BY a.created_at DESC,a.id LIMIT $1 OFFSET $2",[args.limit,args.offset,args.search,`%${args.search}%`,args.id??null])).rows;
        // Review cases: optionally only some states, only cases a named person decides, or only open cases still waiting for one person's approval of the current revision. Each applied case carries its decision receipt.
        const proposals=(await tx.query(`SELECT p.*,r.title,r.slug,r.category,r.revision AS record_revision,v.body AS base_body,v.applicability AS base_applicability,a.id AS application_id,a.created_at AS applied_at,a.revision AS applied_revision,a.evidence AS application_evidence FROM pact.proposals p JOIN pact.records r ON r.id=p.record_id LEFT JOIN pact.record_revisions v ON v.record_id=p.record_id AND v.revision=p.base_revision LEFT JOIN pact.applications a ON a.proposal_id=p.id WHERE ($1::uuid IS NULL OR p.id=$1) AND ($5 OR $1::uuid IS NOT NULL OR $9::text IS NOT NULL OR $6::text[] IS NOT NULL OR p.state IN ('draft','open','deferred')) AND ($6::text[] IS NULL OR p.state=ANY($6::text[])) AND ($7::text[] IS NULL OR p.approvers ?| $7::text[]) AND ($8::text IS NULL OR ${awaitingDecisionSQL("$8")}) AND ($9::text IS NULL OR upper(p.decision_key)=upper($9)) AND (r.title ILIKE $2 OR p.body ILIKE $2) ORDER BY p.created_at DESC,p.id LIMIT $3 OFFSET $4`,[args.id,`%${args.search}%`,args.limit,args.offset,args.history,args.states??null,args.approvers??null,args.awaiting??null,args.key??null])).rows;
        // The work a decision holds up, read from the link rows in one query for the whole page. Only boards the
        // caller may read are shown: a key sees the boards its allowlist names, the same list boards.list
        // returns it, and a person sees every board.
        const mayReadTasks=!actor.keyId||actor.scopes?.includes("tasks:read");
        const keyBoards=mayReadTasks&&actor.keyId?await keyBoardIds(tx,actor.keyId):null;
        const linked=mayReadTasks&&proposals.length?(await tx.query("SELECT d.proposal_id,d.blocking,t.id,t.task_key,t.board_id,t.data->>'title' AS title,t.data->>'assigneeId' AS \"assigneeId\",t.data->>'statusId' AS \"statusId\",t.data->>'priorityId' AS \"priorityId\",t.data->>'dueDate' AS \"dueDate\" FROM pact.task_decisions d JOIN pact.tasks t ON t.id=d.task_id WHERE d.proposal_id=ANY($1::uuid[]) AND NOT t.archived AND ($2::jsonb IS NULL OR $2::jsonb ? t.board_id::text) ORDER BY t.task_number",[proposals.map(p=>p.id),keyBoards?JSON.stringify(keyBoards):null])).rows:[];
        for(const p of proposals) {
            p.tasks=linked.filter((row:{proposal_id:string})=>row.proposal_id===p.id).map(({proposal_id,...task}:{proposal_id:string})=>task);
            // A case whose document has moved on cannot be approved or applied on this baseline: it needs a rebase
            // first, and any approval already collected is void. Saying so here stops a reader casting a vote that fails.
            p.stale=["draft","open","deferred"].includes(p.state)&&p.record_revision!==p.base_revision;
            if((args.id||args.key)&&["draft","open","deferred"].includes(p.state))p.preflight=await assessStoredProposal(tx,p);
            if(args.id||args.key)p.prepared_review=await readPreparedReview(tx,p,p.preflight);
        }
        if(proposals.length){
            const ids=proposals.map(p=>p.id);
            const votes=(await tx.query("SELECT * FROM pact.votes WHERE proposal_id=ANY($1::uuid[]) ORDER BY created_at,id",[ids])).rows;
            const activity=(await tx.query(args.summary&&!args.id&&!args.key
                ? "SELECT DISTINCT ON (proposal_id) proposal_id,operation,actor FROM pact.context_activity WHERE proposal_id=ANY($1::uuid[]) AND operation IN ('context.propose','context.update') ORDER BY proposal_id,created_at,id"
                : "SELECT * FROM pact.context_activity WHERE proposal_id=ANY($1::uuid[]) ORDER BY created_at,id",[ids])).rows;
            const byProposal=(rows:typeof votes)=>{const grouped=new Map<string,typeof rows>();for(const row of rows){const items=grouped.get(row.proposal_id)??[];items.push(row);grouped.set(row.proposal_id,items);}return grouped;};
            const voteGroups=byProposal(votes),activityGroups=byProposal(activity);
            for(const p of proposals){p.votes=voteGroups.get(p.id)??[];p.activity=activityGroups.get(p.id)??[];}
        }
        for(const p of proposals){
            p.proposer=p.activity.find((a:{operation:string})=>["context.propose","context.update"].includes(a.operation))?.actor??null;
            if(args.summary&&!args.id&&!args.key){p.change_summary=changeSummary(p.base_body,p.body);delete p.body;delete p.base_body;delete p.activity;delete p.application_evidence;p.votes=p.votes.filter((v:{revision:number;policy_revision:number;base_revision:number})=>v.revision===p.revision&&v.policy_revision===p.policy_revision&&v.base_revision===p.base_revision);}
        }
        return proposals;
    });
}
