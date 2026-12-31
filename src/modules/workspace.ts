import { database } from "./db";
import { authorize, type Actor } from "./identity";
import { readBoards } from "./tasks/service";
import { readMembers } from "./tasks/collaboration";
import { readAgents } from "./agents";
import { readTeams } from "./teams";

// All four lists require the same task read grant. Keep failures independent so the client can retry a missing list.
export async function workspace(actor: Actor) {
    const db = database();
    const user = await authorize(db, actor);
    const [boards, members, agents, teams] = await Promise.all([
        readBoards(db, actor).catch(() => undefined),
        readMembers(db).catch(() => undefined),
        readAgents(db, actor, user.role, true).catch(() => undefined),
        readTeams(db, true).catch(() => undefined),
    ]);
    return { boards, members, agents, teams };
}
