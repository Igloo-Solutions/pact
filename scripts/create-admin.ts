#!/usr/bin/env tsx
/**
 * Create the first administrator without the interactive /admin/create-first-user
 * screen. Reads SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD; refuses to run if any
 * user already exists. Requires DATABASE_URL.
 */
import { createFirstAdmin, countUsers } from "../src/modules/accounts/service";
import { database } from "../src/modules/db";

const email = process.env.SEED_ADMIN_EMAIL?.trim();
const password = process.env.SEED_ADMIN_PASSWORD;
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
if (!email || !password) throw new Error("SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD are required");
if (password.length < 12) throw new Error("SEED_ADMIN_PASSWORD must be at least 12 characters");

const existing = await countUsers();
if (existing > 0) {
    console.log(`users already exist (${existing}); nothing to do`);
} else {
    await createFirstAdmin(email, password);
    console.log(`created admin ${email}`);
}
await database().end();
process.exit(0);
