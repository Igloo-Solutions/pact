/** Invalid values retain a bounded default rather than disabling a protection. */
export function boundedSetting(value: string | undefined, fallback: number, max: number, min = 1) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}
export function poolOptions(max = 10) {
    return {
        max: boundedSetting(process.env.PACT_DB_POOL_MAX, max, 100),
        connectionTimeoutMillis: boundedSetting(process.env.PACT_DB_CONNECT_TIMEOUT_MS, 2000, 30000),
        statement_timeout: boundedSetting(process.env.PACT_DB_STATEMENT_TIMEOUT_MS, 15000, 600000),
        lock_timeout: boundedSetting(process.env.PACT_DB_LOCK_TIMEOUT_MS, 5000, 60000),
        idle_in_transaction_session_timeout: 30000,
    };
}
