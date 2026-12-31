/** Where the architecture map sits in a document. Kept apart from its schema so that a page that only shows documents
 *  does not load the validator. */
export const ARCHITECTURE_FENCE = "pact-architecture";
const BLOCK = new RegExp("^```" + ARCHITECTURE_FENCE + "[ \\t]*\\r?\\n([\\s\\S]*?)\\r?\\n```[ \\t]*$", "m");

type Placed = { components: { id: string; name: string }[]; placements: { component: string; environment: string }[]; connections: { from: string; to: string }[] };
/** What one environment holds, for the page and for agents alike: the parts placed there, the parts with no recorded home
 *  (they may run there), the connections among those, and the names of parts that only run elsewhere. */
export function inEnvironment<T extends Placed>(map: T, environment: string) {
    const placements = map.placements.filter(p => p.environment === environment) as T["placements"];
    const here = new Set(placements.map(p => p.component)), anywhere = new Set(map.placements.map(p => p.component));
    const shown = new Set(map.components.filter(c => here.has(c.id) || !anywhere.has(c.id)).map(c => c.id));
    return {
        placements, components: map.components.filter(c => shown.has(c.id)) as T["components"],
        connections: map.connections.filter(c => shown.has(c.from) && shown.has(c.to)) as T["connections"],
        homeless: map.components.filter(c => !anywhere.has(c.id)) as T["components"], notInEnvironment: map.components.filter(c => !shown.has(c.id)).map(c => c.name),
    };
}

/** A document's text with the map taken out, so a reader gets a link to the page that draws it and not raw JSON. */
export function splitArchitecture(markdown: string): ({ markdown: string } | { architecture: string })[] {
    const pieces = markdown.split(BLOCK);
    return pieces.map((piece, i) => i % 2 ? { architecture: piece } : { markdown: piece }).filter(p => "architecture" in p || pieces.length === 1 || !!p.markdown.trim());
}
