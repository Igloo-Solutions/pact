/** Board colors: status categories and priorities get fixed meanings; everything else gets a stable palette color from its id. */
export type Swatch = { bg: string; fg: string };
const white = "#ffffff", ink = "#1f2937";
export const statusSwatches: Record<string, Swatch> = {
    backlog: { bg: "#6b4423", fg: white },
    active: { bg: "#2563eb", fg: white },
    blocked: { bg: "#dc2626", fg: white },
    review: { bg: "#7c3aed", fg: white },
    done: { bg: "#047857", fg: white },
    canceled: { bg: "#5b616b", fg: white },
};
export const prioritySwatches: Record<string, Swatch> = {
    low: { bg: "#0ea5e9", fg: ink },
    normal: { bg: "#eab308", fg: ink },
    high: { bg: "#f97316", fg: ink },
    urgent: { bg: "#dc2626", fg: white },
};
/** Default status ids get distinct tones; other statuses fall back to their category. */
export const statusIdSwatches: Record<string, Swatch> = {
    backlog: { bg: "#6b4423", fg: white }, todo: { bg: "#0369a1", fg: white }, "in-progress": { bg: "#2563eb", fg: white },
    blocked: { bg: "#dc2626", fg: white }, "waiting-on-decision": { bg: "#b45309", fg: white }, "in-review": { bg: "#7c3aed", fg: white }, done: { bg: "#047857", fg: white }, canceled: { bg: "#5b616b", fg: white },
};
/** Twelve distinct hues, each at least 4.5:1 against its text color; index chosen by a stable hash of the seed. */
export const palette: Swatch[] = [
    { bg: "#037f4c", fg: white }, { bg: "#0369a1", fg: white }, { bg: "#9cd326", fg: ink }, { bg: "#c2410c", fg: white },
    { bg: "#784bd1", fg: white }, { bg: "#be185d", fg: white }, { bg: "#cab641", fg: ink }, { bg: "#66ccff", fg: ink },
    { bg: "#7f5347", fg: white }, { bg: "#225091", fg: white }, { bg: "#ff7575", fg: ink }, { bg: "#1d4ed8", fg: white },
];
export function hashSeed(seed: string): number { let h = 2166136261; for (const ch of seed) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return h; }
export function paletteSwatch(seed: string): Swatch { return palette[hashSeed(seed) % palette.length]; }
export function statusSwatch(category?: string | null): Swatch { return (category && statusSwatches[category]) || statusSwatches.backlog; }
export function prioritySwatch(id: string, index = 0): Swatch { return prioritySwatches[id] ?? palette[(index + 3) % palette.length]; }
/** Option colors for a select column: status by category, priority by id, others by position so labels stay stable. */
export function optionSwatches(kind: "status" | "priority" | "other", options: { id: string; category?: string }[]): Record<string, Swatch> {
    return Object.fromEntries(options.map((o, i) => [o.id, kind === "status" ? statusIdSwatches[o.id] ?? statusSwatch(o.category) : kind === "priority" ? prioritySwatch(o.id, i) : palette[i % palette.length]]));
}
