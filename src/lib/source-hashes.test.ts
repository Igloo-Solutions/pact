import { describe, expect, it } from "vitest";
import {
    applySourceHashFields,
    authoritativeSourceHashFailures,
    FrozenPromotedHashError,
    ReadOnlySourceError,
    sha256Text,
} from "./source-hashes";

const body = "# Master FSD\n";
const hash = sha256Text(body);

describe("frozen promoted content hash", () => {
    it("stamps on first write and never follows a later body change", () => {
        const created = applySourceHashFields({
            data: { bodyMarkdown: body, promotedContentHash: hash },
            isAdmin: true,
            allowAuthoritativeUpdate: false,
        });
        expect(created.contentHash).toBe(hash);
        expect(created.promotedContentHash).toBe(hash);

        const edited = applySourceHashFields({
            original: {
                readOnly: false,
                contentHash: hash,
                promotedContentHash: hash,
            },
            data: { bodyMarkdown: `${body}\nquietly edited\n` },
            isAdmin: true,
            allowAuthoritativeUpdate: false,
        });
        expect(edited.contentHash).not.toBe(hash);
        expect(edited.promotedContentHash).toBe(hash);
        expect(authoritativeSourceHashFailures({
            slug: "master-fsd",
            authority: "canon",
            contentHash: String(edited.contentHash),
            promotedContentHash: String(edited.promotedContentHash),
        })).toHaveLength(1);
    });

    it("rejects an overwrite of the frozen fingerprint unless replacement is explicit", () => {
        expect(() => freezeReplace()).toThrow(FrozenPromotedHashError);
        const replaced = applySourceHashFields({
            original: { promotedContentHash: hash, contentHash: hash, readOnly: true },
            data: { bodyMarkdown: body, promotedContentHash: sha256Text("new") },
            isAdmin: true,
            allowAuthoritativeUpdate: true,
        });
        expect(replaced.promotedContentHash).toBe(sha256Text("new"));
    });

    it("still blocks a read-only body rewrite without an authoritative update", () => {
        expect(() => applySourceHashFields({
            original: { readOnly: true, contentHash: hash, promotedContentHash: hash },
            data: { bodyMarkdown: `${body}\ningest overwrite\n` },
            isAdmin: false,
            allowAuthoritativeUpdate: false,
        })).toThrow(ReadOnlySourceError);
    });

    it("fails closed when an authoritative source has no frozen fingerprint", () => {
        expect(authoritativeSourceHashFailures({
            slug: "master-fsd",
            authority: "canon",
            contentHash: hash,
        })).toEqual(["master-fsd: authoritative source lacks promotedContentHash"]);
        expect(authoritativeSourceHashFailures({
            slug: "notes",
            authority: "source",
            contentHash: hash,
        })).toEqual([]);
    });
});

function freezeReplace() {
    return applySourceHashFields({
        original: { promotedContentHash: hash, contentHash: hash },
        data: { promotedContentHash: sha256Text("tamper") },
        isAdmin: true,
        allowAuthoritativeUpdate: false,
    });
}
