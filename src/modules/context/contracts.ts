import { z } from "zod";
export const component = z.string().trim().min(1).max(80);
export const applicability = z.object({scope:z.enum(["prototype","production"]).nullable().default(null),components:z.array(component).max(30).default([])}).strict();
export const recordRef = z.object({recordId:z.string().uuid(),revision:z.number().int().positive()}).strict();
export const focus = z.object({kind:z.enum(["record","source","task"]),id:z.string().uuid(),revision:z.number().int().positive().optional(),boardId:z.string().uuid().optional()}).strict();
export type Focus = z.infer<typeof focus>;
export type Applicability = z.infer<typeof applicability>;
