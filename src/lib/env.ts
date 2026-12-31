import { sessionSecret } from "./secrets";

export interface WikiEnv {
    DATABASE_URL: string;
    /** Session, cursor and preview signing secret: PACT_SESSION_SECRET, or the earlier PAYLOAD_SECRET. */
    SESSION_SECRET: string;
    API_KEY_PEPPER: string;
    WIKI_PUBLIC_ORIGIN: string;
    SEED_ADMIN_EMAIL?: string;
    SEED_ADMIN_PASSWORD?: string;
}

export function env(): WikiEnv {
    const DATABASE_URL = process.env.DATABASE_URL;
    const API_KEY_PEPPER = process.env.API_KEY_PEPPER;
    if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
    const SESSION_SECRET = sessionSecret();
    if (!API_KEY_PEPPER) throw new Error("API_KEY_PEPPER is required");
    return {
        DATABASE_URL,
        SESSION_SECRET,
        API_KEY_PEPPER,
        // PAYLOAD_PUBLIC_SERVER_URL remains an accepted alias for instances configured before the Payload removal.
        WIKI_PUBLIC_ORIGIN: configuredOrigin(),
        SEED_ADMIN_EMAIL: process.env.SEED_ADMIN_EMAIL,
        SEED_ADMIN_PASSWORD: process.env.SEED_ADMIN_PASSWORD,
    };
}

function configuredOrigin() {
    return process.env.WIKI_PUBLIC_ORIGIN ?? process.env.PAYLOAD_PUBLIC_SERVER_URL ?? "http://localhost:4321";
}

export function publicOrigin(): string {
    return configuredOrigin().replace(/\/+$/, "");
}

export function mcpHttpUrl(): string {
    return `${publicOrigin()}/mcp`;
}
