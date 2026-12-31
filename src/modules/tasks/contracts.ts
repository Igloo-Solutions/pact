import { z } from "zod";
import { Temporal } from "@js-temporal/polyfill";
export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => { try { return Temporal.PlainDate.from(v).toString() === v; } catch { return false; } }, "Invalid calendar date");
export const url = z.string().url().max(2000).refine(v => ["https:","http:"].includes(new URL(v).protocol), "Use an HTTP or HTTPS URL");
export const option = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), label: z.string().min(1).max(100), category: z.enum(["backlog","active","blocked","review","done","canceled"]).optional(), retired: z.boolean().optional() }).strict();
export const field = z.object({ id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), label: z.string().min(1).max(100), type: z.enum(["text","long-text","number","checkbox","date","single-select","multi-select","person","url"]), required: z.boolean().default(false), retired: z.boolean().default(false), default: z.unknown().optional(), help: z.string().max(1000).optional(), options: z.array(option).max(100).default([]) }).strict();
export const definition = z.object({ fields: z.array(field).max(50), statuses: z.array(option.extend({ category: z.enum(["backlog","active","blocked","review","done","canceled"]) })).min(1).max(100), types: z.array(option).min(1).max(100), priorities: z.array(option).min(1).max(100) }).strict();
export type Definition = z.infer<typeof definition>;
export type Field = z.infer<typeof field>;
export const taskPatch = z.object({
    title: z.string().trim().min(1).max(300), type: z.string(), statusId: z.string(), priorityId: z.string(),
    assigneeId: z.string().nullable(), availableTo: z.array(z.string().trim().min(1).max(200)).max(50).nullable(), parentId: z.string().uuid().nullable(), startDate: date.nullable(), dueDate: date.nullable(), reviewOn: date.nullable(),
    description: z.string().max(50000), checklist: z.array(z.object({ text: z.string().max(1000), done: z.boolean() }).strict()).max(100),
    customValues: z.record(z.string(),z.unknown()).refine(v => Buffer.byteLength(JSON.stringify(v)) <= 100000, "Custom values exceed 100KB"),
    contextLinks: z.array(z.object({ recordId: z.string().uuid(), revision: z.number().int().positive(), kind: z.literal("approved") }).strict()).max(100),
    evidenceLinks: z.array(z.object({ sourceId: z.string().uuid(), revision: z.number().int().positive() }).strict()).max(100),
    /** The milestone a top-level task belongs to (pact.milestones id). A subtask follows its parent and stores none. */
    milestoneId: z.string().uuid().nullable(),
    externalLinks: z.array(z.object({ provider: z.enum(["github","figma","other"]), url, externalId: z.string().max(200).optional(), driving: z.boolean().optional() }).strict()).max(100),
}).partial().strict();
export type TaskData = z.infer<typeof taskPatch> & { createdBy?: string; updatedBy?: string; completedAt?: string | null; archivedBy?: string | null; dependencyBlocked?: boolean };
/** A board's segment of every key it issues: the word in front of the number, after the project prefix. */
export const taskPrefix = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,12}$/, "A board prefix is 1 to 12 letters or digits");

export const defaults: Definition = { fields: [], statuses: [
    {id:"backlog",label:"Backlog",category:"backlog"},{id:"todo",label:"To do",category:"active"},
    {id:"in-progress",label:"In progress",category:"active"},{id:"blocked",label:"Blocked",category:"blocked"},{id:"waiting-on-decision",label:"Waiting on decision",category:"blocked"},
    {id:"in-review",label:"In review",category:"review"},{id:"done",label:"Done",category:"done"},{id:"canceled",label:"Canceled",category:"canceled"},
], types: ["Bug","Feature","Request","To-do"].map(label=>({id:label.toLowerCase(),label})), priorities:[{id:"low",label:"Low"},{id:"normal",label:"Medium"},{id:"high",label:"High"},{id:"urgent",label:"Urgent"}] };
export const newTask = (): TaskData => ({ title:"", type:"to-do", statusId:"todo", priorityId:"normal", assigneeId:null, availableTo:[], startDate:null, dueDate:null, reviewOn:null, description:"", checklist:[],customValues:{},contextLinks:[],evidenceLinks:[],externalLinks:[] });
export const filter = z.object({ field: z.string().max(100), op: z.enum(["eq","in","empty","before","after","contains"]), value: z.unknown().optional() }).strict();
export const query = z.object({ search: z.string().max(500).default(""), filters: z.array(filter).max(20).default([]), sorts: z.array(z.object({ field:z.string().max(100), direction:z.enum(["asc","desc"]) }).strict()).max(3).default([]), group: z.string().nullable().default(null), view: z.enum(["all","my","my-open","available","bugs","requests","week","overdue","unassigned","review"]).default("all"), archived:z.boolean().default(false), limit:z.number().int().min(1).max(200).default(50), cursor:z.string().max(8000).optional() }).strict();
export type TaskQuery = z.infer<typeof query>;
