import { expect, test } from "@playwright/test";
import { Pool } from "pg";

const password=process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password,"Set the isolated synthetic fixture password");

test("a milestone is created, a task is placed on it from the drawer and shows on the milestone and the board",async({page})=>{
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("admin@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
    const stamp=`${Date.now()} ${crypto.randomUUID().slice(0,8)}`,name=`Checkout launch ${stamp}`,title=`Milestone task ${stamp}`;
    // Milestones sit under Boards in the menu, with Triage beneath them.
    const nav=page.getByRole("navigation",{name:"Primary"}).first();
    await nav.getByRole("link",{name:"Milestones",exact:true}).click();await expect(page).toHaveURL(/\/milestones$/);
    await expect(page.getByRole("heading",{level:1,name:"Milestones"})).toBeVisible();await expect(nav.getByRole("link",{name:"Triage",exact:true})).toBeVisible();
    await page.getByRole("button",{name:"New milestone"}).click();
    const form=page.getByRole("form",{name:"New milestone"});
    await form.getByLabel("Title",{exact:true}).fill(name);
    await form.getByLabel("Outcome",{exact:true}).fill("Renters **pay** on their phone.");
    await form.getByLabel("Check 1",{exact:true}).fill("Checkout succeeds on a real device");
    await form.getByLabel("Belongs if",{exact:true}).fill("Needed for paying on mobile");
    await form.getByLabel("Not in it",{exact:true}).fill("Desktop polish");
    await form.getByRole("button",{name:"Create milestone"}).click();
    // Creating opens the milestone itself, in the address.
    await expect(page).toHaveURL(/\/milestones\?id=/);const milestoneUrl=page.url();
    await expect(page.getByRole("heading",{level:1,name})).toBeVisible();
    await expect(page.getByRole("region",{name:"Outcome"}).locator("strong")).toHaveText("pay");
    await expect(page.getByRole("region",{name:"Reached when"})).toContainText("Checkout succeeds on a real device");
    await expect(page.getByRole("button",{name:"Ask approvers to make it active"})).toBeVisible();
    const key=(/M\d+/.exec(await page.locator(".page-heading .eyebrow").innerText())??[""])[0];expect(key).toMatch(/^M\d+$/);

    // A task goes on the planned milestone from its drawer, which shows the milestone's rule for belonging.
    await page.goto("/tasks?view=all");await page.getByRole("button",{name:"Add task",exact:true}).click();await page.getByLabel("New task title").fill(title);await page.getByRole("button",{name:"Create task",exact:true}).click();
    await page.getByLabel("Search tasks").fill(title);
    const row=page.locator("table.task-table tbody tr",{hasText:title}).first();await expect(row).toBeVisible();
    await row.locator(".task-key").click();
    const details=page.getByRole("region",{name:"Task details"});
    await details.getByRole("combobox",{name:"Milestone"}).click();await page.getByRole("option",{name:`${key} · ${name}`}).click();
    await expect(details.getByRole("combobox",{name:"Milestone"})).toContainText(key);
    await expect(details.locator(".milestone-belongs")).toContainText("Needed for paying on mobile");

    // The board's Milestone column names it, and the milestone filter keeps it in view.
    await details.getByRole("navigation",{name:"Task breadcrumb"}).getByRole("link",{name:"Tasks",exact:true}).click();
    await expect(row.locator(".milestone-chip")).toContainText(key);
    await page.getByRole("button",{name:/^Milestone/}).click();await page.getByRole("menuitemcheckbox",{name:`${key} · ${name}`}).click();await page.keyboard.press("Escape");
    await expect(page).toHaveURL(new RegExp(`milestone=${key}`));await expect(row).toBeVisible();

    // The milestone lists the task under its board.
    await page.goto(milestoneUrl);
    await expect(page.getByRole("region",{name:"Tasks in this milestone"})).toContainText(title);
    await expect(page.getByRole("region",{name:"Scope history"})).toContainText("added a task");

    // The list shows it in order with its work, and Triage renders its three queues.
    await page.goto("/milestones");
    const listed=page.locator("li.ms-row",{hasText:name});await expect(listed).toContainText("0 of 1 task done");
    // Rows are not dragged; the arrows reorder, and a click anywhere on the row opens the milestone.
    await expect(page.locator("li.ms-row[draggable=true]")).toHaveCount(0);
    await expect(listed.getByRole("button",{name:/^Move M\d+ (up|down)$/}).first()).toBeVisible();
    await listed.locator(".ms-progress, .ms-outcome, .ms-meta").first().click({position:{x:4,y:4}});
    await expect(page).toHaveURL(/[?&]id=/);await expect(page.getByRole("region",{name:"Tasks in this milestone"})).toContainText(title);
    await page.goBack();await expect(listed).toBeVisible();
    await page.goto("/milestones/triage");
    const tabs=page.getByRole("tablist",{name:"Triage queues"});
    for(const tab of ["Unplaced","Suggested by agents","Waiting on approvers"])await expect(tabs.getByRole("tab",{name:new RegExp(`^${tab}`)})).toBeVisible();
    await tabs.getByRole("tab",{name:/^Waiting on approvers/}).click();
    await expect(page).toHaveURL(/show=requests/);await expect(page.getByRole("grid",{name:"Unplaced tasks"})).toHaveCount(0);
});

test("an active milestone takes new work only through a scope request its approvers approve",async({page,browser})=>{
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("admin@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
    const stamp=`${Date.now()} ${crypto.randomUUID().slice(0,8)}`,name=`Locked launch ${stamp}`,title=`Late work ${stamp}`;
    // The owner cannot approve alone: the synthetic editor approves, signed in on its own. Its handle differs by database
    // and other synthetic users share its prefix, so it is read from its own session.
    const editorContext=await browser.newContext({baseURL:new URL(page.url()).origin}),editor=await editorContext.newPage();
    await editor.goto("/login");await editor.getByLabel("Email",{exact:true}).fill("editor@synthetic.invalid");await editor.getByLabel("Password",{exact:true}).fill(password!);await editor.getByRole("button",{name:"Sign in",exact:true}).click();await expect(editor).toHaveURL("/");
    const editorHandle=await editor.evaluate(async()=>(await (await fetch("/api/users/me")).json()).user.handle as string);
    await page.goto("/milestones");await page.getByRole("button",{name:"New milestone"}).click();
    const form=page.getByRole("form",{name:"New milestone"});
    await form.getByLabel("Title",{exact:true}).fill(name);await form.getByLabel("Check 1",{exact:true}).fill("Payments settle");
    await form.getByRole("button",{name:"Add a check"}).click();await form.getByLabel("Check 2",{exact:true}).fill("A failed payment shows a retry");
    await form.getByRole("group",{name:"Approvers"}).getByRole("checkbox",{name:`@${editorHandle}`,exact:true}).check();
    await form.getByRole("button",{name:"Create milestone"}).click();await expect(page).toHaveURL(/\/milestones\?id=/);const milestoneUrl=page.url();
    const key=(/M\d+/.exec(await page.locator(".page-heading .eyebrow").innerText())??[""])[0];
    // Asking makes a request; the sole approver's approval makes it active.
    await page.getByRole("button",{name:"Ask approvers to make it active"}).click();await page.getByRole("button",{name:"Ask approvers",exact:true}).click();
    await expect(page.getByRole("region",{name:"Scope requests"})).toContainText("Waiting on approvers");
    await editor.goto(milestoneUrl);await editor.getByRole("region",{name:"Scope requests"}).getByRole("button",{name:"Approve",exact:true}).click();
    await expect(editor.locator(".page-heading .eyebrow")).toContainText("Active");
    await page.reload();await expect(page.locator(".page-heading .eyebrow")).toContainText("Active");
    await expect(page.getByRole("button",{name:"Mark reached"})).toBeVisible();

    // Choosing the active milestone on a task asks for the check it serves; the task keeps no milestone until approved.
    await page.goto("/tasks?view=all");await page.getByRole("button",{name:"Add task",exact:true}).click();await page.getByLabel("New task title").fill(title);await page.getByRole("button",{name:"Create task",exact:true}).click();
    await page.getByLabel("Search tasks").fill(title);await page.locator("table.task-table tbody tr",{hasText:title}).first().locator(".task-key").click();
    const details=page.getByRole("region",{name:"Task details"});
    await details.getByRole("combobox",{name:"Milestone"}).click();await page.getByRole("option",{name:new RegExp(`^${key} · `)}).click();
    const ask=details.getByRole("form",{name:`Ask to add this task to ${key}`});
    await expect(ask.getByRole("button",{name:"Ask approvers"})).toBeDisabled();
    await ask.getByLabel("Which Reached-when check does this serve?").selectOption({index:2});await ask.getByLabel("Why it belongs").fill("Retry needs the saved card");
    await ask.getByRole("button",{name:"Ask approvers"}).click();
    await expect(details.getByRole("complementary",{name:"Milestone notes"})).toContainText("approvers decide its scope");
    await expect(details.getByRole("combobox",{name:"Milestone"})).toContainText("None");

    // Triage shows the request with the check it cites; approving places the task.
    await editor.goto(`/milestones/triage?show=requests&milestone=${key}`);
    const card=editor.locator(".milestone-request",{hasText:title});await expect(card).toContainText("A failed payment shows a retry");
    await card.getByRole("button",{name:"Approve",exact:true}).click();
    await expect(card).toHaveCount(0);await editorContext.close();
    await page.goto(milestoneUrl);await expect(page.getByRole("region",{name:"Tasks in this milestone"})).toContainText(title);
});

test("Triage places a shift-clicked range in one go, accepts a suggestion inline, moves and approves in bulk, and IDs never wrap",async({page})=>{
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("admin@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
    const stamp=`${Date.now()} ${crypto.randomUUID().slice(0,8)}`;
    const call=(operation:string,input:unknown)=>page.evaluate(async([operation,input])=>{const r=await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})});const body=await r.json();if(body.error)throw new Error(body.error.message);return body.data;},[operation,input] as const);
    const me=await page.evaluate(async()=>(await (await fetch("/api/users/me")).json()).user.id as number);
    const board=(await call("boards.list",{}) as {id:string;schema_version:number;archived:boolean}[]).find(b=>!b.archived)!;
    const milestone=(await call("milestones.save",{title:`Triage target ${stamp}`,ownerId:String(me),idempotencyKey:crypto.randomUUID()}) as {milestone:{id:string;key:string}}).milestone;
    const titles=["Invoice footer wording","Courier map pins","Password reset email","Holiday banner art"].map(t=>`${t} ${stamp}`);
    const tasks:{id:string;task_key:string}[]=[];
    for(const title of titles)tasks.push(await call("tasks.create",{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:crypto.randomUUID(),patch:{title},notDuplicate:{}}) as {id:string;task_key:string});
    await call("milestones.suggest",{items:[{boardId:board.id,taskId:tasks[3].task_key,milestoneId:milestone.key,reason:"It belongs with the triage target"}],idempotencyKey:crypto.randomUUID()});
    await page.goto(`/milestones/triage?q=${encodeURIComponent(stamp)}&group=none`);
    const list=page.getByRole("grid",{name:"Unplaced tasks"});
    const row=(i:number)=>list.locator(".triage-row",{hasText:titles[i]});
    await expect(row(0)).toBeVisible();
    // Keys sit on one line, whatever their length.
    for(let i=0;i<4;i++){const key=row(i).locator(".task-key");const box=await key.boundingBox();expect(box!.height).toBeLessThan(24);}
    // The suggestion shows its target and reason beside the task, with a one-click accept.
    await expect(row(3)).toContainText("It belongs with the triage target");
    await row(3).getByRole("button",{name:new RegExp(`^Accept: place ${tasks[3].task_key}`)}).click();
    await expect(page.locator(".triage-outcome")).toContainText("1 suggestion accepted");
    await expect(row(3)).toHaveCount(0);
    // Click the first, shift-click the third: three selected, placed from the action bar.
    await row(0).getByRole("checkbox").click();await row(2).getByRole("checkbox").click({modifiers:["Shift"]});
    const bar=page.getByRole("toolbar",{name:"3 selected"});await expect(bar).toBeVisible();
    await bar.getByLabel("Place the selected tasks in a planned milestone").selectOption(milestone.id);
    await expect(page.locator(".triage-outcome")).toContainText(`3 tasks placed in ${milestone.key}`);
    await expect(list).toHaveCount(0);
    // The milestone lists them, and can send one back to Triage.
    await page.goto(`/milestones?id=${milestone.id}`);
    const section=page.getByRole("region",{name:"Tasks in this milestone"});
    for(const title of titles)await expect(section).toContainText(title);
    // Two selected at once go back to Triage from the milestone page.
    await section.getByLabel(`Select ${tasks[0].task_key}`).check();await section.getByLabel(`Select ${tasks[1].task_key}`).check();
    await section.getByLabel("Move the selected tasks").selectOption("triage");
    await expect(section).not.toContainText(titles[0]);await expect(section).not.toContainText(titles[1]);await expect(section).toContainText(titles[2]);

    // Requests waiting on the viewer are approved together from Triage.
    const members=await call("members.list",{}) as {id:string;email:string}[];const editorId=members.find(m=>m.email==="editor@synthetic.invalid")!.id;
    const asks:string[]=[];
    for(const label of ["first","second"]){
        const m=(await call("milestones.save",{title:`Bulk approve ${label} ${stamp}`,ownerId:String(me),approvers:[String(me),editorId],checks:[{text:"It works"}],idempotencyKey:crypto.randomUUID()}) as {milestone:{key:string;version:number}}).milestone;
        asks.push(m.key);await call("milestones.activate",{milestoneId:m.key,expectedVersion:m.version,idempotencyKey:crypto.randomUUID()});
    }
    await page.goto("/milestones/triage?show=requests");
    const mine=page.getByRole("region",{name:"Needs your vote"});
    for(const key of asks)await mine.locator(".milestone-request",{hasText:new RegExp(`${key}(?!\\d)`)}).getByRole("checkbox").check();
    const votes=page.getByRole("toolbar",{name:"2 requests selected"});await votes.getByRole("button",{name:/^Approve all 2/}).click();
    await expect(page.locator(".triage-outcome")).toContainText("your approval is recorded on 2 more that still wait for others");
});

test("a batch bigger than one page is selected and accepted together, and stale suggestions say so beside Accept",async({page})=>{
    const uri=new URL(process.env.PACT_TEST_DATABASE_URL??process.env.DATABASE_URL??"http://invalid");
    test.skip(!["localhost","127.0.0.1"].includes(uri.hostname)||!uri.pathname.endsWith("_test"),"Use an isolated seeded synthetic database");
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("admin@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
    const stamp=`${Date.now()} ${crypto.randomUUID().slice(0,8)}`,size=205;
    const call=(operation:string,input:unknown)=>page.evaluate(async([operation,input])=>{const r=await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})});const body=await r.json();if(body.error)throw new Error(body.error.message);return body.data;},[operation,input] as const);
    const me=await page.evaluate(async()=>(await (await fetch("/api/users/me")).json()).user.id as number);
    const board=(await call("boards.create",{key:`P${Date.now().toString(36).toUpperCase().slice(-8)}`,name:`Paged board ${stamp}`,timezone:"UTC",idempotencyKey:crypto.randomUUID()})) as {id:string;schema_version:number};
    type Saved={milestone:{id:string;key:string;version:number}};
    const milestone=(await call("milestones.save",{title:`Big batch ${stamp}`,ownerId:String(me),idempotencyKey:crypto.randomUUID()}) as Saved).milestone;
    // One task through PACT, then copies of it, so the batch does not use up the signed-in member's request limit.
    const first=await call("tasks.create",{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:crypto.randomUUID(),patch:{title:`Paged task ${stamp}`},notDuplicate:{}}) as {id:string};
    const pool=new Pool({connectionString:uri.toString()});let tasks:{id:string}[];
    try{
        await pool.query("INSERT INTO pact.tasks(id,board_id,data) SELECT gen_random_uuid(),board_id,jsonb_set(data,'{title}',to_jsonb((data->>'title')||' '||n)) FROM pact.tasks,generate_series(2,$2::int) n WHERE id=$1",[first.id,size]);
        tasks=(await pool.query("SELECT id FROM pact.tasks WHERE board_id=$1",[board.id])).rows;
    }finally{await pool.end();}
    // Unplaced work comes a page at a time; selecting all of it reads the rest.
    await page.goto(`/milestones/triage?board=${board.id}`);
    const main=page.locator("main").filter({visible:true});
    await expect(main.locator(".triage-row")).toHaveCount(200);
    await main.getByRole("checkbox",{name:`Select all ${size}`}).click();
    await expect(page.getByRole("toolbar",{name:`${size} selected`})).toBeVisible();
    await expect(main.getByRole("checkbox",{name:`Select all ${size}`})).toBeChecked();

    await call("milestones.suggest",{items:tasks.map(t=>({boardId:board.id,taskId:t.id,milestoneId:milestone.key,reason:"It belongs"})),idempotencyKey:crypto.randomUUID()});
    // Changing the milestone's rules makes every suggestion stale.
    await call("milestones.save",{milestoneId:milestone.id,expectedVersion:milestone.version,belongs:"Reworded rule",idempotencyKey:crypto.randomUUID()});
    await page.goto(`/milestones/triage?show=suggested&milestone=${milestone.key}`);
    await expect(main.locator(".triage-row")).toHaveCount(size);
    await main.getByRole("button",{name:`Accept all ${size} for ${milestone.key}`}).click();
    const outcome=main.locator(".triage-outcome");
    await expect(outcome).toContainText(`0 suggestions accepted, ${size} not accepted.`);
    await expect(outcome).toBeInViewport();
    await outcome.getByRole("button",{name:`Accept all ${size} anyway`}).click();
    await expect(outcome).toContainText(`${size} suggestions accepted.`);
    await expect(main.locator(".triage-row")).toHaveCount(0);
    const placed=await call("milestones.get",{milestoneId:milestone.id}) as {tasks:unknown[]};expect(placed.tasks).toHaveLength(size);
});

test("Triage acts only on rows you can see, keeps keys on the focused row, and long names wrap on a phone",async({page})=>{
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("admin@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
    const stamp=`${Date.now()} ${crypto.randomUUID().slice(0,8)}`;
    const call=(operation:string,input:unknown)=>page.evaluate(async([operation,input])=>{const r=await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})});const body=await r.json();if(body.error)throw new Error(body.error.message);return body.data;},[operation,input] as const);
    const me=await page.evaluate(async()=>(await (await fetch("/api/users/me")).json()).user.id as number);
    const board=(await call("boards.create",{key:`V${Date.now().toString(36).toUpperCase().slice(-8)}`,name:`A board with a very long name that has to wrap on a phone screen ${stamp}`,timezone:"UTC",idempotencyKey:crypto.randomUUID()})) as {id:string;schema_version:number};
    const titles=["Gift card balance page","Warehouse barcode labels"].map(t=>`${t} ${stamp}`);
    for(const title of titles)await call("tasks.create",{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:crypto.randomUUID(),patch:{title},notDuplicate:{}});
    const milestone=(await call("milestones.save",{title:`A milestone whose title is long enough to overflow a phone unless it wraps ${stamp}`,ownerId:String(me),idempotencyKey:crypto.randomUUID()}) as {milestone:{id:string;key:string}}).milestone;
    await page.goto(`/milestones/triage?board=${board.id}`);
    const list=page.getByRole("grid",{name:"Unplaced tasks"});
    await list.getByRole("checkbox",{name:/^Select every task in/}).check();
    await expect(page.getByRole("toolbar",{name:"2 selected"})).toBeVisible();
    // Collapsing the group keeps its selection but takes it out of reach of the bar.
    await list.locator(".triage-group-toggle").click();
    await expect(page.getByRole("toolbar",{name:/selected$/})).toHaveCount(0);
    await list.locator(".triage-group-toggle").click();
    await expect(page.getByRole("toolbar",{name:"2 selected"})).toBeVisible();
    await page.getByRole("button",{name:"Clear",exact:true}).click();
    // A row shortcut pressed while focus is on the group's checkbox leaves the remembered row alone.
    await list.locator(".triage-row",{hasText:titles[1]}).click({position:{x:400,y:10}});
    await expect(page.getByRole("toolbar",{name:"1 selected"})).toBeVisible();
    await list.getByRole("checkbox",{name:/^Select every task in/}).focus();await page.keyboard.press("x");
    await expect(page.getByRole("toolbar",{name:"1 selected"})).toBeVisible();
    await page.getByRole("button",{name:"Clear",exact:true}).click();
    // Keys move focus; Space on a checkbox stays the checkbox's; p opens only the focused row's picker.
    const first=list.locator(".triage-row",{hasText:titles[0]});
    await first.getByRole("checkbox").focus();await page.keyboard.press("Space");
    await expect(first.getByRole("checkbox")).toBeChecked();await expect(page.getByRole("toolbar",{name:"1 selected"})).toBeVisible();
    await first.click({position:{x:400,y:10}});await page.keyboard.press("p");
    await expect(first.locator(".triage-quick-place")).toBeFocused();
    await first.locator(".triage-quick-place").selectOption(milestone.id);
    await expect(page.locator(".triage-outcome")).toContainText(`1 task placed in ${milestone.key}`);
    // Long names wrap at 390px, and nothing scrolls sideways.
    await page.setViewportSize({width:390,height:844});
    for(const url of [`/milestones/triage?board=${board.id}&group=board`,"/milestones",`/milestones?id=${milestone.id}`]){
        await page.goto(url);await page.waitForLoadState("networkidle");
        const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
        expect(overflow,url).toBeLessThanOrEqual(0);
    }
    const key=page.locator(".ms-task .task-key").first();if(await key.count()){const box=await key.boundingBox();expect(box!.height).toBeLessThan(24);}
});

test("a finished milestone is offered for closing, celebrates once per person, and is archived from its card",async({page})=>{
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("admin@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
    const stamp=`${Date.now()} ${crypto.randomUUID().slice(0,8)}`;
    const call=(operation:string,input:unknown)=>page.evaluate(async([operation,input])=>{const r=await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})});const body=await r.json();if(body.error)throw new Error(body.error.message);return body.data;},[operation,input] as const);
    const me=await page.evaluate(async()=>(await (await fetch("/api/users/me")).json()).user.id as number);
    const board=(await call("boards.list",{}) as {id:string;schema_version:number;archived:boolean}[]).find(b=>!b.archived)!;
    const milestone=(await call("milestones.save",{title:`Party ${stamp}`,ownerId:String(me),checks:[{text:"It works"}],targetDate:"2099-01-01",idempotencyKey:crypto.randomUUID()}) as {milestone:{id:string;key:string}}).milestone;
    const envelope=()=>({boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:crypto.randomUUID()});
    const task=await call("tasks.create",{...envelope(),patch:{title:`Lantern parade ${stamp}`,milestoneId:milestone.id},notDuplicate:{}}) as {id:string;version:number};
    await call("tasks.update",{...envelope(),taskId:task.id,expectedVersion:task.version,patch:{statusId:"done"}});

    // Work done but a check open: the overview and the top of the page say so. Ticking it there offers to mark it reached.
    // Being at 100% is celebrated right on the overview, once.
    const confetti=page.locator("canvas.confetti"),toTick=page.getByRole("link",{name:`${milestone.key}: all work done, 1 check to tick`});
    await page.goto("/milestones");await expect(confetti).toHaveCount(1);await expect(confetti).toHaveCount(0);
    await page.reload();await expect(toTick).toBeVisible();await page.waitForTimeout(800);await expect(confetti).toHaveCount(0);
    await toTick.click();const ready=page.getByRole("complementary",{name:"Ready to mark reached"});
    await expect(page.getByRole("region",{name:"Progress",exact:true})).toContainText("100%");await expect(ready).toHaveCount(0);
    const left=page.getByRole("complementary",{name:"Checks left"});await left.getByRole("checkbox",{name:"Tick: It works"}).click();await expect(ready).toBeVisible();await expect(left).toHaveCount(0);
    // The overview offers it too, and its link opens the milestone.
    await page.goto("/milestones");const attention=page.getByRole("navigation",{name:"Needs attention"});
    await attention.getByRole("link",{name:`${milestone.key} is ready to mark reached`}).click();
    await expect(page.getByRole("button",{name:"Mark reached",exact:true})).toHaveCount(1);
    await ready.getByRole("button",{name:"Mark reached"}).click();
    // Reached elsewhere first, so the overview points it out to someone who has not opened it since.
    const version=(await call("milestones.get",{milestoneId:milestone.id}) as {version:number}).version;
    await call("milestones.reach",{milestoneId:milestone.id,expectedVersion:version,idempotencyKey:crypto.randomUUID()});
    await page.goto("/milestones");await attention.getByRole("link",{name:`${milestone.key} is reached`}).click();
    const card=page.getByRole("region",{name:"Milestone reached"});
    await expect(card).toContainText("1 task done");await expect(card).toContainText("1 check proven");await expect(card).toContainText("before its target");
    await expect(confetti).toHaveCount(1);await expect(confetti).toHaveCount(0);

    // Seen once: no burst on the next visit, but it can be replayed, and it never blocks the page.
    await page.reload();await expect(card).toBeVisible();await page.waitForTimeout(800);await expect(confetti).toHaveCount(0);
    await card.getByRole("button",{name:"Celebrate again"}).click();await expect(confetti).toHaveCount(1);
    await card.getByRole("button",{name:"Archive",exact:true}).click();
    await expect(page.getByRole("complementary",{name:"Archived"})).toBeVisible();await expect(card).toBeVisible();await expect(card.getByRole("button",{name:"Archive",exact:true})).toHaveCount(0);
    await page.goto("/milestones");await expect(page.getByRole("heading",{level:1,name:"Milestones"})).toBeVisible();await page.waitForLoadState("networkidle");
    await expect(page.getByRole("link",{name:`${milestone.key} is reached`})).toHaveCount(0);

    // With reduced motion the card stands alone.
    await page.emulateMedia({reducedMotion:"reduce"});await page.evaluate(()=>localStorage.clear());
    await page.goto(`/milestones?id=${milestone.id}`);await expect(card).toBeVisible();await page.waitForTimeout(800);
    await expect(confetti).toHaveCount(0);await expect(card.getByRole("button",{name:"Celebrate again"})).toBeHidden();
});

test("a milestone shows how far along it is, can be locked, closed and archived, and comes back",async({page})=>{
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("admin@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
    const stamp=`${Date.now()} ${crypto.randomUUID().slice(0,8)}`;
    const call=(operation:string,input:unknown)=>page.evaluate(async([operation,input])=>{const r=await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})});const body=await r.json();if(body.error)throw new Error(body.error.message);return body.data;},[operation,input] as const);
    const me=await page.evaluate(async()=>(await (await fetch("/api/users/me")).json()).user.id as number);
    const board=(await call("boards.list",{}) as {id:string;schema_version:number;archived:boolean}[]).find(b=>!b.archived)!;
    const milestone=(await call("milestones.save",{title:`Settled ${stamp}`,ownerId:String(me),checks:[{text:"It works"}],targetDate:"2099-01-01",idempotencyKey:crypto.randomUUID()}) as {milestone:{id:string;key:string}}).milestone;
    const envelope=()=>({boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:crypto.randomUUID()});
    const make=async(title:string,patch:object,statusId?:string)=>{const t=await call("tasks.create",{...envelope(),patch:{title:`${title} ${crypto.randomUUID().replaceAll("-"," ")} ${stamp}`,...patch}}) as {id:string;version:number;task_key:string};if(statusId)await call("tasks.update",{...envelope(),taskId:t.id,expectedVersion:t.version,patch:{statusId}});return t;};
    await make("Harbor bell restoration",{milestoneId:milestone.id},"done");
    const late=await make("Copper kettle telemetry",{milestoneId:milestone.id,dueDate:"2020-01-01"});
    const loose=await make("Origami drone charter",{});

    // Half done, with the overdue work named; pressing a count narrows the task list, in the address.
    await page.goto(`/milestones?id=${milestone.id}`);
    const progress=page.getByRole("region",{name:"Progress",exact:true}),tasks=page.getByRole("region",{name:"Tasks in this milestone"});
    await expect(progress).toContainText("50%");await expect(progress).toContainText("1 of 2 tasks done");
    await expect(progress.getByRole("region",{name:"Due next"})).toContainText(late.task_key);
    const notStarted=progress.getByRole("button",{name:/not started/});await notStarted.focus();await page.keyboard.press("Enter");await expect(page).toHaveURL(/state=not_started/);
    await expect(tasks.getByRole("heading",{level:2})).toBeFocused();
    await expect(tasks).toContainText("Copper kettle telemetry");await expect(tasks).not.toContainText("Harbor bell restoration");
    await page.reload();await expect(tasks).not.toContainText("Harbor bell restoration");
    await tasks.getByRole("button",{name:"Show every task"}).click();await expect(tasks).toContainText("Harbor bell restoration");

    // Locked: it says who and why, and a task cannot choose it.
    await page.getByRole("button",{name:"Lock",exact:true}).click();
    const lock=page.getByRole("form",{name:`Lock ${milestone.key}`});await lock.getByLabel(/^Why/).fill("Scope is final");await lock.getByRole("button",{name:`Lock ${milestone.key}`}).click();
    const banner=page.getByRole("complementary",{name:"Locked"});await expect(banner).toContainText("Scope is final");await expect(page.getByRole("status",{name:"What happened"})).toBeFocused();
    await page.goto(`/tasks?boardId=${board.id}&taskId=${loose.id}`);
    await page.getByRole("region",{name:"Task details"}).getByRole("combobox",{name:"Milestone"}).click();
    await expect(page.getByRole("option",{name:new RegExp(`^${milestone.key} · .*\\(locked\\)$`)})).toHaveAttribute("aria-disabled","true");await page.keyboard.press("Escape");
    await page.goto(`/milestones?id=${milestone.id}`);await banner.getByRole("button",{name:"Unlock"}).click();await expect(banner).toHaveCount(0);

    // Closed from planned with a reason, put away, and brought back from the list.
    await page.getByRole("button",{name:"Mark reached",exact:true}).first().click();await page.getByLabel("Why reach it anyway").fill("The kettle waits");
    await page.locator("form.milestone-inline-form").getByRole("button",{name:"Mark reached"}).click();
    await page.getByRole("button",{name:"Archive",exact:true}).click();await expect(page.getByRole("complementary",{name:"Archived"}).getByRole("button",{name:"Bring back"})).toBeVisible();
    await page.goto("/milestones?closed=1");await expect(page.getByRole("button",{name:/archived milestone/})).toBeVisible();await expect(page.locator("li.ms-row",{hasText:stamp})).toHaveCount(0);
    await page.getByRole("button",{name:/^Show \d+ archived milestone/}).click();await expect(page).toHaveURL(/archived=1/);
    await page.getByRole("button",{name:`Bring back ${milestone.key}`}).click();
    await expect(page.getByRole("region",{name:"Closed milestones"}).locator("li.ms-row",{hasText:stamp})).toContainText("1 of 1 task done");
});
