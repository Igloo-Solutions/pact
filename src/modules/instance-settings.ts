import { z } from "zod";
import { transaction, receipt, fail } from "./db";
import { authorize, actorId, type Actor } from "./identity";

/** The project's own prefix, worn by every key it issues. A key read on its own says which instance it
 *  came from and which board: the project prefix, then the board's, then the number (ACMETASK-30). A
 *  decision carries the project prefix and DECI (ACMEDECI-1), because decisions belong to the project
 *  rather than to one board.
 *
 *  Changing the prefix rewrites the keys that carry it, in the same transaction as the setting, so the
 *  two can never disagree. Numbers never move: only the text in front of them changes. Anything written
 *  down elsewhere with an older key still names the same work by its number. */
export const keyPrefix = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{0,12}$/, "A project prefix is up to 12 letters or digits, or empty for none");

export const instanceSettingsInput = z.object({}).strict();
export async function instanceSettings(actor: Actor, input: unknown) {
    instanceSettingsInput.parse(input ?? {});
    return transaction(async tx => {
        await authorize(tx, actor);
        return (await tx.query("SELECT key_prefix AS \"keyPrefix\",version FROM pact.instance_settings WHERE id")).rows[0];
    });
}

export const configureInstanceInput = z.object({ keyPrefix, expectedVersion: z.number().int().positive(), idempotencyKey: z.string().min(1).max(200) }).strict();
export async function configureInstance(actor: Actor, input: unknown) {
    const args = configureInstanceInput.parse(input);
    return transaction(async tx => {
        await authorize(tx, actor, true, undefined, true);
        return receipt(tx, actorId(actor), "instance.configure", args.idempotencyKey, args, async () => {
            const row = (await tx.query("UPDATE pact.instance_settings SET key_prefix=$1,version=version+1 WHERE id AND version=$2 RETURNING key_prefix AS \"keyPrefix\",version", [args.keyPrefix, args.expectedVersion])).rows[0];
            if (!row) fail("VERSION_CONFLICT", "Instance settings changed");
            await tx.query("SELECT pact.rekey()");
            return row;
        });
    });
}
