import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { defaults } from "@/modules/tasks/contracts";
import type { Board } from "@/modules/tasks/service";
import { Assignee, MemberPicker } from "./Assignee";

vi.mock("./workspace-data", () => ({ useWorkspace: () => ({
    members: [{ id: "1", handle: "editor", disabled: false }], teams: [], allAgents: [],
}) }));

const render = (live: boolean, statusId: string, assigneeId: string | null) => renderToStaticMarkup(createElement(Assignee, {
    board: { definition: defaults } as Board, editable: true, detail: true, onSaved: () => {},
    task: { id: "task", task_key: "T-1", version: 1, archived: false, availability: { live, canTake: false },
        data: { availableTo: ["1"], statusId, assigneeId } },
}));

it("shows Unassigned and suppresses give-back for expired offers", () => {
    expect(render(false, "todo", null)).toContain("Unassigned");
    expect(render(false, "todo", "1")).not.toContain("Give back");
});

it("only shows give-back on open work", () => {
    expect(render(true, "todo", "1")).toContain("Give back");
    expect(render(true, "done", "1")).not.toContain("Give back");
});

it("gives the shared route and board picker distinct handle labels without email addresses", () => {
    const choices = ["editor", "editor-2", "editor-1234"].map(handle => ({
        id: handle, name: "@" + handle, handle, email: handle + "@synthetic.invalid",
    }));
    const html = renderToStaticMarkup(createElement(MemberPicker, { choices, selected: [], onChange: () => {} }));
    expect(html).not.toContain("@synthetic.invalid");
    expect(html.match(/<input[^>]+aria-label="@editor-2"/g)).toHaveLength(1);
});
