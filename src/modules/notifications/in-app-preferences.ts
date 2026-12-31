import { z } from "zod";
import { authorize, type Actor } from "../identity";
import { fail, transaction, type Transaction } from "../db";
import { DEFAULT_IN_APP_PREFERENCES, NOTIFICATION_CATEGORIES, type InAppPreferences, type NotificationCategory } from "./contracts";

const columns = `enabled,popups,${NOTIFICATION_CATEGORIES.join(",")},version`;
export async function readInAppPreferences(tx: Pick<Transaction, "query">, recipient: string): Promise<InAppPreferences> {
    if (recipient.startsWith("agent:")) return { ...DEFAULT_IN_APP_PREFERENCES };
    const row = (await tx.query(`SELECT ${columns} FROM pact.in_app_preferences WHERE user_id=$1`, [recipient])).rows[0];
    return { ...DEFAULT_IN_APP_PREFERENCES, ...row };
}
const sessionOnly = (actor: Actor) => {
    if (actor.keyId || actor.agentId || actor.serviceId) fail("FORBIDDEN", "In-app settings require your own browser session");
};
export const inAppPreferencesInput = z.object({}).strict();
export const saveInAppPreferencesInput = z.object({
    enabled: z.boolean().optional(), popups: z.boolean().optional(),
    ...Object.fromEntries(NOTIFICATION_CATEGORIES.map(c => [c, z.boolean().optional()])) as Record<NotificationCategory, z.ZodOptional<z.ZodBoolean>>,
    expectedVersion: z.number().int().nonnegative(),
}).strict().refine(args => Object.entries(args).some(([key, value]) => key !== "expectedVersion" && value !== undefined), "Choose a setting to change");

export async function inAppPreferences(actor: Actor, input: unknown) {
    inAppPreferencesInput.parse(input ?? {});
    return transaction(async tx => {
        await authorize(tx, actor); sessionOnly(actor);
        return readInAppPreferences(tx, String(actor.userId));
    });
}
export async function saveInAppPreferences(actor: Actor, input: unknown) {
    const args = saveInAppPreferencesInput.parse(input);
    return transaction(async tx => {
        await authorize(tx, actor); sessionOnly(actor);
        const recipient = String(actor.userId);
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('pact.in_app_preferences:'||$1,0))", [recipient]);
        const current = await readInAppPreferences(tx, recipient);
        if (current.version !== args.expectedVersion) fail("VERSION_CONFLICT", "Your notification settings changed elsewhere. Reload them before saving.", { current });
        const patch = Object.fromEntries(Object.entries(args).filter(([key, value]) => key !== "expectedVersion" && value !== undefined));
        const next = { ...current, ...patch };
        return (await tx.query(`INSERT INTO pact.in_app_preferences(user_id,enabled,popups,${NOTIFICATION_CATEGORIES.join(",")})
            VALUES($1,$2,$3,${NOTIFICATION_CATEGORIES.map((_, i) => `$${i + 4}`).join(",")})
            ON CONFLICT(user_id) DO UPDATE SET enabled=EXCLUDED.enabled,popups=EXCLUDED.popups,
            ${NOTIFICATION_CATEGORIES.map(c => `${c}=EXCLUDED.${c}`).join(",")},version=pact.in_app_preferences.version+1,updated_at=now()
            RETURNING ${columns}`, [recipient, next.enabled, next.popups, ...NOTIFICATION_CATEGORIES.map(c => next[c])])).rows[0] as InAppPreferences;
    });
}
