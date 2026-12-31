import { expect, test } from "@playwright/test";

const password=process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password,"Set the isolated synthetic fixture password");

test("a task breaks into subtasks that fold under it, count toward it and open on their own pages",async({page})=>{
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("admin@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
    const title=`Subtask parent ${Date.now()} ${crypto.randomUUID().slice(0,8)}`;
    await page.goto("/tasks");await page.getByRole("button",{name:"Add task",exact:true}).click();await page.getByLabel("New task title").fill(title);await page.getByRole("button",{name:"Create task",exact:true}).click();
    await page.getByLabel("Search tasks").fill(title);
    const parentRow=page.locator("table.task-table tbody tr",{hasText:title}).first();await expect(parentRow).toBeVisible();
    // The key opens the task on a page of its own, with a breadcrumb back to the board.
    await parentRow.locator(".task-key").click();
    const details=page.getByRole("region",{name:"Task details"}),subtasks=details.getByRole("region",{name:"Subtasks"}),crumbs=details.getByRole("navigation",{name:"Task breadcrumb"});
    await expect(page.locator("table.task-table")).toHaveCount(0);await expect(crumbs.getByRole("link",{name:"Tasks",exact:true})).toBeVisible();
    await expect(subtasks.getByPlaceholder("Add a subtask for each deliverable or owner")).toBeVisible();
    for(const name of ["First part","Second part"]){await subtasks.getByLabel("New subtask title").fill(`${name} ${title}`);await subtasks.getByRole("button",{name:"Add",exact:true}).click();
        // The second title nearly repeats the first, so PACT shows the open task it resembles and asks how this one differs.
        if(name==="Second part"){await expect(page.locator(".duplicate-prompt")).toContainText(`First part ${title}`);await expect(subtasks.getByRole("button",{name:"Add anyway",exact:true})).toBeDisabled();await page.getByLabel("Why this is different work").fill("Covers the second deliverable");await subtasks.getByRole("button",{name:"Add anyway",exact:true}).click();}
        await expect(subtasks.locator(".subtask-row",{hasText:name})).toBeVisible();}
    await expect(subtasks).toContainText("0 of 2 closed");
    // A task that has subtasks cannot become one, so the parent field is not offered.
    await expect(details.getByRole("combobox",{name:"Parent task"})).toHaveCount(0);
    // Saving a description that lists many deliverables is accepted; on a task with subtasks it draws no advice.
    const description=details.getByRole("region",{name:"Description",exact:true});
    const saveDeliverables=async()=>{
        await description.getByRole("button",{name:"Add a description"}).click();
        await description.getByRole("textbox",{name:"Description",exact:true}).fill(Array.from({length:6},(_,i)=>`${i+1}. Deliverable ${i+1}`).join("\n"));
        await description.getByRole("button",{name:"Save description"}).click();
        await expect(description.locator("ol > li")).toHaveCount(6);
    };
    await saveDeliverables();
    await expect(details.getByRole("complementary",{name:"Suggestions for this task"})).toHaveCount(0);
    // On the board the subtasks come with their parent, folded under it; the chevron is only for them.
    // The board opens on the reader's own open work; the unassigned subtasks show once every task is in view.
    await crumbs.getByRole("link",{name:"Tasks",exact:true}).click();await expect(details).toHaveCount(0);
    await page.goto(`/tasks?view=all&q=${encodeURIComponent(title)}`);
    const nested=page.locator("table.task-table tbody tr.is-subtask");
    await expect(parentRow.locator(".subtask-chip")).toHaveText("0/2");await expect(nested).toHaveCount(0);
    await expect(page.locator("table.task-table tbody tr",{hasText:"First part"})).toHaveCount(0);
    await parentRow.getByRole("button",{name:/Show 2 subtasks/}).click();await expect(nested).toHaveCount(2);
    await parentRow.getByRole("button",{name:/Hide 2 subtasks/}).click();await expect(nested).toHaveCount(0);
    await parentRow.getByRole("button",{name:/Show 2 subtasks/}).click();await expect(nested).toHaveCount(2);
    // Closing a subtask moves the parent's count.
    const first=nested.filter({hasText:"First part"});await first.getByRole("button",{name:/Edit Status/}).click();await page.getByRole("option",{name:"Done",exact:true}).click();
    await expect(parentRow.locator(".subtask-chip")).toHaveText("1/2");
    // A subtask's page leads back through its parent; it offers the parent field and has no subtasks section of its own.
    await first.locator(".task-key").click();
    await expect(details.getByRole("region",{name:"Subtasks"})).toHaveCount(0);await expect(details.getByRole("combobox",{name:"Parent task"})).toContainText(title);
    await expect(crumbs.getByRole("link")).toHaveCount(2);await crumbs.getByRole("link").last().click();
    await expect(details.getByRole("heading",{level:1})).toHaveText(title);await expect(subtasks).toContainText("1 of 2 closed");
    // The parent's page lists every subtask with its status.
    await expect(subtasks.locator(".subtask-row")).toHaveCount(2);await expect(subtasks.locator(".subtask-row",{hasText:"First part"})).toContainText("Done");
    await subtasks.getByRole("link",{name:/Open subtask .*Second part/}).click();
    await expect(details.getByRole("heading",{level:1})).toContainText("Second part");
    // Back to the board: the same view, with the parent still unfolded.
    await crumbs.getByRole("link",{name:"Tasks",exact:true}).click();await expect(page).not.toHaveURL(/taskId=/);await expect(page).toHaveURL(/q=/);await expect(nested).toHaveCount(2);
    // A subtask whose parent the search leaves out still sits under it: the parent comes along dimmed, open,
    // read-only and outside the count, and it opens like any task.
    await page.getByLabel("Search tasks").fill(`Second part ${title}`);
    const context=page.locator("table.task-table tbody tr.is-context");await expect(context).toHaveCount(1);await expect(context).toContainText(title);
    await expect(context.getByRole("checkbox")).toHaveCount(0);await expect(context.getByRole("button",{name:/^Edit /})).toHaveCount(0);
    const lone=page.locator("table.task-table tbody tr",{hasText:"Second part"});await expect(lone).toHaveCount(1);await expect(lone).toHaveClass(/is-subtask/);
    await expect(page.locator(".board-foot")).toContainText("1 of 1 tasks");await expect(page.locator(".group-count").first()).toHaveText("1");
    await context.getByRole("button",{name:/Hide 1 subtask/}).click();await expect(lone).toHaveCount(0);await context.getByRole("button",{name:/Show 1 subtask/}).click();await expect(lone).toHaveCount(1);
    await context.locator(".task-key").click();
    await expect(details.getByRole("heading",{level:1})).toHaveText(title);
    await page.keyboard.press("Escape");await expect(details).toHaveCount(0);
    // A task with no breakdown that lists many deliverables is saved and gets a suggestion it can dismiss.
    await page.getByLabel("Search tasks").fill("");await page.getByRole("button",{name:"Add task",exact:true}).click();await page.getByLabel("New task title").fill(`Broad ${title}`);await page.getByRole("button",{name:"Create task",exact:true}).click();
    await expect(page.locator(".duplicate-prompt")).toContainText(title);await page.getByLabel("Why this is different work").fill("A broad task kept apart for the hint check");await page.getByRole("button",{name:"Create anyway",exact:true}).click();
    await page.getByLabel("Search tasks").fill(title);
    await page.locator("table.task-table tbody tr",{hasText:`Broad ${title}`}).locator(".task-key").click();
    await saveDeliverables();
    const advice=description.getByRole("complementary",{name:"Suggestions for this task"});await expect(advice).toContainText("lists 6 items");await expect(advice).not.toContainText("parentId");
    await advice.getByRole("button",{name:"Dismiss",exact:true}).click();await expect(advice).toHaveCount(0);
    // Grouped by status the closed subtask stays with its parent rather than leaving for the Done group.
    await page.keyboard.press("Escape");
    await page.getByRole("region",{name:"Board tools"}).getByRole("combobox",{name:"Group by"}).click();await page.getByRole("option",{name:"Status",exact:true}).click();
    const kept=page.locator("table.task-table tbody tr",{hasText:"First part"});await expect(kept).toHaveClass(/is-subtask/);await expect(kept.locator(".parent-chip")).toHaveCount(0);
    // Sorting by ID keeps each family together.
    await page.getByRole("columnheader",{name:"ID"}).getByRole("button").click();await expect(page.getByRole("columnheader",{name:"ID"})).toHaveAttribute("aria-sort","ascending");await expect(nested).toHaveCount(2);
});
