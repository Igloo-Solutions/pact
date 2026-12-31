import { z } from "zod";
import { editableGlobalSchema } from "./content-access";

export const getGlobalArgsSchema = z.object({
    global: editableGlobalSchema,
});

export const updateGlobalArgsSchema = z.object({
    global: editableGlobalSchema,
    data: z.record(z.string(),z.unknown()),
});
