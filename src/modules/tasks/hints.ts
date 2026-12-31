import type { TaskData } from "./contracts";

/** Advice on the shape of a task, returned with a create or an update. Never a refusal: the task is saved
 *  either way, and the caller decides. It looks for a task that is really several (many listed items, many
 *  other tasks named, several people addressed, questions mixed with work) or one too thin to act on. */
export function taskHints(data: Pick<TaskData, "title" | "description" | "checklist" | "parentId">, hasSubtasks = false): string[] {
    const hints: string[] = [];
    const description = data.description ?? "", lines = description.split(/\r?\n/);
    // Top-level list items only; indented lines are detail under an item.
    const items = lines.filter(line => /^(\d{1,2}[.)]|[-*•])\s+\S/.test(line)).length;
    const questions = lines.filter(line => /\?\s*$/.test(line.trim())).length;
    // Task keys share a board prefix, so count the largest family; that keeps UTF-8 and SHA-256 out.
    const families = new Map<string, Set<string>>();
    for (const key of description.match(/\b[A-Z][A-Z0-9]{1,9}-\d+\b/g) ?? []) { const prefix = key.slice(0, key.lastIndexOf("-")); families.set(prefix, (families.get(prefix) ?? new Set<string>()).add(key)); }
    const taskKeys = Math.max(0, ...[...families.values()].map(keys => keys.size));
    // A handle, not a scoped package (@types/node), and the same person once.
    const people = new Set((description.match(/(^|[^\w@./])@[a-z0-9][a-z0-9-]*(?![\w/-])/gi) ?? []).map(m => m.slice(m.indexOf("@")).toLowerCase())).size;
    const split = "Create one short parent task and a subtask for each (patch.parentId), so every part has its own owner and status.";
    if (!hasSubtasks && !data.parentId) {
        if (items >= 6) hints.push(`The description lists ${items} items. If they are separate deliverables, this is several tasks. ${split}`);
        else if (taskKeys >= 4) hints.push(`The description names ${taskKeys} other tasks. A task that spans that many usually needs splitting. ${split}`);
        if (people >= 3) hints.push(`The description addresses ${people} people. One task has one owner; give each person their own subtask.`);
    }
    if (questions >= 3 && items >= 3) hints.push("Questions and work share this task. Put each question on a task of its own, assigned to the person who can answer it, so work is not held up behind an answer.");
    if ((data.checklist?.length ?? 0) >= 10) hints.push("The checklist has 10 or more lines. A checklist holds the steps of one outcome; separate deliverables belong in subtasks.");
    if (!description.trim() && (data.title ?? "").trim().split(/\s+/).length < 3) hints.push("The title is short and there is no description. Say what needs to happen and how anyone will know it is done.");
    return hints;
}
