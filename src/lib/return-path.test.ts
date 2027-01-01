import { describe, expect, it } from "vitest";
import { safeReturnPath } from "./return-path";

describe("where sign-in sends someone", () => {
    it.each(["/", "/tasks?boardId=1&taskId=2#comments", "/wiki/release-schedule", "/search?q=a//b"])("keeps %j", path => expect(safeReturnPath(path)).toBe(path));
    it.each(["/\t/other.example", "/\n/other.example", "/\r/other.example", "\t//other.example", "//other.example", "///other.example", "/\\other.example", "\\\\other.example", "https://other.example", "javascript:alert(1)", "/\u0000/other.example", "//[", "tasks", "", null, undefined])("sends %j home", path => expect(safeReturnPath(path)).toBe("/"));
});
