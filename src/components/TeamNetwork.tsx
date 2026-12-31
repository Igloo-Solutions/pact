import type { CSSProperties } from "react";
import { ENTRY, TRAVEL, giveAt, recallAt, receivedAt } from "@/components/team-network-timeline";

/* Give and recall: one member adds to the shared memory, the memory keeps a lit share of it, and the member
 * opposite (always the other kind) draws it back out. Every member gives and receives once per 20 second loop.
 * Pure SVG and CSS keyframes in design.css; no script runs, so a paused or reduced-motion picture costs nothing. */
const CENTER = { x: 190, y: 150 }, STRETCH = 1.35, COLLAR = 34;
const round = (value: number) => +value.toFixed(1);
const members = Array.from({ length: 10 }, (_, index) => {
    const angle = (index * 36 - 90) * Math.PI / 180, reach = index % 2 ? 98 : 118;
    const x = CENTER.x + Math.cos(angle) * reach * STRETCH, y = CENTER.y + Math.sin(angle) * reach;
    const length = Math.hypot(x - CENTER.x, y - CENTER.y), ux = (x - CENTER.x) / length, uy = (y - CENTER.y) / length;
    const node = index % 2 ? 12 : 13;
    return {
        index, person: index % 2 === 0, x: round(x), y: round(y), theta: Math.atan2(uy, ux),
        inner: { x: round(CENTER.x + ux * COLLAR), y: round(CENTER.y + uy * COLLAR) },
        edge: { x: round(x - ux * node), y: round(y - uy * node) },
    };
});
const arc = (theta: number) => {
    const point = (a: number) => `${round(CENTER.x + Math.cos(a) * 28)} ${round(CENTER.y + Math.sin(a) * 28)}`;
    return `M${point(theta - .16)}A28 28 0 0 1 ${point(theta + .16)}`;
};
const delay = (...seconds: number[]): CSSProperties => ({ animationDelay: seconds.map(value => `${+value.toFixed(2)}s`).join(", ") });

/** Decorative: people and agents joined around one shared memory. It never loads or exposes project data. */
export function TeamNetwork() {
    return <svg className="team-network" viewBox="0 0 380 300" aria-hidden="true">
        <polygon className="team-network-ring" pathLength={100} points={members.map(member => `${member.x},${member.y}`).join(" ")} />
        {members.map((member, order) => {
            const { index, person, x, y, inner, edge } = member;
            const shape = person ? { cx: x, cy: y, r: 10 } : { x: round(x - 8.5), y: round(y - 8.5), width: 17, height: 17, rx: 2 };
            const Shape = person ? "circle" : "rect";
            return <g key={index} className={`team-network-member ${person ? "team-network-person" : "team-network-agent"}`} data-still={index === 0 ? "give" : index === 5 ? "recall" : undefined}>
                <line className="team-network-spoke" pathLength={100} x1={inner.x} y1={inner.y} x2={x} y2={y} style={delay(.55 + order * .05, giveAt(index))} />
                <line className="team-network-give" pathLength={100} x1={edge.x} y1={edge.y} x2={inner.x} y2={inner.y} style={delay(giveAt(index))} />
                <line className="team-network-give-tip" pathLength={100} x1={edge.x} y1={edge.y} x2={inner.x} y2={inner.y} style={delay(giveAt(index))} />
                <line className="team-network-recall" pathLength={100} x1={inner.x} y1={inner.y} x2={edge.x} y2={edge.y} style={delay(recallAt(index))} />
                <Shape className="team-network-ping" {...shape} style={delay(receivedAt(index))} />
                <Shape className="team-network-node" {...shape} style={delay(1.1 + order * .05, giveAt(index))} />
            </g>;
        })}
        <g className="team-network-kept">{members.map(member => <path key={member.index} data-fresh={member.index === 0 || undefined} d={arc(member.theta)} style={delay(giveAt(member.index) + TRAVEL)} />)}</g>
        <circle className="team-network-halo" cx={CENTER.x} cy={CENTER.y} r="24" />
        <circle className="team-network-wave" cx={CENTER.x} cy={CENTER.y} r="20" style={delay(ENTRY + TRAVEL)} />
        <circle className="team-network-memory" cx={CENTER.x} cy={CENTER.y} r="19" style={delay(.35, ENTRY + TRAVEL)} />
    </svg>;
}
