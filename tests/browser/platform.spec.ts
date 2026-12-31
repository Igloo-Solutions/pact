import { test,expect } from "@playwright/test";
import { createHmac } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { pack, unpack } from "../../src/modules/pocs/archive";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const password=process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password,"Set the isolated synthetic fixture password");
test("anonymous routes, login, table edit, failed-save recovery and keyboard drawer",async({page,request})=>{
    for(const route of ["/api/users","/api/v1/api-keys","/api/v1/mcp-usage"]){const response=await request.get(route);expect([401,403]).toContain(response.status());}
    await page.goto("/tasks");await expect(page).toHaveURL(/\/login\?returnTo=/);
    await page.getByLabel("Email",{exact:true}).fill("editor@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();
    await expect(page.locator(".board-page h1").filter({ visible: true })).toBeVisible();
    const title=`Browser fixture ${Date.now()}`;await page.getByRole("button",{name:"Add task",exact:true}).click();await page.getByLabel("New task title").fill(title);await page.getByRole("button",{name:"Create task",exact:true}).click();
    const row=page.getByRole("row").filter({hasText:title}).first();await expect(row).toBeVisible();
    await row.getByRole("button",{name:`Edit Task: ${title}`,exact:true}).click();await page.getByRole("textbox",{name:"Task",exact:true}).fill(title+" edited");await page.keyboard.press("Enter");await expect(row).toContainText(title+" edited");
    await row.getByRole("button",{name:"Edit Priority: normal",exact:true}).click();await page.keyboard.press("Escape");
    // Clicking the title opens the task; renaming has its own button.
    await row.getByRole("link",{name:new RegExp(`^Open task [A-Z0-9]+-\\d+: ${title} edited$`)}).click();await expect(page.getByRole("region",{name:"Task details"})).toBeVisible();await expect(page.locator("table.task-table")).toHaveCount(0);
    await page.getByRole("region",{name:"Task details"}).getByLabel("New comment").fill("Synthetic browser comment");await page.getByRole("button",{name:"Comment",exact:true}).click();await expect(page.getByRole("region",{name:"Task details"}).locator("article > p").filter({hasText:/^Synthetic browser comment$/})).toBeVisible();
    await page.getByRole("region",{name:"Task details"}).getByRole("combobox",{name:"Status",exact:true}).click();await page.getByRole("option",{name:"In progress",exact:true}).click();await expect(page.getByRole("region",{name:"Task details"}).getByRole("combobox",{name:"Status",exact:true})).toContainText("In progress");
    const me=await page.evaluate(async()=>{const me=await fetch("/api/users/me").then(r=>r.json());const pixel="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";const r=await fetch(`/api/users/${me.user.id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({displayName:"Editor Person",avatar:pixel})});return {id:String(me.user.id),status:r.status};});expect(me.status).toBe(200);
    await page.reload();await expect(page.getByRole("region",{name:"Task details"})).toBeVisible();await page.getByRole("region",{name:"Task details"}).getByRole("combobox",{name:"Assignee",exact:true}).click();await page.getByRole("option",{name:/Editor Person/}).click();await expect(page.getByRole("region",{name:"Task details"}).getByRole("combobox",{name:"Assignee",exact:true})).toContainText("Editor Person");
    // Who made the task is shown in its details, and cannot be edited.
    await expect(page.getByRole("region",{name:"Task details"}).locator(".prop",{hasText:"Created by"})).toBeVisible();
    const description=page.getByRole("region",{name:"Description",exact:true});
    await expect(description).toContainText("No description.");
    await description.getByRole("button",{name:"Add a description"}).click();
    await description.getByRole("textbox",{name:"Description",exact:true}).fill("Browser and agent parity fixture");
    await description.getByRole("button",{name:"Save description"}).click();
    await expect(description.getByText("Browser and agent parity fixture",{exact:true})).toBeVisible();
    await expect(description.getByRole("button",{name:"Edit description"})).toBeVisible();
    await page.keyboard.press("Escape");await expect(page.getByRole("region",{name:"Task details"})).toHaveCount(0);
    // Back on the board the row shows what the task page changed, and who made it.
    await expect(row).toContainText("In progress");await expect(row).toContainText("Editor Person");await expect(row.locator(".offer-control img.avatar-image")).toBeVisible();await expect(row.locator(".offer-control .avatar")).toHaveAttribute("title",/Editor Person · @editor[\w-]* · editor@synthetic\.invalid/);
    await expect(page.getByRole("columnheader",{name:"Created by"})).toBeVisible();await expect(row.locator(".creator-cell")).toBeVisible();await expect(row.locator(".creator-cell").locator("xpath=ancestor::td").getByRole("button")).toHaveCount(0);
    // Every column sorts, each on its own, and none is refused by the server.
    for(const header of await page.locator("table.task-table thead th[aria-sort]").all()){const name=(await header.getByRole("button").innerText()).replace(/[↑↓]/g,"").trim();await header.getByRole("button").click();await expect(header,name).toHaveAttribute("aria-sort","ascending");await expect(page.locator("table.task-table thead th[aria-sort=ascending]")).toHaveCount(1);await expect(page.locator(".pact-page").getByRole("alert").filter({hasText:/\S/}),name).toHaveCount(0);await header.getByRole("button").click();await expect(header,name).toHaveAttribute("aria-sort","descending");await expect(page.locator(".pact-page").getByRole("alert").filter({hasText:/\S/}),name).toHaveCount(0);}
    await expect.poll(()=>new URLSearchParams(new URL(page.url()).search).get("sort")).toMatch(/:desc$/);
    // What the board is showing lives in the address: it survives a refresh and Back closes the task.
    await page.getByLabel("Search tasks").fill(title);await expect.poll(()=>new URLSearchParams(new URL(page.url()).search).get("q")).toBe(title);
    await page.getByRole("region",{name:"Board tools"}).getByRole("combobox",{name:"Group by"}).click();await page.getByRole("option",{name:"Status",exact:true}).click();
    await expect(page).toHaveURL(/group=statusId/);
    await page.reload();await expect(page.getByLabel("Search tasks")).toHaveValue(title);await expect(page.getByRole("region",{name:"Board tools"}).getByRole("combobox",{name:"Group by"})).toContainText("Status");
    const filtered=page.url();
    await page.getByRole("link",{name:/^Open task [A-Z0-9]+-/}).first().click();await expect(page).toHaveURL(/taskId=/);await expect(page.getByRole("region",{name:"Task details"})).toBeVisible();
    await page.reload();await expect(page.getByRole("region",{name:"Task details"})).toBeVisible();
    await page.goBack();await expect(page).toHaveURL(filtered);await expect(page.getByRole("region",{name:"Task details"})).toHaveCount(0);
    await page.getByLabel("Search tasks").fill("");await expect(page).not.toHaveURL(/q=/);
    const accessibility=await new AxeBuilder({page}).include(".pact-page").withTags(["wcag2a","wcag2aa"]).analyze();expect(accessibility.violations).toEqual([]);
    await page.evaluate(()=>{window.scrollTo(0,0);document.querySelector(".board-table-wrap")!.scrollLeft=0;});
    await page.screenshot({path:".scratch/task-board-desktop.png",fullPage:true});
    // On a phone and an upright tablet the fields people act on stay on screen, and nothing scrolls sideways.
    for(const width of [820,390]){
        await page.setViewportSize({width,height:width===390?844:1180});const status=row.locator('[data-col="statusId"]');await expect(status).toBeInViewport();
        const box=(await status.boundingBox())!;expect(box.x+box.width).toBeLessThanOrEqual(width);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    }
    await page.screenshot({path:".scratch/task-board-mobile.png",fullPage:true});
    await page.getByRole("button",{name:`Edit Task: ${title} edited`,exact:true}).click();const input=page.getByRole("textbox",{name:"Task",exact:true});await input.fill("Attempt retained after failure");
    await page.route("**/api/pact",route=>route.abort());await input.press("Enter");await expect(input).toHaveValue("Attempt retained after failure");await expect(page.getByText(/Failed to fetch|NetworkError|Load failed/)).toBeVisible();
});
test("viewer cannot elevate privileges and logout denies private data",async({page})=>{
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("reader@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
    // Other specs add boards, so open the seeded task on its own board rather than whichever board the list opens on.
    const seeded=await page.evaluate(async()=>{
        const call=async(operation:string,input:unknown)=>{const r=await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})});if(!r.ok)throw new Error(await r.text());return (await r.json()).data;};
        for(const board of await call("boards.list",{}) as {id:string}[]){
            const page=await call("tasks.list",{boardId:board.id,query:{limit:200}}) as {data:{id:string;data:{title?:string}}[]};
            const task=page.data.find(t=>t.data.title==="Verify private access");
            if(task)return {boardId:board.id,taskId:task.id};
        }
        throw new Error("The seeded task Verify private access is missing");
    });
    await page.goto(`/tasks?boardId=${seeded.boardId}&taskId=${seeded.taskId}`);
    const description=page.getByRole("region",{name:"Description",exact:true});
    await expect(description.getByRole("article")).toContainText("Synthetic demonstration task.");
    await expect(description.getByRole("button")).toHaveCount(0);
    await expect(description.getByRole("textbox")).toHaveCount(0);
    const results=await page.evaluate(async()=>{
        const me=await fetch("/api/users/me").then(r=>r.json());
        const statuses=[];
        for(const change of [{role:"admin"},{sectionScopes:["agent-rules"]},{disabled:true}]){
            const update=await fetch(`/api/users/${me.user.id}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(change)});
            statuses.push(update.status);
        }
        const unlock=await fetch("/api/users/unlock",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:"admin@synthetic.invalid"})});
        const after=await fetch("/api/users/me").then(r=>r.json());
        await fetch("/api/users/logout",{method:"POST"});
        const privateRead=await fetch("/api/v1/api-keys");return {statuses,unlockStatus:unlock.status,role:after.user.role,privateStatus:privateRead.status};
    });expect(results.statuses).toEqual([403,403,403]);expect(results.role).toBe("reader");expect(results.unlockStatus).toBe(403);expect([401,403]).toContain(results.privateStatus);
});
test("MCP and browser return the same task and revoked keys fail immediately",async({page})=>{
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("admin@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
    const result=await page.evaluate(async()=>{
        const call=async(operation:string,input:unknown)=>fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})}).then(r=>r.json());
        const boards=await call("boards.list",{}),board=boards.data.find((b:{key:string})=>b.key==="DEMO");
        const tasks=await call("tasks.list",{boardId:board.id,query:{limit:1}}),task=tasks.data.data[0];
        const keyResponse=await fetch("/api/v1/api-keys",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:"Synthetic browser MCP parity",scopes:["tasks:read","tasks:write"],sectionScopes:[],boardIds:[board.id],expiresAt:new Date(Date.now()+3600000).toISOString()})}).then(r=>r.json());
        const key=keyResponse.data;
        const mcp=()=>fetch("/mcp",{method:"POST",headers:{Authorization:`Bearer ${key.token}`,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"tasks.get",arguments:{input:{boardId:board.id,taskId:task.id}}}})});
        const first=await mcp();const body=await first.json();
        const deletion=await fetch(`/api/v1/api-keys/${key.key.id}`,{method:"DELETE"});
        if(deletion.status!==204)throw new Error(`Key revocation failed: ${deletion.status}`);
        const revoked=await mcp();
        return {browser:{id:task.id,version:task.version},status:first.status,mcp:body,revoked:revoked.status};
    });
    expect(result.status).toBe(200);const data=JSON.parse(result.mcp.result.content[0].text);expect({id:data.id,version:data.version}).toEqual(result.browser);expect(result.revoked).toBe(401);
});
test("synthetic two-person agreement applies once and the browser links its decision to a task",async({page,browser})=>{
    const login=async(target:typeof page,email:string)=>{await target.goto("/login");await target.getByLabel("Email",{exact:true}).fill(email);await target.getByLabel("Password",{exact:true}).fill(password!);await target.getByRole("button",{name:"Sign in",exact:true}).click();await expect(target).toHaveURL("/");};
    await login(page,"admin@synthetic.invalid");
    const fixture=await page.evaluate(async()=>{
        const call=async(operation:string,input:unknown)=>{
            // Synthetic first-wording fixtures explicitly compare the subjects already in this test instance.
            const content = input as Record<string, unknown>;
            if ((operation === "context.propose" && !content.recordId) || (operation === "context.capture" && content.createDocument === true)) {
                const newDocumentReason = "This is an independent synthetic browser test subject, separate from the other fixtures.";
                const checked = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "context.preflight", input: { documentMode: "new", baseRevision: 0, title: content.title, body: content.body, newDocumentReason } }) }).then(response => response.json());
                if (checked.error) throw new Error(checked.error.message);
                input = { ...content, ...(operation === "context.propose" ? { documentMode: "new" } : {}), newDocumentReason, comparedRecords: checked.data.relatedMasters.map((master: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: master.recordId, revision: master.revision, ...(master.pending ? { proposalId: master.pending.id, proposalRevision: master.pending.revision } : {}) })) };
            }
const response=await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})});const body=await response.json();if(!response.ok)throw new Error(body.error.message);return body.data;};
        const members=await call("members.list",{}),admin=members.find((m:{email:string})=>m.email==="admin@synthetic.invalid"),editor=members.find((m:{email:string})=>m.email==="editor@synthetic.invalid");
        const source=await call("context.capture",{title:"Synthetic browser policy evidence",body:"Synthetic test only. No customer approval or requirement is represented.",provenance:{originPath:"playwright synthetic fixture",type:"spec",conversionMethod:"Synthetic test text"},duplicate:"new-source",idempotencyKey:crypto.randomUUID()});
        const title="Synthetic browser decision "+Date.now();
        const proposal=await call("context.propose",{title,slug:title.toLowerCase().replaceAll(" ","-"),baseRevision:0,kind:"conflict",body:"Synthetic exact reviewed revision.",sources:[{sourceId:source.id,revision:source.revision}],owner:admin.id,rationale:"Synthetic reason: the fixture says so",nextAction:"Verify synthetic browser agreement",reviewOn:null,approvers:[admin.id,editor.id],idempotencyKey:crypto.randomUUID()});
        const vote={proposalId:proposal.id,revision:proposal.revision,policyRevision:proposal.policy_revision,baseRevision:0,decision:"approve",reason:"Synthetic test persona approval",idempotencyKey:crypto.randomUUID()};
        await call("context.vote",vote);return {proposal,vote};
    });
    const second=await browser.newPage();
    try{await login(second,"editor@synthetic.invalid");const status=await second.evaluate(async vote=>(await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"context.vote",input:{...vote,idempotencyKey:crypto.randomUUID()}})})).status,fixture.vote);expect(status).toBe(200);}finally{await second.close();}
    const application=await page.evaluate(async proposal=>{const input={proposalId:proposal.id,expectedRevision:proposal.revision,idempotencyKey:crypto.randomUUID()},call=()=>fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation:"context.apply",input})}).then(r=>r.json());const first=await call(),replay=await call();if(first.data.id!==replay.data.id)throw new Error("Application duplicated");return first.data;},fixture.proposal);
    await page.goto(`/decisions?id=${fixture.proposal.id}`);const receipt=page.locator("article.review-case");await expect(receipt.locator("code",{hasText:application.id})).toHaveCount(1);await receipt.getByText("Update a task from this decision",{exact:true}).click();await receipt.getByRole("combobox",{name:"Board",exact:true}).selectOption({label:"Synthetic demonstration"});await expect(receipt.getByRole("combobox",{name:"Task",exact:true}).locator("option").first()).toBeAttached();await receipt.getByRole("button",{name:"Apply task update",exact:true}).click();await expect(receipt.getByText("Task updated. The decision receipt is unchanged.",{exact:true})).toBeVisible();
});
test("POCs keep files exactly, preview every page, open in a new window, reject stale check-ins and support local CLI edits", async ({ page, request, browser }) => {
    await page.goto("/login"); await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid"); await page.getByLabel("Password", { exact: true }).fill(password!); await page.getByRole("button", { name: "Sign in", exact: true }).click(); await expect(page).toHaveURL("/", { timeout: 20000 });
    await page.goto("/pocs"); await page.getByRole("button", { name: "New POC", exact: true }).click(); await page.getByRole("combobox", { name: "Board", exact: true }).selectOption({ label: "Synthetic demonstration" });
    const title = `Synthetic POC ${Date.now()}`; await page.getByLabel("POC title", { exact: true }).fill(title); await page.getByRole("button", { name: "Create POC", exact: true }).click(); await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    const pocId = new URL(page.url()).searchParams.get("poc")!;
    const checkIn = async (name: string, buffer: Buffer, summary: string, base?: string) => { await page.getByRole("button", { name: "Check in new version", exact: true }).click(); await page.getByLabel("Complete POC ZIP", { exact: true }).setInputFiles({ name, mimeType: "application/zip", buffer }); await page.getByLabel("What changed?", { exact: true }).fill(summary); if (base) await page.getByLabel("Version you started from", { exact: true }).fill(base); await page.getByRole("button", { name: "Check in", exact: true }).click(); };
    const zip = await pack([{ path: "index.html", bytes: Buffer.from('<!doctype html><link rel="stylesheet" href="style.css"><h1 id="greeting">Initial preview</h1><p id="saved"></p><script src="app.js"></script>') }, { path: "style.css", bytes: Buffer.from("h1 { color: rgb(0, 128, 0); }") }, { path: "app.js", bytes: Buffer.from('document.querySelector("h1").textContent="Bundled script works";try{parent.document.body;document.body.dataset.isolated="false"}catch{document.body.dataset.isolated="true"}try{localStorage.setItem("poc-state","kept");document.getElementById("saved").textContent="Storage: "+localStorage.getItem("poc-state")}catch{document.getElementById("saved").textContent="Storage: refused"}') }]);
    await checkIn("synthetic.zip", zip, "Initial synthetic preview");
    await expect(page.getByRole("heading", { name: "Version 1", exact: true })).toBeVisible();
    const preview = page.frameLocator(".poc-stage iframe"); await expect(preview.getByRole("heading", { name: "Bundled script works", exact: true })).toBeVisible(); await expect(preview.locator("h1")).toHaveCSS("color", "rgb(0, 128, 0)"); await expect(preview.locator("body")).toHaveAttribute("data-isolated", "true");
    const audit = await new AxeBuilder({ page }).include(".pact-page").exclude("iframe").withTags(["wcag2a", "wcag2aa"]).analyze(); expect(audit.violations).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Phone", exact: true }).click();
    await expect(page.getByRole("button", { name: "Phone", exact: true })).toHaveAttribute("aria-pressed", "true");
    const frameLeft = await page.locator(".poc-stage iframe").evaluate(frame => frame.getBoundingClientRect().left);
    const canvasLeft = await page.locator(".poc-stage-canvas").evaluate(canvas => canvas.getBoundingClientRect().left);
    expect(frameLeft).toBeGreaterThanOrEqual(canvasLeft);
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Its own window is the prototype itself on the preview origin, where browser storage works.
    const [prototype] = await Promise.all([page.waitForEvent("popup"), page.getByRole("button", { name: "Open in new window", exact: true }).click()]);
    await expect(prototype).toHaveURL(/^http:\/\/127\.0\.0\.1:4322\/api\/poc-preview\//);
    await expect(prototype.getByRole("heading", { name: "Bundled script works", exact: true })).toBeVisible();
    await expect(prototype.locator("#saved")).toHaveText("Storage: kept");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy PACT link", exact: true }).click();
    const shared = await page.evaluate(() => navigator.clipboard.readText());
    expect(new URL(shared).pathname).toBe("/pocs");
    expect(new URL(shared).searchParams.get("version")).toBe("1");
    expect(shared).not.toContain("/api/poc-preview/");
    // Expire only this synthetic token, without changing either server or browser clocks.
    const expiredUrl = new URL(prototype.url()), parts = expiredUrl.pathname.split("/");
    const claim = JSON.parse(Buffer.from(parts[3].split(".")[0], "base64url").toString());
    const body = Buffer.from(JSON.stringify({ ...claim, expires: Date.now() - 1000 })).toString("base64url");
    parts[3] = `${body}.${createHmac("sha256", (process.env.PACT_SESSION_SECRET || process.env.PAYLOAD_SECRET)!).update(`pact-poc-preview-v1:${body}`).digest("base64url")}`;
    expiredUrl.pathname = parts.join("/");
    await prototype.setViewportSize({ width: 390, height: 844 });
    expect((await prototype.goto(expiredUrl.href))?.status()).toBe(401);
    await expect(prototype.getByRole("heading", { name: "This preview link has expired" })).toBeVisible();
    expect(await prototype.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const [recovery] = await Promise.all([prototype.waitForEvent("popup"), prototype.getByRole("link", { name: "Reopen in PACT" }).click()]);
    await expect(recovery.frameLocator(".poc-stage iframe").getByRole("heading", { name: "Bundled script works" })).toBeVisible();
    expect(new URL(recovery.url()).searchParams.get("version")).toBe("1");
    await recovery.close();
    const recipientContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const recipient = await recipientContext.newPage();
    await recipient.goto(shared);
    await expect(recipient).toHaveURL(/\/login\?returnTo=/);
    await recipient.getByLabel("Email", { exact: true }).fill("reader@synthetic.invalid");
    await recipient.getByLabel("Password", { exact: true }).fill(password!);
    await recipient.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(recipient.frameLocator(".poc-stage iframe").getByRole("heading", { name: "Bundled script works" })).toBeVisible();
    expect(new URL(recipient.url()).searchParams.get("version")).toBe("1");
    expect(new URL(recipient.url()).searchParams.get("page")).toBe("index.html");
    await recipientContext.close();
    await page.locator(".poc-stage iframe").evaluate((frame, url) => { (frame as HTMLIFrameElement).src = url; }, expiredUrl.href);
    await expect(preview.getByText(/above this preview/)).toBeVisible();
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await expect(preview.getByRole("heading", { name: "Bundled script works" })).toBeVisible();
    expect((await prototype.request.get("http://127.0.0.1:4322/pocs")).status()).toBe(404); await prototype.close();
    const link = await page.getByRole("link", { name: "Download version 1", exact: true }).first().getAttribute("href"); expect((await request.get(link!)).status()).toBe(401);
    const downloadEvent = page.waitForEvent("download"); await page.getByRole("link", { name: "Download version 1", exact: true }).first().click(); const downloaded = await downloadEvent; const root = await mkdtemp(path.join(os.tmpdir(), "pact-poc-browser-")); const zipPath = path.join(root, "checkout.zip"); await downloaded.saveAs(zipPath);
    const bytes = await readFile(zipPath), contents = await unpack(bytes); expect(contents.checkout).toBeUndefined();
    const original = await unpack(zip); expect(contents.files.map(file => [file.path, file.sha256])).toEqual(original.files.map(file => [file.path, file.sha256]));
    await checkIn("checked-out.zip", bytes, "Check-in of the downloaded version"); await expect(page.getByRole("heading", { name: "Version 2", exact: true })).toBeVisible();
    await checkIn("stale.zip", bytes, "Stale edit must stay local", "1"); await expect(page.getByText(/A newer version was checked in/)).toBeVisible();
    const key = await page.evaluate(async () => { const boards = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "boards.list", input: {} }) }).then(r => r.json()); const board = boards.data.find((item: { key: string }) => item.key === "DEMO"); return (await fetch("/api/v1/api-keys", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Synthetic POC local client", scopes: ["pocs:read", "pocs:write"], boardIds: [board.id], expiresAt: new Date(Date.now() + 3600000).toISOString() }) }).then(r => r.json())).data; });
    try {
        const directory = path.join(root, "local-edit"), env = { ...process.env, PACT_URL: "http://localhost:4322", PACT_API_KEY: key.token };
        const run = promisify(execFile); const cli = [path.resolve("node_modules/tsx/dist/cli.mjs"), path.resolve("scripts/poc.ts")];
        await run(process.execPath, [...cli, "checkout", "--id", pocId, "--directory", directory], { env });
        await writeFile(path.join(directory, "index.html"), "<h1>Edited locally without a PACT development server</h1>");
        const checkedIn = await run(process.execPath, [...cli, "checkin", "--directory", directory, "--summary", "Local CLI edit"], { env }); expect(checkedIn.stdout).toContain("Checked in revision 3");
        expect(JSON.parse(await readFile(path.join(directory, ".pact-checkout.json"), "utf8")).baseRevision).toBe(3);
    } finally { await page.evaluate(async keyId => { await fetch(`/api/v1/api-keys/${keyId}`, { method: "DELETE" }); }, key.key.id); }
});
test("activity page audits task conversations and isolates agent actors",async({page})=>{
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("editor@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
    const body=`Synthetic activity fixture ${Date.now()}`;
    const fixture=await page.evaluate(async body=>{
        const call=async(operation:string,input:unknown)=>{const response=await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})});const json=await response.json();if(!response.ok)throw new Error(json.error?.message);return json.data;};
        const boards=await call("boards.list",{}),board=boards.find((b:{key:string})=>b.key==="DEMO");
        const task=(await call("tasks.list",{boardId:board.id,query:{limit:1}})).data[0];
        const comment=await call("tasks.comment",{boardId:board.id,taskId:task.id,body,idempotencyKey:crypto.randomUUID()});
        const feed=await call("tasks.events",{boardId:board.id,after:0,taskId:task.id,operations:["tasks.comment"]});
        const stream=await fetch(`/api/pact/events?boardId=${board.id}&after=${feed.cursor}`,{headers:{Accept:"text/event-stream"}});const reader=stream.body!.getReader();const first=new TextDecoder().decode((await reader.read()).value);await reader.cancel();
        return {boardId:board.id,taskKey:task.task_key,unresolved:comment.unresolvedMentions,found:feed.data.some((e:{data:{after:{body:string}}})=>e.data.after.body===body),streamStatus:stream.status,streamType:stream.headers.get("content-type"),first};
    },body);
    expect(fixture.found).toBe(true);expect(fixture.unresolved).toEqual([]);expect(fixture.streamStatus).toBe(200);expect(fixture.streamType).toContain("text/event-stream");expect(fixture.first).toContain("event: ready");
    await page.goto(`/activity?boardId=${fixture.boardId}`);await expect(page.getByRole("heading",{name:"Activity",exact:true})).toBeVisible();
    await page.getByRole("searchbox",{name:"Filter by task key or title"}).fill(fixture.taskKey);
    const row=page.getByRole("listitem").filter({hasText:body});await expect(row).toBeVisible();
    const entry=row.locator(".activity-entry").filter({hasText:body});
    await expect(entry.getByRole("link",{name:new RegExp(fixture.taskKey)})).toBeVisible();
    // A run of entries by one actor is one block: one avatar for the run, a timestamp on every entry.
    await expect(row.locator(".avatar")).toHaveCount(1);await expect(entry.locator(".activity-stamp")).toBeVisible();
    await expect(page.getByRole("heading",{name:"Today",exact:true})).toBeVisible();
    const show=page.getByRole("combobox",{name:"Show"});await show.click();await page.getByRole("option",{name:"Agents only",exact:true}).click();await expect(show).toHaveText("Agents only");await expect(page.getByRole("listitem").filter({hasText:body})).toHaveCount(0);
    await show.click();await page.getByRole("option",{name:"Comments only",exact:true}).click();await expect(page.getByRole("listitem").filter({hasText:body})).toBeVisible();
    // Filtering by a person who did not write it empties the feed; clearing the chip brings it back.
    await page.getByRole("button",{name:/^People/}).click();await page.getByRole("menuitemcheckbox",{name:/admin@synthetic\.invalid/}).click();await page.keyboard.press("Escape");
    await expect(page.getByRole("listitem").filter({hasText:body})).toHaveCount(0);
    await page.getByRole("button",{name:/^Clear @admin[\w-]*$/}).click();await expect(page.getByRole("listitem").filter({hasText:body})).toBeVisible();
    const accessibility=await new AxeBuilder({page}).include(".pact-page").withTags(["wcag2a","wcag2aa"]).analyze();expect(accessibility.violations).toEqual([]);
});
test("a POC's title and description are edited in place without a new version", async ({ page }) => {
    await page.goto("/login"); await page.getByLabel("Email", { exact: true }).fill("editor@synthetic.invalid"); await page.getByLabel("Password", { exact: true }).fill(password!); await page.getByRole("button", { name: "Sign in", exact: true }).click(); await expect(page).toHaveURL("/", { timeout: 20000 });
    await page.goto("/pocs"); await page.getByRole("button", { name: "New POC", exact: true }).click(); await page.getByRole("combobox", { name: "Board", exact: true }).selectOption({ label: "Synthetic demonstration" });
    const title = `Synthetic editable POC ${Date.now()}`; await page.getByRole("textbox", { name: "POC title", exact: true }).fill(title); await page.getByRole("textbox", { name: "Description", exact: true }).fill("First wording"); await page.getByRole("button", { name: "Create POC", exact: true }).click();
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible(); const pocId = new URL(page.url()).searchParams.get("poc")!;
    await page.getByRole("button", { name: "Edit details", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Description", exact: true })).toHaveValue("First wording");
    await page.getByRole("textbox", { name: "POC title", exact: true }).fill(`${title} renamed`); await page.getByRole("textbox", { name: "Description", exact: true }).fill("Corrected wording");
    await page.getByRole("button", { name: "Save details", exact: true }).click();
    await expect(page.getByRole("heading", { name: `${title} renamed`, exact: true })).toBeVisible(); await expect(page.getByText("Corrected wording", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save details", exact: true })).toHaveCount(0);
    const detail = await page.evaluate(async id => (await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "pocs.get", input: { pocId: id } }) }).then(r => r.json())).data, pocId);
    expect(detail).toMatchObject({ id: pocId, description: "Corrected wording", metadata_version: 2, current_revision: 0 });
    const stale = await page.evaluate(async id => (await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "pocs.update", input: { pocId: id, expectedMetadataVersion: 1, description: "Stale", idempotencyKey: crypto.randomUUID() } }) })).status, pocId);
    expect(stale).toBe(409);
});
test("a wiki document embeds one page of a pinned POC version", async ({ page }) => {
    await page.goto("/login"); await page.getByLabel("Email", { exact: true }).fill("admin@synthetic.invalid"); await page.getByLabel("Password", { exact: true }).fill(password!); await page.getByRole("button", { name: "Sign in", exact: true }).click(); await expect(page).toHaveURL("/");
    const zip = await pack([{ path: "index.html", bytes: Buffer.from("<!doctype html><h1>Entry page</h1>") }, { path: "pages/second.html", bytes: Buffer.from("<!doctype html><h1>Second page</h1>") }]);
    const fixture = await page.evaluate(async bytes => {
        const call = async (operation: string, input: unknown) => {
            // Synthetic first-wording fixtures explicitly compare the subjects already in this test instance.
            const content = input as Record<string, unknown>;
            if ((operation === "context.propose" && !content.recordId) || (operation === "context.capture" && content.createDocument === true)) {
                const newDocumentReason = "This is an independent synthetic browser test subject, separate from the other fixtures.";
                const checked = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "context.preflight", input: { documentMode: "new", baseRevision: 0, title: content.title, body: content.body, newDocumentReason } }) }).then(response => response.json());
                if (checked.error) throw new Error(checked.error.message);
                input = { ...content, ...(operation === "context.propose" ? { documentMode: "new" } : {}), newDocumentReason, comparedRecords: checked.data.relatedMasters.map((master: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: master.recordId, revision: master.revision, ...(master.pending ? { proposalId: master.pending.id, proposalRevision: master.pending.revision } : {}) })) };
            }
 const r = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation, input }) }).then(r => r.json()); if (r.error) throw new Error(r.error.message); return r.data; };
        const board = (await call("boards.list", {})).find((item: { key: string }) => item.key === "DEMO");
        const poc = await call("pocs.create", { boardId: board.id, title: `Synthetic embedded POC ${Date.now()}`, idempotencyKey: crypto.randomUUID() });
        const checkin = await fetch(`${poc.checkin.path}?base=0&summary=Two%20pages`, { method: poc.checkin.method, headers: { "Content-Type": "application/zip", "Idempotency-Key": crypto.randomUUID() }, body: new Uint8Array(bytes) });
        if (!checkin.ok) throw new Error(await checkin.text());
        const body = ["Synthetic document with an embedded prototype.", "", `[Second page prototype](/pocs?poc=${poc.id}&version=1&page=pages/second.html)`, "", `Inline [link](/pocs?poc=${poc.id}&version=1) stays a link.`].join("\n");
        const source = await call("context.capture", { title: `Synthetic embed document ${Date.now()}`, body, provenance: { originPath: "synthetic/browser", type: "test", conversionMethod: "Synthetic fixture" }, duplicate: "new-source", createDocument: true, idempotencyKey: crypto.randomUUID() });
        return { pocId: poc.id, recordId: source.document.id ?? source.document.recordId };
    }, [...zip]);
    await page.goto(`/knowledge?id=${fixture.recordId}`);
    const embed = page.getByRole("region", { name: "Second page prototype, POC version 1" }); await expect(embed).toBeVisible(); await expect(page.locator("iframe")).toHaveCount(0);
    await expect(page.getByRole("link", { name: "link", exact: true })).toHaveAttribute("href", `/pocs?poc=${fixture.pocId}&version=1`);
    await embed.getByRole("button", { name: "Show preview", exact: true }).click();
    await expect(embed.frameLocator("iframe").getByRole("heading", { name: "Second page", exact: true })).toBeVisible();
    await embed.getByRole("link", { name: "Open in POCs", exact: true }).click(); await expect(page.getByRole("heading", { name: "Version 1", exact: true })).toBeVisible();
});
