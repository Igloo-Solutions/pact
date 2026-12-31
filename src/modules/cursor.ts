import { createHmac, timingSafeEqual } from "node:crypto";
import { fail } from "./db";
import { sessionSecret as secret } from "@/lib/secrets";
export function encodeCursor(data: unknown) {
    const body = Buffer.from(JSON.stringify(data)).toString("base64url");
    return `${body}.${createHmac("sha256", secret()).update(body).digest("base64url")}`;
}
export function decodeCursor(cursor: string): unknown {
    const parts = cursor.split(".");
    if (parts.length !== 2 || cursor.length > 10000) fail("VALIDATION_ERROR", "Invalid cursor");
    const [body, signature] = parts;
    const expected = createHmac("sha256", secret()).update(body).digest();
    const supplied = Buffer.from(signature, "base64url");
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) fail("VALIDATION_ERROR", "Invalid cursor");
    try { return JSON.parse(Buffer.from(body, "base64url").toString()); }
    catch { fail("VALIDATION_ERROR", "Invalid cursor"); }
}
