import { paletteSwatch } from "@/lib/board-colors";
/** A person or agent as a small circle with a hover card: image when set, otherwise initials colored by a stable hash. */
export type Person = { id?: string; email?: string | null; displayName?: string | null; handle?: string | null; avatar?: string | null; kind?: "person" | "agent" | "key" | string; disabled?: boolean };

export function personName(person: Person): string {
    if (person.kind === "agent") return person.handle ? `@${person.handle}` : "Agent";
    return person.displayName?.trim() || (person.handle ? `@${person.handle}` : "") || person.email?.split("@")[0] || "Member";
}
export function personTitle(person: Person): string {
    const parts = [personName(person)];
    if (person.kind === "agent") parts.push("Agent identity");
    else { if (person.handle && person.displayName) parts.push(`@${person.handle}`); if (person.email) parts.push(person.email); }
    if (person.disabled) parts.push("inactive");
    return parts.join(" · ");
}
function initials(person: Person): string {
    const name = person.kind === "agent" ? person.handle ?? "A" : person.displayName?.trim() || person.email?.split("@")[0] || "?";
    const words = name.replace(/[._-]+/g, " ").trim().split(/\s+/).filter(Boolean);
    return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : name.slice(0, 2)).toUpperCase();
}
export function Avatar({ person, size = 24, withName = false, className }: { person: Person; size?: number; withName?: boolean; className?: string }) {
    const title = personTitle(person);
    const circle = person.avatar
        // A member avatar is an address served by /api/users/<id>/avatar; an agent has none.
        ? <img className="avatar-image" src={person.avatar} alt="" width={size} height={size} style={{ width: size, height: size }} />
        : <span className="avatar-initials" style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.42)), ...(person.kind === "agent" ? {} : { background: paletteSwatch(String(person.id ?? person.email ?? "")).bg, color: paletteSwatch(String(person.id ?? person.email ?? "")).fg, borderColor: "transparent" }) }} aria-hidden="true">{initials(person)}</span>;
    return <span className={`avatar${person.kind === "agent" ? " is-agent" : ""}${person.disabled ? " is-inactive" : ""}${className ? ` ${className}` : ""}`} title={title} role={withName ? undefined : "img"} aria-label={withName ? undefined : title}>
        {circle}{withName && <span className="avatar-name">{personName(person)}</span>}
    </span>;
}
