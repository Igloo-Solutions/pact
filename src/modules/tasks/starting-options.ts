/** What a task created without naming them starts with. Each is the usual default (status todo, type to-do,
 *  priority normal) while the board keeps it active; otherwise the board's first active status of an active,
 *  then backlog, category, and its first active type and priority. No imports, so board settings can show it. */
type Option = { id: string; category?: string; retired?: boolean };
export type StartingDefinition = { statuses: Option[]; types: Option[]; priorities: Option[] };

function pick(options: Option[], wanted: string, categories: string[] = []) {
    const live = options.filter(o => !o.retired);
    if (live.some(o => o.id === wanted)) return wanted;
    for (const category of categories) { const found = live.find(o => o.category === category); if (found) return found.id; }
    return live[0]?.id ?? wanted;
}
export function startingOptions(definition: StartingDefinition) {
    return {
        statusId: pick(definition.statuses, "todo", ["active", "backlog"]),
        type: pick(definition.types, "to-do"),
        priorityId: pick(definition.priorities, "normal"),
    };
}
