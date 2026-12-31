#!/usr/bin/env tsx
/**
 * For an operator with server access, when nobody can sign in to help: print a one-hour recovery link for one
 * member and lift any sign-in pause on their account. The link signs in whoever opens it, so pass it on privately.
 *   npm run recovery:link -- person@example.com
 */
import { publicOrigin } from "../src/lib/env";
import { beginPasswordReset, RESET_TOKEN_MINUTES, unlockAccount } from "../src/modules/accounts/sessions";
import { database } from "../src/modules/db";

const email = process.argv[2]?.trim();
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
if (!email) throw new Error("Name the member's email: npm run recovery:link -- person@example.com");
const reset = await beginPasswordReset(email);
if (reset) {
    await unlockAccount(email);
    console.log(`${publicOrigin()}/admin/reset/${reset.token}\nWorks once, for ${RESET_TOKEN_MINUTES} minutes. Earlier links for this member no longer work.`);
} else console.error("No active member has that email.");
await database().end();
process.exit(reset ? 0 : 1);
