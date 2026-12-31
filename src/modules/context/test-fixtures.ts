import { comparisonReference } from "../../lib/document-comparisons";
/** Existing contract tests use complete synthetic wording to describe their fixtures.
 * Convert that fixture description to the current line-edit contract before calling a service.
 * Safeguard regressions call the services directly and never use these conveniences. */
import { changesFromText } from "@/lib/document-changes";
import { database } from "../db";
import type { Actor } from "../identity";
import * as context from "./service";
import type { DocumentPreflight } from "./preflight";

const reason = "This is an independent synthetic test subject, separate from the other test fixtures.";
async function newSubject(actor: Actor, title: unknown, body: unknown, recordId?: unknown) {
    const result = await context.preflight(actor, { documentMode: "new", baseRevision: 0, title, body, ...(recordId ? { recordId } : {}), newDocumentReason: reason }) as DocumentPreflight;
    return { newDocumentReason: reason, comparedRecords: result.relatedMasters.map(comparisonReference) };
}
export async function fixtureCapture(actor: Actor, input: Record<string, unknown>) {
    return context.capture(actor, { ...input, ...(input.createDocument ? await newSubject(actor, input.title, input.body) : {}) });
}
export async function fixturePromote(actor: Actor, input: Record<string, unknown>) {
    const source = (await database().query("SELECT title,body FROM pact.sources WHERE id=$1 AND revision=1", [input.sourceId])).rows[0];
    return context.promote(actor, { ...input, ...await newSubject(actor, input.title ?? source?.title, source?.body) });
}
export async function fixturePropose(actor: Actor, input: Record<string, unknown>) {
    if (!input.recordId) return context.propose(actor, { ...input, documentMode: "new", ...await newSubject(actor, input.title, input.body) });
    const baseline = (await database().query("SELECT body FROM pact.record_revisions WHERE record_id=$1 AND revision=$2", [input.recordId, input.baseRevision])).rows[0]?.body ?? "";
    const { body, ...rest } = input;
    return context.propose(actor, { ...rest, documentMode: "amend", changes: changesFromText(baseline, String(body)) });
}
export async function fixtureUpdate(actor: Actor, input: Record<string, unknown>) {
    const record = (await database().query("SELECT title,revision FROM pact.records WHERE id=$1", [input.recordId])).rows[0];
    const revision = input.expectedRevision ?? record?.revision ?? 1;
    if (revision === 0) return context.update(actor, { ...input, expectedRevision: 0, ...await newSubject(actor, record.title, input.body, input.recordId) });
    const baseline = (await database().query("SELECT body FROM pact.record_revisions WHERE record_id=$1 AND revision=$2", [input.recordId, revision])).rows[0]?.body ?? "";
    const { body, ...rest } = input;
    return context.update(actor, { ...rest, expectedRevision: revision, changes: changesFromText(baseline, String(body)) });
}
export async function fixtureRevise(actor: Actor, input: Record<string, unknown>) {
    if (!input.baseRevision) return context.revise(actor, input);
    const proposal = (await database().query("SELECT record_id FROM pact.proposals WHERE id=$1", [input.proposalId])).rows[0];
    const baseline = (await database().query("SELECT body FROM pact.record_revisions WHERE record_id=$1 AND revision=$2", [proposal?.record_id, input.baseRevision])).rows[0]?.body ?? "";
    const { body, ...rest } = input;
    return context.revise(actor, { ...rest, changes: changesFromText(baseline, String(body)) });
}
