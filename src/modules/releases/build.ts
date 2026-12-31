import { CURRENT_VERSION } from "./catalog";

export type RunningBuild = { version: string; commit: string | null };
const commitSha = /^[0-9a-f]{7,40}$/i;

/** The release this server is running, plus the short commit the host reports for its source, if any.
 *  Only a well-formed git SHA is shown; any other value in the variable is ignored rather than displayed. */
export function runningBuild(env: Record<string, string | undefined> = process.env): RunningBuild {
    const sha = env.RAILWAY_GIT_COMMIT_SHA?.trim() ?? "";
    return { version: CURRENT_VERSION, commit: commitSha.test(sha) ? sha.slice(0, 7).toLowerCase() : null };
}
