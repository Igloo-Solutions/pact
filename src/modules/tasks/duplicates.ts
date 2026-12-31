import { z } from "zod";
import type { Transaction } from "../db";

/** Reasons a new task is not a duplicate, keyed by the task key or ID of each open task it was matched against. */
export const notDuplicateReasons = z.record(z.string().min(1).max(200), z.string().trim().min(1).max(1000))
    .refine(reasons => Object.keys(reasons).length <= 50, "Give at most 50 reasons");

/** A title that shares this share of its words with an open task's title is held until the caller says why it differs. */
export const TITLE_HOLD = 0.6;
/** Title and description this similar to an open task's is reported as a warning; the save goes ahead. */
export const BODY_WARN = 0.35;
const MAX_BODY_WARNINGS = 5;

/** Words that say nothing about which piece of work a title names. */
const STOP = new Set(("a an and are as at be by for from has have in into is it its of on or that the this to was were will with " +
    "when what which who why how not no do does can should would could we you i our your their they them there then than so").split(" "));

export function words(text: string): string[] {
    return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(word => (word.length > 1 || /d/.test(word)) && !STOP.has(word));
}

export type Candidate = { id: string; key: string; title: string; description: string; statusId: string };
export type DuplicateMatch = { id: string; key: string; title: string; statusId: string; match: "title" | "body"; score: number };

/** The share of the new title's distinct words that appear in the other title. */
export function titleScore(title: string, other: string): number {
    const mine = new Set(words(title));
    if (!mine.size) return 0;
    const theirs = new Set(words(other));
    let shared = 0;
    for (const word of mine) if (theirs.has(word)) shared++;
    return shared / mine.size;
}

function vector(tokens: string[], idf: Map<string, number>) {
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    const weights = new Map<string, number>();
    let norm = 0;
    for (const [token, count] of counts) { const weight = count * (idf.get(token) ?? 0); weights.set(token, weight); norm += weight * weight; }
    return { weights, norm: Math.sqrt(norm) };
}

/** Open tasks on the board that look like the one being created. A title match holds the save; a body match,
 *  TF-IDF cosine over title and description, only warns. Scores round to two places so a result reads plainly. */
export function findDuplicates(task: { title: string; description?: string }, candidates: Candidate[]) {
    const held: DuplicateMatch[] = [];
    const others: Candidate[] = [];
    for (const candidate of candidates) {
        const score = titleScore(task.title, candidate.title);
        if (score >= TITLE_HOLD) held.push({ id: candidate.id, key: candidate.key, title: candidate.title, statusId: candidate.statusId, match: "title", score: Math.round(score * 100) / 100 });
        else others.push(candidate);
    }
    held.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key, "en", { numeric: true }));
    const documents = [words(`${task.title} ${task.description ?? ""}`), ...others.map(c => words(`${c.title} ${c.description}`))];
    const frequency = new Map<string, number>();
    for (const tokens of documents) for (const token of new Set(tokens)) frequency.set(token, (frequency.get(token) ?? 0) + 1);
    const idf = new Map<string, number>();
    for (const [token, count] of frequency) idf.set(token, Math.log((documents.length + 1) / (count + 1)) + 1);
    const mine = vector(documents[0], idf);
    const similar: DuplicateMatch[] = [];
    if (mine.norm) others.forEach((candidate, index) => {
        const theirs = vector(documents[index + 1], idf);
        if (!theirs.norm) return;
        let dot = 0;
        for (const [token, weight] of mine.weights) dot += weight * (theirs.weights.get(token) ?? 0);
        const score = dot / (mine.norm * theirs.norm);
        if (score >= BODY_WARN) similar.push({ id: candidate.id, key: candidate.key, title: candidate.title, statusId: candidate.statusId, match: "body", score: Math.round(score * 100) / 100 });
    });
    similar.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key, "en", { numeric: true }));
    return { held, similar: similar.slice(0, MAX_BODY_WARNINGS) };
}

/** Open tasks on a board: not archived and not in a done or canceled status. The new task's parent is left out,
 *  because a subtask is expected to sound like the task it breaks down. */
export async function openCandidates(tx: Transaction, boardId: string, closedStatuses: string[], parentId?: string | null): Promise<Candidate[]> {
    const rows = (await tx.query(
        `SELECT id::text AS id,task_key AS key,data->>'title' AS title,COALESCE(data->>'description','') AS description,status_id AS "statusId"
         FROM pact.tasks WHERE board_id=$1 AND NOT archived AND NOT (status_id=ANY($2::text[])) AND ($3::text IS NULL OR id::text<>$3)`,
        [boardId, closedStatuses, parentId ?? null])).rows;
    return rows as Candidate[];
}

/** The held matches the caller has not given a reason for. A reason may name a task by key, in any case, or by ID. */
export function unexplained(held: DuplicateMatch[], reasons: Record<string, string> | undefined) {
    const named = new Set(Object.keys(reasons ?? {}).map(key => key.trim().toUpperCase()));
    return held.filter(match => !named.has(match.key.toUpperCase()) && !named.has(match.id.toUpperCase()));
}

/** The reasons that answer a held match, keyed by that task's key, for the create event. */
export function acknowledged(held: DuplicateMatch[], reasons: Record<string, string> | undefined) {
    const entries = Object.entries(reasons ?? {}).map(([key, reason]) => [key.trim().toUpperCase(), reason] as const);
    return held.map(match => ({ key: match.key, id: match.id, reason: entries.find(([key]) => key === match.key.toUpperCase() || key === match.id.toUpperCase())?.[1] ?? "" }));
}
