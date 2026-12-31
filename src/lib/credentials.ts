import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const API_KEY_ID_LENGTH = 12;
export const API_KEY_SECRET_LENGTH = 43;
const API_KEY_PREFIX = process.env.WIKI_API_KEY_PREFIX || "wiki";

export interface ParsedApiKey {
    keyId: string;
    secret: string;
}

export function parseApiKeyBearer(authorization: string | null): ParsedApiKey | null {
    const prefix = [...new Set([API_KEY_PREFIX, "wiki"])]
        .find((candidate) => authorization?.startsWith(`Bearer ${candidate}_`));
    if (!prefix || !authorization) return null;
    const value = authorization.slice(`Bearer ${prefix}_`.length);
    if (value.length !== API_KEY_ID_LENGTH + 1 + API_KEY_SECRET_LENGTH) return null;
    const keyId = value.slice(0, API_KEY_ID_LENGTH);
    const separator = value[API_KEY_ID_LENGTH];
    const secret = value.slice(API_KEY_ID_LENGTH + 1);
    if (separator !== "_" || !/^[A-Za-z0-9_-]{12}$/.test(keyId) || !/^[A-Za-z0-9_-]{43}$/.test(secret)) {
        return null;
    }
    return { keyId, secret };
}

export function apiKeyHash(secret: string, pepper: string): string {
    return createHmac("sha256", pepper).update(secret).digest("hex");
}

export function createApiKeyMaterial(pepper: string): { token: string; keyId: string; secretHash: string } {
    const keyId = randomBytes(9).toString("base64url");
    const secret = randomBytes(32).toString("base64url");
    return {
        token: `${API_KEY_PREFIX}_${keyId}_${secret}`,
        keyId,
        secretHash: apiKeyHash(secret, pepper),
    };
}

export function verifyApiKeySecret(secret: string, secretHash: string, pepper: string): boolean {
    const actual = Buffer.from(apiKeyHash(secret, pepper), "hex");
    const expected = Buffer.from(secretHash, "hex");
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(actual, expected);
}

export function maskApiKey(keyId: string): string {
    return `${API_KEY_PREFIX}_${keyId}_••••••••`;
}
