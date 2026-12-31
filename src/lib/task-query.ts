import type { Task } from "@/modules/tasks/service";
import type { TaskQuery } from "@/modules/tasks/contracts";
import type { ParamPatch } from "./view-params";

/** How many tasks a board reads at a time, which is the most one read allows. */
export const TASK_PAGE = 200;
export const startingQuery: TaskQuery = { search: "", filters: [], sorts: [], group: null, view: "all", archived: false, limit: TASK_PAGE };
const views = ["all", "my", "my-open", "available", "bugs", "requests", "week", "overdue", "unassigned", "review"] as const;
const operators = ["eq", "in", "empty", "before", "after", "contains"] as const;

/** A board view reads in the address: ?q=login&status=todo,doing&sort=dueDate:asc&group=statusId.
 *  Choice filters get a parameter named after their column; anything else keeps its operator. */
const asText = (value: unknown) => Array.isArray(value) ? value.map(String) : value === undefined || value === null ? [] : [String(value)];
const encodeValues = (values: string[]) => values.map(encodeURIComponent).join(",");
const decodeValues = (text: string) => text.split(",").filter(Boolean).map(decodeURIComponent);

export function queryToParams(query: TaskQuery, columnIds: string[]): ParamPatch {
    const patch: ParamPatch = { q: query.search || null, view: query.view, group: query.group, archived: query.archived || null, sort: null, filter: null };
    for (const id of columnIds) patch[filterParam(id)] = null;
    const other: string[] = [];
    for (const rule of query.filters) {
        if (rule.op === "in" && columnIds.includes(rule.field)) patch[filterParam(rule.field)] = encodeValues(asText(rule.value));
        else other.push([rule.field, rule.op, encodeValues(asText(rule.value))].join(":"));
    }
    if (other.length) patch.filter = other.join(";");
    if (query.sorts.length) patch.sort = query.sorts.map(sort => `${sort.field}:${sort.direction}`).join(",");
    return patch;
}

export function queryFromParams(params: URLSearchParams, columnIds: string[]): TaskQuery {
    const filters: TaskQuery["filters"] = [];
    for (const id of columnIds) { const values = decodeValues(params.get(filterParam(id)) ?? ""); if (values.length) filters.push({ field: id, op: "in", value: values }); }
    for (const rule of (params.get("filter") ?? "").split(";").filter(Boolean)) {
        const [field, op, values = ""] = rule.split(":");
        if (!field || !operators.includes(op as (typeof operators)[number]) || filters.length >= 20) continue;
        const parsed = decodeValues(values);
        filters.push({ field, op: op as (typeof operators)[number], value: op === "in" ? parsed : parsed[0] });
    }
    const sorts: TaskQuery["sorts"] = [];
    for (const sort of (params.get("sort") ?? "").split(",").filter(Boolean).slice(0, 3)) {
        const [field, direction] = sort.split(":");
        if (field) sorts.push({ field, direction: direction === "desc" ? "desc" : "asc" });
    }
    const view = params.get("view") as TaskQuery["view"] | null;
    return { ...startingQuery, search: params.get("q") ?? "", filters, sorts, group: params.get("group") || null, view: view && views.includes(view) ? view : "all", archived: params.get("archived") === "1" };
}

/** Custom fields are named custom:<id>; keep the parameter readable and safe in a URL. */
export const filterParam = (columnId: string) => columnId.startsWith("custom:") ? `f.${columnId.slice(7)}` : columnId === "assigneeId" ? "assignee" : columnId === "statusId" ? "status" : columnId === "priorityId" ? "priority" : columnId;

export type TaskPage = { data: Task[]; nestedSubtasks?: Task[]; matchTotal?: number; total: number; nextCursor: string | null };
export const previewWorkHref = (id: string) => `/tasks?view=my-open&as=${encodeURIComponent(id)}`;
export const personalView = (view: TaskQuery["view"]) => ["my", "my-open", "available"].includes(view);
export const myWorkHref = (boardId?: string, taskId?: string | null) =>
    boardId ? `/tasks?boardId=${boardId}&view=my-open${taskId ? `&taskId=${taskId}` : ""}` : "/tasks";

/** Each cursor pages the owned rows only. Keep the preview separate until all loaded families are merged. */
export function mergeTaskPages(pages: TaskPage[], preview?: TaskPage) {
    const last = pages[pages.length - 1];
    const roots = new Map<string, Task>(), children = new Map<string, Task>();
    const add = (page: TaskPage) => {
        for (const row of page.data) if (!roots.has(row.id) || roots.get(row.id)?.context) roots.set(row.id, row);
        for (const child of page.nestedSubtasks ?? []) children.set(child.id, child);
    };
    pages.forEach(add);
    const own = new Set([...roots.values(), ...children.values()].filter(t => !t.context).map(t => t.id));
    const offered = preview?.data.filter(row => !roots.has(row.id) || (!row.context && roots.get(row.id)?.context)).map(row => row.id) ?? [];
    const offeredSubtasks = (preview?.nestedSubtasks ?? []).filter(child => !own.has(child.id)).map(child => child.id);
    if (preview) add(preview);
    const extra = new Set([...(preview?.data ?? []), ...(preview?.nestedSubtasks ?? [])].filter(t => !t.context && !own.has(t.id)).map(t => t.id));
    return { ...last, data: [...roots.values()], nestedSubtasks: [...children.values()], offered, offeredSubtasks,
        matchTotal: (last.matchTotal ?? last.total) + extra.size, offerTotal: preview?.matchTotal ?? preview?.total ?? 0, truncated: !!preview?.nextCursor };
}

export async function refreshTaskPages(first: TaskPage, count: number, read: (cursor: string) => Promise<TaskPage>) {
    const pages = [first];
    while (pages.length < count) {
        const cursor = pages[pages.length - 1].nextCursor;
        if (!cursor) break;
        pages.push(await read(cursor));
    }
    return pages;
}
