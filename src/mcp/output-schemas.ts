import { z } from "zod";

/** What a tool's structured result looks like, for clients that call tools from code and need to know the shape first.
 *
 *  The SDK refuses a result that does not match, so every object is loose and only what every caller always receives is
 *  required: a field cut for a reader without documentation access, or left out of summary rows, is optional here. So is
 *  everything read from a task's stored data, which the database does not constrain: one old row must not fail a list.
 *  MCP structured content is an object, so an operation that returns a bare list (boards.list, context.read) has none. */
const nextCursor = z.string().nullable();
const counts = z.looseObject({ total: z.number(), done: z.number() });
const decision = z.looseObject({ blocking: z.boolean().optional(), open: z.boolean().optional() });
const taskFields = z.looseObject({
    title: z.string().nullish(), description: z.string().nullish(), type: z.string().nullish(), statusId: z.string().nullish(),
    priorityId: z.string().nullish(), assigneeId: z.string().nullish(), dueDate: z.string().nullish(), parentId: z.string().nullish(),
});
const fullTask = {
    id: z.string(), version: z.number(), task_key: z.string(), data: taskFields, archived: z.boolean(),
    created_at: z.string(), updated_at: z.string(), webUrl: z.string().optional(),
};
const fullRow = z.looseObject({ ...fullTask, parent_key: z.string().nullish(), subtasks: counts.optional(), decisions: z.array(decision).optional() });
const summaryRow = z.looseObject({
    id: z.string(), key: z.string(), version: z.number(), title: z.string().nullish(), statusId: z.string().nullish(), priorityId: z.string().nullable(),
    assigneeId: z.string().nullable(), availableTo: z.array(z.string()), dueDate: z.string().nullable(), parentKey: z.string().nullable(),
    milestoneKey: z.string().optional(), subtasks: counts.optional(), webUrl: z.string().optional(),
});
const rows = z.array(z.union([summaryRow, fullRow])).describe("summaryRow shape when summary is true, otherwise full tasks");
const historyEntry = z.looseObject({ id: z.string(), actor: z.string().nullish(), created_at: z.string() });

export const outputSchemas: Record<string, z.ZodObject> = {
    "tasks.list": z.looseObject({
        data: rows, nestedSubtasks: rows.optional(), total: z.number(), matchTotal: z.number().optional(),
        nextCursor, schemaVersion: z.number(), summary: z.boolean().optional(),
    }),
    "tasks.get": z.looseObject({
        ...fullTask, comments: z.array(historyEntry), activity: z.array(historyEntry),
        commentsNextCursor: nextCursor, activityNextCursor: nextCursor,
        subtasks: z.array(z.looseObject({ id: z.string() })), decisions: z.array(decision),
    }),
    "tasks.history": z.looseObject({ data: z.array(historyEntry), nextCursor }),
    "context.search": z.looseObject({
        data: z.array(z.looseObject({
            kind: z.string(), id: z.string(), revision: z.number(), title: z.string(), excerpt: z.string(),
            classification: z.string(), current: z.boolean(), conflicted: z.boolean(), webUrl: z.string().optional(),
        })),
        hasMore: z.boolean(), nextOffset: z.number().nullable(),
    }),
};
// Clients that support structured results show the model those instead of the text blocks, so the inbox notice travels
// inside the structured result as well. Without this field, structured tools would silently stop delivering it.
for (const [name, schema] of Object.entries(outputSchemas)) outputSchemas[name] = schema.extend({
    inboxNotice: z.string().optional().describe("Present when messages or notifications are waiting for this agent"),
});
