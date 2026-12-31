import { createHash } from "node:crypto";

export function sha256Text(value: string): string {
    return createHash("sha256").update(value).digest("hex");
}

export class FrozenPromotedHashError extends Error {
    constructor() {
        super(
            "promotedContentHash is frozen after promotion. An administrator must pass an explicit authoritative replacement to change it.",
        );
        this.name = "FrozenPromotedHashError";
    }
}

export class ReadOnlySourceError extends Error {
    constructor() {
        super(
            "This authoritative Source is read-only. An administrator must deliberately clear readOnly before replacement.",
        );
        this.name = "ReadOnlySourceError";
    }
}

export function freezePromotedContentHash(args: {
    existing?: string | null;
    incoming?: string | null;
    allowReplace?: boolean;
}): string | undefined {
    const existing = args.existing?.trim() ?? "";
    const incoming = args.incoming?.trim() ?? "";
    if (existing) {
        if (incoming && incoming !== existing && !args.allowReplace) {
            throw new FrozenPromotedHashError();
        }
        return args.allowReplace && incoming ? incoming : existing;
    }
    return incoming || undefined;
}

export function applySourceHashFields(args: {
    bodyMarkdown?: string;
    original?: {
        readOnly?: boolean | null;
        contentHash?: string | null;
        promotedContentHash?: string | null;
    };
    data: Record<string, unknown>;
    isAdmin: boolean;
    allowAuthoritativeUpdate: boolean;
}): Record<string, unknown> {
    const data = { ...args.data };
    const original = args.original;
    if (original?.readOnly === true && data.readOnly === false && !args.isAdmin) {
        throw new Error("Only an administrator can clear authoritative Source protection.");
    }

    const bodyMarkdown = typeof data.bodyMarkdown === "string"
        ? data.bodyMarkdown
        : args.bodyMarkdown;
    if (typeof bodyMarkdown === "string") {
        const contentHash = sha256Text(bodyMarkdown);
        if (
            original?.readOnly === true
            && original.contentHash
            && original.contentHash !== contentHash
            && !args.allowAuthoritativeUpdate
        ) {
            throw new ReadOnlySourceError();
        }
        data.contentHash = contentHash;
    }

    const incoming = typeof data.promotedContentHash === "string"
        ? data.promotedContentHash
        : undefined;
    const frozen = freezePromotedContentHash({
        existing: original?.promotedContentHash,
        incoming,
        allowReplace: args.isAdmin && args.allowAuthoritativeUpdate,
    });
    if (frozen) data.promotedContentHash = frozen;
    else delete data.promotedContentHash;

    return data;
}

export function authoritativeSourceHashFailures(source: {
    slug: unknown;
    authority?: string | null;
    bodyMarkdown?: string | null;
    contentHash?: string | null;
    promotedContentHash?: string | null;
}): string[] {
    if (source.authority !== "canon" && source.authority !== "historical") return [];
    const slug = String(source.slug);
    const failures: string[] = [];
    if (!source.promotedContentHash) {
        failures.push(`${slug}: authoritative source lacks promotedContentHash`);
    } else if (source.contentHash !== source.promotedContentHash) {
        failures.push(
            `${slug}: contentHash drifted from promotedContentHash (${String(source.contentHash).slice(0, 12)} → ${source.promotedContentHash.slice(0, 12)})`,
        );
    }
    return failures;
}
