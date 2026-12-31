"use client";
import { useEffect } from "react";
import { Archive, PartyPopper } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fireConfetti } from "@/lib/confetti";
import { formatDate } from "@/lib/labels";
import type { Progress } from "@/modules/milestones/progress";
import type { Milestone } from "@/modules/milestones/service";
import { actorName, type People } from "./people";

type Closed = Pick<Milestone, "status" | "reached_at" | "reached_with_exceptions" | "archived_at">;
const DAY = 86_400_000;
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** Reached with everything done. One reached with work or checks left over is recorded, not celebrated. */
export const reachedInFull = (m: Closed) => m.status === "reached" && !m.reached_with_exceptions;
/** Worth pointing out on the overview: reached in full in the last two weeks and not put away yet. */
export const newlyReached = (m: Closed, now = Date.now()) => reachedInFull(m) && !m.archived_at && !!m.reached_at && now - Date.parse(m.reached_at) < 14 * DAY;
/** All its work is done and every check ticked, so its owner can mark it reached. Never true of a partial view. */
export const readyToReach = (p: Pick<Progress, "schedule" | "checks">) => p.schedule === "complete" && p.checks.total > 0 && p.checks.done === p.checks.total;
/** All its work is done but some checks are not ticked, or none are written: the last thing between 100% and reaching it. */
export const checksLeft = (p: Pick<Progress, "schedule" | "checks">) => p.schedule === "complete" && !readyToReach(p);

/** How the finish compares with the target date, by the reader's calendar. */
export function targetResult(reachedAt: string, target: string | null): string | null {
    if (!target) return null;
    const at = new Date(reachedAt), days = Math.round((Date.parse(`${target}T00:00:00Z`) - Date.UTC(at.getFullYear(), at.getMonth(), at.getDate())) / DAY);
    return days === 0 ? "On its target date" : days > 0 ? `${plural(days, "day")} before its target` : `${plural(-days, "day")} after its target`;
}

/** A milestone is celebrated twice: when all its work is done, wherever it is first seen, and on its own page once it is
 *  marked reached. */
type Stage = "done" | "reached";
/** Each person sees each celebration once in a browser. Where storage is blocked it counts as seen, so it cannot fire
 *  on every visit. */
const seenKey = (userId: string, milestoneId: string, stage: Stage) => `pact.milestone-celebrated.${userId}.${milestoneId}${stage === "done" ? ".done" : ""}`;
export function hasCelebrated(userId: string, milestoneId: string, stage: Stage = "reached") {
    try { return localStorage.getItem(seenKey(userId, milestoneId, stage)) !== null; } catch { return true; }
}
function markCelebrated(userId: string, milestoneId: string, stage: Stage) {
    try { localStorage.setItem(seenKey(userId, milestoneId, stage), "1"); } catch { /* counts as seen already */ }
}
/** Fires one burst if any of these milestones has not been celebrated yet. */
export function useCelebration(userId: string | undefined, milestoneIds: string[], stage: Stage) {
    const ids = milestoneIds.join(" ");
    useEffect(() => {
        const fresh = userId && ids ? ids.split(" ").filter(id => !hasCelebrated(userId, id, stage)) : [];
        if (!userId || !fresh.length) return;
        let stop: (() => void) | undefined;
        // A moment for the page to settle. It is marked seen only when it fires, so leaving sooner saves it for next time.
        const timer = setTimeout(() => { for (const id of fresh) markCelebrated(userId, id, stage); stop = fireConfetti(); }, 350);
        return () => { clearTimeout(timer); stop?.(); };
    }, [userId, ids, stage]);
}

/** The top of a milestone reached in full: what was finished, how it met its target and, for whoever runs it, the way
 *  to put it away. The first visit fires confetti. */
export function MilestoneCelebration({ milestone: m, progress: p, people, userId, onArchive, busy }: { milestone: Milestone; progress: Progress; people: People; userId?: string; onArchive?: () => void; busy: boolean }) {
    useCelebration(userId, [m.id], "reached");
    const facts = [
        p.states.done ? `${plural(p.states.done, "task")} done${p.partial ? " on boards you can read" : ""}` : null,
        m.checks.length ? `${plural(m.checks.length, "check")} proven` : null,
        m.reached_at ? targetResult(m.reached_at, m.target_date) : null,
    ].filter(Boolean);
    return <section className="ms-celebration" aria-label="Milestone reached">
        <span className="ms-celebration-mark" aria-hidden="true"><PartyPopper size={24} /></span>
        <div className="ms-celebration-main">
            <h2>{m.key} is reached</h2>
            <p>Every check was ticked and no work was open. Marked reached {formatDate(m.reached_at)}{m.reached_by ? ` by ${actorName(people, m.reached_by)}` : ""}.</p>
            {facts.length > 0 && <ul>{facts.map(f => <li key={f}>{f}</li>)}</ul>}
        </div>
        <div className="ms-celebration-actions">
            <Button variant="outline" className="ms-celebrate" onClick={() => { fireConfetti(); }}><PartyPopper size={14} />Celebrate again</Button>
            {onArchive && <Button variant="outline" disabled={busy} title="Puts it away. Its work and history are kept, and you can bring it back." onClick={onArchive}><Archive size={14} />Archive</Button>}
        </div>
    </section>;
}
