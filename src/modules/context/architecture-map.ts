import { z } from "zod";
import { ARCHITECTURE_FENCE } from "../../lib/architecture-block";

/**
 * The architecture map: what this project is built from, where each part runs and how the parts connect. It is written
 * as a fenced `pact-architecture` JSON block inside an ordinary document, so it is reviewed, versioned and decided like
 * any other wording, and the document around it can explain it. Pure: the server, the page and the tests share it.
 */
export { ARCHITECTURE_FENCE };
export const ARCHITECTURE_LIMIT = 64 * 1024;
/** Once a check is this many days old, the map asks to be checked again. */
export const REVIEW_AFTER_DAYS = 90;

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{0,59}$/, "Use lower-case letters, digits and hyphens");
const name = z.string().trim().min(1).max(200), text = z.string().trim().max(2000), list = <T extends z.ZodTypeAny>(item: T, max: number) => z.array(item).max(max).default([]);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine(v => { const at = Date.parse(`${v}T00:00:00Z`); return Number.isFinite(at) && new Date(at).toISOString().startsWith(v); }, "Use a real date");

const shape = z.object({
    schemaVersion: z.literal(1),
    verifiedOn: day,
    maintainer: name,
    summary: text.optional(),
    environments: z.array(z.object({ id: slug, name, purpose: text.optional() }).strict()).min(1).max(20),
    components: z.array(z.object({
        id: slug, name, kind: z.string().trim().max(60).optional(), purpose: text,
        repositories: list(z.object({ repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "Use owner/name"), paths: list(z.string().trim().min(1).max(300), 20) }).strict(), 10),
    }).strict()).min(1).max(150),
    placements: list(z.object({ component: slug, environment: slug, provider: name, resource: z.string().trim().max(200).optional(), region: z.string().trim().max(100).optional(), hostnames: list(z.string().trim().min(1).max(253), 20), note: text.optional() }).strict(), 500),
    connections: list(z.object({ from: slug, to: slug, purpose: text }).strict(), 500),
    documents: list(z.object({ recordId: z.string().uuid().toLowerCase(), revision: z.number().int().positive(), about: text.optional() }).strict(), 50),
    unknowns: list(z.string().trim().min(1).max(1000), 50),
}).strict();
export type ArchitectureMap = z.infer<typeof shape>;

/** Obvious credentials only: known key formats, a password inside a connection string, and a value that looks generated
 *  after "bearer" or after its name. Saying where a secret is kept, or how it is handled, is what the map asks for, so
 *  variable names, placeholders, paths and ordinary wording pass. */
const SHAPE = /-----BEGIN [A-Z ]*PRIVATE KEY|\b(?:gh[pousr]_|github_pat_|[sr]k_(?:live|test)_|sk-(?:[\w-]{0,40}[_-])?)(?=[A-Za-z]*\d)[A-Za-z0-9]{12,}|\bxox[abprs]-\d[\w-]{11,}|\bAKIA[A-Z0-9]{12,}|\beyJ[A-Za-z0-9_-]{10,1000}\.[A-Za-z0-9_-]{6,}|\bwiki_[a-z0-9]{12}_[A-Za-z0-9_-]{20,}/;
const CONNECTION = /:\/\/[^\s/@:?#]*:([^\s/@?#]+)@/g;
const BEARER = /\bbearer\s+["'`]?([^\s"'`,;]+)/gi;
const NAMED = /(?:password|secret|token|api[\s_-]?key)\w{0,20}["'`]?\s*[=:]\s*([^\s,;&]+)/gi;
const captured = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(match => match[1]);
/** A stand-in for a secret: a marked placeholder, an upper-case variable name, or words that only say what goes there. */
const standIn = (value: string) => /^(?:[$<{[%*].*|[A-Z][A-Z0-9_]*|[xX.…]+)$/.test(value) || /^[a-z_-]+$/i.test(value) && /pass|pwd|pw|secret|token|key|hidden|redacted|changeme/i.test(value);
/** One unbroken run of 12 or more letters and digits, with digits in at least three places. A name such as
 *  "oauth2AccessTokenV2" has them in two; a generated value nearly always has more. */
const generated = (run: string) => /^[A-Za-z0-9+]{12,}$/.test(run) && /[a-z]/.test(run) && /\d[A-Za-z+]+\d+[A-Za-z+]+\d/.test(run);
/** Where a secret is kept: a link (vault, console, `op://`), an AWS resource name, or a path that names at least two
 *  of its parts in lower-case words or starts at a store such as `/secrets/`, like `/secrets/db-password/<version>`. Its id is not the secret. Base64 holds
 *  slashes too, so one slash or mixed-case pieces are not enough to make a value a place. */
const address = (value: string) => {
    const bare = value.replace(/^["'`(]+/, "");
    const parts = bare.split("/"), word = (part: string) => /^[a-z][a-z0-9_-]{2,}$/.test(part) && !generated(part.replace(/[_-]/g, ""));
    return /^(?:[a-z][a-z0-9+.-]*:\/\/|arn:aws)/i.test(bare) || parts.filter(word).length >= 2 || /^~?\/?(?:secrets?|vault|kv|run)\//.test(bare);
};
/** A value is split at punctuation, so base64 padding, a slash or a vendor prefix does not hide the generated part. */
const holdsGenerated = (value: string) => value.split(/[^A-Za-z0-9+]/).some(generated);
/** A generated-looking value after a secret's name. A place passes, but its query string is read too, one level down,
 *  so `?access_token=…` in a link written after `token:` is still caught. A password inside a link is a connection string. */
const namedValue = (text: string, outer: boolean): boolean => captured(text, NAMED).some(value => !standIn(value)
    && (address(value) ? outer && /[?#]/.test(value) && namedValue(value.slice(value.search(/[?#]/)), false) : holdsGenerated(value)));
export const holdsCredential = (text: string): boolean => SHAPE.test(text)
    || captured(text, CONNECTION).some(value => !standIn(value))
    || captured(text, BEARER).some(value => !standIn(value) && holdsGenerated(value))
    // An AWS resource name holds words such as "secretsmanager:" and ids, and names a place, so it is not read as a value.
    || namedValue(text.replace(/\barn:aws[^\s,;&]*/gi, ""), true);

export const architectureMap = shape.superRefine((map, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    const unique = (key: "environments" | "components") => {
        const seen = new Set<string>();
        map[key].forEach((item, i) => { if (seen.has(item.id)) issue([key, i, "id"], `${item.id} is used twice`); seen.add(item.id); });
        return seen;
    };
    const environments = unique("environments"), components = unique("components");
    map.placements.forEach((p, i) => {
        if (!components.has(p.component)) issue(["placements", i, "component"], `No component has the id ${p.component}`);
        if (!environments.has(p.environment)) issue(["placements", i, "environment"], `No environment has the id ${p.environment}`);
    });
    map.connections.forEach((c, i) => { for (const end of ["from", "to"] as const) if (!components.has(c[end])) issue(["connections", i, end], `No component has the id ${c[end]}`); });
    const walk = (value: unknown, path: (string | number)[]): void => {
        if (typeof value === "string") { if (holdsCredential(value)) issue(path, "This looks like a credential. Name where it is kept instead of writing it here"); }
        else if (Array.isArray(value)) value.forEach((item, i) => walk(item, [...path, i]));
        else if (value && typeof value === "object") for (const [key, item] of Object.entries(value)) walk(item, [...path, key]);
    };
    walk(map, []);
});

export type ParsedArchitecture = { map: ArchitectureMap; problems?: undefined } | { map?: undefined; problems: string[] };
/** Reads the map out of a document's text, or says in plain words why there is none to use. */
export function parseArchitecture(body: string): ParsedArchitecture {
    const blocks = [...body.replace(/\r\n/g, "\n").matchAll(new RegExp(`^\`\`\`${ARCHITECTURE_FENCE}[ \\t]*\\n([\\s\\S]*?)\\n\`\`\`[ \\t]*$`, "gm"))].map(m => m[1]);
    if (!blocks.length) return { problems: [`The document has no ${ARCHITECTURE_FENCE} block.`] };
    if (blocks.length > 1) return { problems: [`The document has ${blocks.length} ${ARCHITECTURE_FENCE} blocks. Keep one.`] };
    if (new TextEncoder().encode(blocks[0]).length > ARCHITECTURE_LIMIT) return { problems: [`The map is larger than ${ARCHITECTURE_LIMIT / 1024} KiB.`] };
    let value: unknown;
    // The parser's own message can quote the text around the mistake, so only the fact is reported.
    try { value = JSON.parse(blocks[0]); } catch { return { problems: ["The map is not valid JSON."] }; }
    const parsed = architectureMap.safeParse(value);
    if (parsed.success) return { map: parsed.data };
    // A message can name an id or a field the map used, so one that carries a credential keeps only its place.
    return { problems: parsed.error.issues.slice(0, 20).map(i => `${i.path.join(".") || "map"}: ${holdsCredential(i.message) ? "This holds something that looks like a credential" : i.message}`) };
}

/** A starting point with invented values, for whoever writes the first map. */
export const ARCHITECTURE_TEMPLATE = `\`\`\`${ARCHITECTURE_FENCE}
${JSON.stringify({
    schemaVersion: 1, verifiedOn: "2026-01-31", maintainer: "Who keeps this current",
    summary: "One or two sentences on what the system does.",
    environments: [{ id: "production", name: "Production", purpose: "What people use" }],
    components: [
        { id: "web", name: "Web app", kind: "web application", purpose: "Serves the pages and the API", repositories: [{ repository: "example-org/example-app", paths: ["src"] }] },
        { id: "database", name: "Database", kind: "PostgreSQL", purpose: "Holds accounts and orders", repositories: [] },
    ],
    placements: [
        { component: "web", environment: "production", provider: "Example host", resource: "web service", region: "us-east", hostnames: ["app.example.com"] },
        { component: "database", environment: "production", provider: "Example database host", resource: "primary", region: "us-east", hostnames: [] },
    ],
    connections: [{ from: "web", to: "database", purpose: "Reads and writes every record" }],
    documents: [], unknowns: ["Anything nobody has confirmed yet"],
}, null, 2)}
\`\`\``;
