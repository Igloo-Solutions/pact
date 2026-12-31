import { z } from "zod";
import { transaction, receipt, fail, id, type Transaction } from "../db";
import { authorize, actorId, type Actor } from "../identity";
import { freshness } from "../integrations/repositories";
import { githubConfigured } from "../integrations/github-client";
import { auth } from "./service";
import { inEnvironment } from "../../lib/architecture-block";
import { ARCHITECTURE_TEMPLATE, REVIEW_AFTER_DAYS, parseArchitecture, type ArchitectureMap } from "./architecture-map";

/** One question, one answer: what this project is made of, where each part runs and what is not known. The map is the
 *  applied wording of one chosen document (see architecture-map.ts). What PACT can check for itself is laid beside it:
 *  whether the map is due a review, whether the documents it cites have moved on, and which connected repositories it
 *  leaves out. PACT never looks at the running systems, so liveDeploymentVerified is always false. */
export const architectureInput = z.object({ environment: z.string().trim().min(1).max(200).optional() }).strict();
export const setArchitectureInput = z.object({ recordId: z.string().uuid().nullable(), expectedVersion: z.number().int().positive(), idempotencyKey: z.string().min(1).max(200) }).strict();

type DocumentRow = { id: string; title: string; slug: string; revision: number; archived_at: string | null; body: string; classification: string; conflicted: boolean; pending: number };
const readDocument = async (tx: Transaction, recordId: string) => (await tx.query(`SELECT r.id,r.title,r.slug,r.revision,r.archived_at,v.body,v.classification,
    EXISTS(SELECT 1 FROM pact.proposals p WHERE p.record_id=r.id AND p.kind='conflict' AND p.state='open') AS conflicted,
    (SELECT count(*)::int FROM pact.proposals p WHERE p.record_id=r.id AND p.state IN ('draft','open','deferred')) AS pending
    FROM pact.records r JOIN pact.record_revisions v ON v.record_id=r.id AND v.revision=r.revision WHERE r.id=$1`, [recordId])).rows[0] as DocumentRow | undefined;
const cite = (d: DocumentRow) => ({ recordId: d.id, title: d.title, slug: d.slug, revision: d.revision, classification: d.classification, openDecisions: d.pending, href: `/knowledge?id=${d.id}&revision=${d.revision}` });
const settings = async (tx: Transaction) => (await tx.query("SELECT architecture_record_id,version FROM pact.instance_settings WHERE id")).rows[0] as { architecture_record_id: string | null; version: number };

/** What a task briefing says about the map: that there is one, and where. */
export async function architecturePointer(tx: Transaction) {
    const { architecture_record_id: recordId } = await settings(tx);
    const row = recordId ? (await tx.query("SELECT title,revision FROM pact.records WHERE id=$1 AND archived_at IS NULL", [recordId])).rows[0] : undefined;
    return row ? { recordId, title: row.title as string, revision: row.revision as number, read: "context.architecture" } : null;
}

type RepositoryEvidence = { repository: string; connected: boolean; syncedAt?: string | null; freshness?: string };
/** Connected repositories, for callers who may read delivery evidence; null for a key without tasks:read. */
async function connectedRepositories(tx: Transaction, actor: Actor) {
    if (actor.keyId && !(await tx.query("SELECT 1 FROM api_keys k JOIN api_keys_scopes s ON s.parent_id=k.id AND s.value='tasks:read' WHERE k.key_id=$1", [actor.keyId])).rowCount) return null;
    return (await tx.query("SELECT full_name,enabled,error,synced_at FROM pact.repositories WHERE enabled ORDER BY full_name")).rows as { full_name: string; enabled: boolean; error: string | null; synced_at: string | null }[];
}

/** The map as one environment sees it. An id is matched before a name, since one environment's name can be another's id. */
function narrowed(map: ArchitectureMap, environment?: string): ArchitectureMap & { notInEnvironment: string[] } {
    if (!environment) return { ...map, notInEnvironment: [] };
    const wanted = environment.toLowerCase(), byId = map.environments.filter(e => e.id === wanted), found = byId.length ? byId : map.environments.filter(e => e.name.toLowerCase() === wanted);
    if (found.length !== 1) fail("VALIDATION_ERROR", `${found.length ? "More than one environment is called that" : "The map has no such environment"}. Use one of these ids: ${map.environments.map(e => e.id).join(", ")}`);
    const { placements, components, connections, notInEnvironment } = inEnvironment(map, found[0].id);
    return { ...map, environments: found, placements, components, connections, notInEnvironment };
}

export async function readArchitecture(actor: Actor, input: unknown) {
    const args = architectureInput.parse(input ?? {});
    return transaction(async tx => {
        await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        await auth(tx, actor);
        const { architecture_record_id: recordId, version } = await settings(tx), base = { settingsVersion: version, liveDeploymentVerified: false as const };
        const document = recordId ? await readDocument(tx, recordId) : undefined;
        if (!document) return { state: "unconfigured" as const, ...base, template: ARCHITECTURE_TEMPLATE, next: "Nobody has recorded this project's architecture yet. Write the map from what you can verify into a document with a pact-architecture block (context.propose or context.update), then an administrator chooses that document with instance.set_architecture. Do not guess: list what you could not confirm under unknowns." };
        const parsed = parseArchitecture(document.body);
        if (!parsed.map) return { state: "invalid" as const, ...base, document: cite(document), problems: parsed.problems, next: "Correct the map with context.update on this document." };
        const map = parsed.map, shown = narrowed(map, args.environment), gaps: string[] = [];

        if (document.archived_at) gaps.push("The document holding this map is archived.");
        if (document.conflicted) gaps.push("An open conflict contests this document.");
        if (document.classification !== "approved") gaps.push("This map has not been through review.");
        const age = Math.floor((Date.now() - Date.parse(`${map.verifiedOn}T00:00:00Z`)) / 86_400_000), reviewDue = age >= REVIEW_AFTER_DAYS;
        // Somebody east of UTC can write tomorrow's date honestly, so only a later one is called out.
        if (age < -1) gaps.push(`The map says it was checked on ${map.verifiedOn}, which is in the future.`);
        if (reviewDue) gaps.push(`The map was last checked on ${map.verifiedOn}, ${age} days ago. Confirm it before relying on it.`);

        const held = new Map(((await tx.query("SELECT id,title,revision,archived_at FROM pact.records WHERE id=ANY($1::uuid[])", [map.documents.map(d => d.recordId)])).rows as { id: string; title: string; revision: number; archived_at: string | null }[]).map(r => [r.id, r]));
        const documents = map.documents.map(d => {
            const now = held.get(d.recordId), status = !now ? "missing" : now.archived_at ? "archived" : now.revision < d.revision ? "missing" : now.revision > d.revision ? "superseded" : "current";
            return { ...d, title: now?.title ?? null, currentRevision: now?.revision ?? null, status, href: now ? `/knowledge?id=${d.recordId}` : null };
        });
        for (const d of documents) if (d.status !== "current") gaps.push(`${d.title ?? "A cited document"} ${d.status === "superseded" ? `has changed since the map cited revision ${d.revision}` : d.status === "archived" ? "has been archived" : "is not in PACT at the cited revision"}.`);

        // Named repositories are the map's own words; what PACT adds is only whether each is connected, and how fresh.
        const connected = await connectedRepositories(tx, actor), byName = new Map(connected?.map(r => [r.full_name.toLowerCase(), r]));
        const named = [...new Map(shown.components.flatMap(c => c.repositories).reverse().map(r => [r.repository.toLowerCase(), r.repository])).values()].sort();
        const repositories: RepositoryEvidence[] | null = connected && named.map(repository => { const r = byName.get(repository.toLowerCase()); return r ? { repository, connected: true, syncedAt: r.synced_at, freshness: freshness(r, r.synced_at) } : { repository, connected: false }; });
        const everywhere = new Set(map.components.flatMap(c => c.repositories).map(r => r.repository.toLowerCase()));
        const unmappedRepositories = connected?.filter(r => !everywhere.has(r.full_name.toLowerCase())).map(r => r.full_name) ?? null;
        if (!connected) gaps.push("Repository evidence needs the tasks:read grant.");
        else {
            if (unmappedRepositories?.length) gaps.push(`Connected repositories the map does not place: ${unmappedRepositories.join(", ")}.`);
            if (connected.length) { const missing = repositories!.filter(r => !r.connected).map(r => r.repository); if (missing.length) gaps.push(`Repositories the map names that are not connected to PACT: ${missing.join(", ")}.`); }
        }
        const placed = new Set(map.placements.map(p => p.component)), unplaced = map.components.filter(c => !placed.has(c.id)).map(c => c.name);
        if (unplaced.length) gaps.push(`The map does not say where these run: ${unplaced.join(", ")}.`);

        return {
            state: "ready" as const, ...base, document: cite(document), verifiedOn: map.verifiedOn, reviewDue, maintainer: map.maintainer, summary: map.summary ?? null,
            allEnvironments: map.environments, environments: shown.environments, components: shown.components, placements: shown.placements, connections: shown.connections, notInEnvironment: shown.notInEnvironment,
            documents, unknowns: map.unknowns, repositories, unmappedRepositories, githubConfigured: githubConfigured(), gaps,
        };
    });
}
export type ArchitectureResult = Awaited<ReturnType<typeof readArchitecture>>;

/** Chooses the document that holds the map, or none. An administrator does this, or an agent acting for one. */
export async function setArchitecture(actor: Actor, input: unknown) {
    const args = setArchitectureInput.parse(input);
    return transaction(async tx => {
        await authorize(tx, actor, true, undefined, true, "wiki", "wiki:write");
        await auth(tx, actor, true);
        return receipt(tx, actorId(actor), "instance.set_architecture", args.idempotencyKey, args, async () => {
            if (args.recordId) {
                const document = await readDocument(tx, args.recordId);
                if (!document || document.archived_at) fail("NOT_FOUND", "Choose a current document");
                const parsed = parseArchitecture(document.body);
                if (!parsed.map) fail("VALIDATION_ERROR", `${document.title} has no usable architecture map: ${parsed.problems.join(" ")}`, { problems: parsed.problems });
            }
            const before = await settings(tx);
            const row = (await tx.query("UPDATE pact.instance_settings SET architecture_record_id=$1,version=version+1 WHERE id AND version=$2 RETURNING architecture_record_id AS \"recordId\",version", [args.recordId, args.expectedVersion])).rows[0];
            if (!row) fail("VERSION_CONFLICT", "Instance settings changed. Read context.architecture again and retry with its settingsVersion.");
            await tx.query("INSERT INTO pact.context_activity(id,proposal_id,actor,operation,data) VALUES($1,NULL,$2,'instance.set_architecture',$3)", [id(), actorId(actor), JSON.stringify({ recordId: args.recordId, previousRecordId: before.architecture_record_id })]);
            return row as { recordId: string | null; version: number };
        });
    });
}
