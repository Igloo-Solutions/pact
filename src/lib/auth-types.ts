import { z } from "zod";

export const userRoleSchema = z.enum(["admin", "editor", "contributor", "reader"]);
export type UserRole = z.infer<typeof userRoleSchema>;

export const sectionScopeSchema = z.enum([
    "overview",
    "branding",
    "product-workflows",
    "documentation",
    "roadmap",
    "agent-rules",
]);
export type SectionScope = z.infer<typeof sectionScopeSchema>;

export const wikiScopeSchema = z.enum([
    "wiki:read",
    "wiki:write",
    "wiki:publish",
    "wiki:reconcile",
    "wiki:rules",
    "wiki:decide",
    "wiki:approve",
    "keys:manage", "tasks:read", "tasks:write", "pocs:read", "pocs:write", "boards:manage", "email:manage",
]);
export type WikiScope = z.infer<typeof wikiScopeSchema>;

export const WIKI_SCOPES = wikiScopeSchema.options;
export const SECTION_SCOPES = sectionScopeSchema.options;
export const MCP_CONTENT_SCOPES = WIKI_SCOPES.filter(
    (scope): scope is Exclude<WikiScope, "keys:manage"> => scope !== "keys:manage",
);

export const wikiScopesSchema = z.array(wikiScopeSchema).min(1);
export const sectionScopesSchema = z.array(sectionScopeSchema);

export const createApiKeySchema = z.object({
    name: z.string().trim().min(1).max(80),
    sponsorId: z.string().regex(/^\d+$/).optional(),
    boardIds: z.array(z.string().uuid()).max(100).default([]),
    /** Every board, including boards created after the key. boardIds is ignored while this is set. */
    allBoards: z.boolean().default(false),
    agentId: z.string().uuid().nullable().optional(),
    scopes: wikiScopesSchema.optional().default(["wiki:read"]),
    sectionScopes: sectionScopesSchema.optional().default([]),
    /** Left out or null, the key gets the 30-day default. A key without an end date has to be asked for by name. */
    expiresAt: z.string().datetime().nullable().optional(),
    neverExpires: z.boolean().default(false),
}).refine(body => !(body.neverExpires && body.expiresAt), { message: "Send expiresAt or neverExpires, not both" });
export type CreateApiKey = z.infer<typeof createApiKeySchema>;

/** A key changes in place, so an agent keeps working without a new secret. Only the fields sent change. */
export const updateApiKeySchema = z.object({
    name: z.string().trim().min(1).max(80).optional(),
    expiresAt: z.string().datetime().optional(),
    neverExpires: z.literal(true).optional(),
    scopes: wikiScopesSchema.optional(),
    sectionScopes: sectionScopesSchema.optional(),
    boardIds: z.array(z.string().uuid()).max(100).optional(),
    allBoards: z.boolean().optional(),
}).strict()
    .refine(body => Object.values(body).some(value => value !== undefined), { message: "Send at least one change" })
    .refine(body => !(body.neverExpires && body.expiresAt), { message: "Send expiresAt or neverExpires, not both" })
    .refine(body => (body.boardIds === undefined) === (body.allBoards === undefined), { message: "Send boardIds and allBoards together" });
export type UpdateApiKey = z.infer<typeof updateApiKeySchema>;

export const updateApiKeyApprovalSchema = z.object({ approvalEnabled: z.boolean() }).strict();

export const apiKeyPublicSchema = z.object({
    id: z.string(),
    keyId: z.string(),
    name: z.string(),
    scopes: wikiScopesSchema,
    sectionScopes: sectionScopesSchema,
    agentId: z.string().nullable().optional(),
    agentHandle: z.string().nullable().optional(),
    expiresAt: z.string().nullable(),
    lastUsedAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
    createdAt: z.string(),
});
export type ApiKeyPublic = z.infer<typeof apiKeyPublicSchema>;

export const roleScopes: Record<UserRole, readonly WikiScope[]> = {
    admin: ["wiki:read", "wiki:write", "wiki:publish", "wiki:reconcile", "wiki:rules", "wiki:decide", "wiki:approve", "keys:manage", "tasks:read", "tasks:write", "pocs:read", "pocs:write", "boards:manage", "email:manage"],
    editor: ["wiki:read", "wiki:write", "wiki:approve", "tasks:read", "tasks:write", "pocs:read", "pocs:write"],
    contributor: ["wiki:read", "wiki:write", "wiki:approve", "tasks:read", "tasks:write", "pocs:read", "pocs:write"],
    reader: ["wiki:read", "wiki:approve", "tasks:read", "pocs:read"],
};

export const roleSectionScopes: Record<UserRole, readonly SectionScope[]> = {
    admin: SECTION_SCOPES,
    editor: ["product-workflows", "documentation"],
    contributor: ["product-workflows", "documentation"],
    reader: SECTION_SCOPES,
};
