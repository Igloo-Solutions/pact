import { test,expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
const password=process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password,"Set the isolated synthetic fixture password");
test("context discovery, walkthrough, code evidence and MCP share revisions",async({page,request})=>{
    for(const route of ["/search","/explore","/learn","/code","/context-guide"]){const r=await request.get(route);expect(new URL(r.url()).pathname).toBe("/login");}
    await page.goto("/login");await page.getByLabel("Email",{exact:true}).fill("admin@synthetic.invalid");await page.getByLabel("Password",{exact:true}).fill(password!);await page.getByRole("button",{name:"Sign in",exact:true}).click();await expect(page).toHaveURL("/");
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
const r=await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})}).then(r=>r.json());if(r.error)throw new Error(r.error.message);return r.data;};
        const me=await fetch("/api/users/me").then(r=>r.json());const board=(await call("boards.list",{})).find((b:{key:string})=>b.key==="DEMO");const title=`Discovery browser ${Date.now()}`;
        const source=await call("context.capture",{title,body:"Synthetic published requirement: retain the verified production configuration.",provenance:{originPath:"synthetic/browser",type:"test",conversionMethod:"Synthetic fixture"},duplicate:"new-source",idempotencyKey:crypto.randomUUID()});
        const proposal=await call("context.propose",{title,slug:`discovery-${Date.now()}`,body:source.body,baseRevision:0,sources:[{sourceId:source.id,revision:1}],kind:"ordinary",approvers:[String(me.user.id)],owner:String(me.user.id),rationale:"Synthetic reason: the fixture says so",nextAction:"Review",reviewOn:null,applicability:{scope:"production",components:["configuration"]},idempotencyKey:crypto.randomUUID()});
        await call("context.vote",{proposalId:proposal.id,revision:1,policyRevision:1,baseRevision:0,decision:"approve",reason:"Synthetic browser acceptance",idempotencyKey:crypto.randomUUID()});
        const decision=await call("context.apply",{proposalId:proposal.id,expectedRevision:1,idempotencyKey:crypto.randomUUID()});
        const task=await call("tasks.create",{boardId:board.id,schemaVersion:board.schema_version,patch:{title,contextLinks:[{recordId:decision.record_id,revision:1,kind:"approved"}]},idempotencyKey:crypto.randomUUID()});
        const input={boardId:board.id,taskId:task.id,scope:"production"};const brief=await call("context.briefing",input);
        const created=await fetch("/api/v1/api-keys",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:"Synthetic discovery MCP parity",scopes:["wiki:read","tasks:read"],sectionScopes:["documentation"],boardIds:[board.id],expiresAt:new Date(Date.now()+3600000).toISOString()})}).then(r=>r.json());
        const key=created.data;
        const mcp=await fetch("/mcp",{method:"POST",headers:{Authorization:`Bearer ${key.token}`,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"context.briefing",arguments:{input}}})}).then(r=>r.json());
        await fetch(`/api/v1/api-keys/${key.key.id}`,{method:"DELETE"});
        return {title,boardId:board.id,taskId:task.id,recordId:decision.record_id,browser:brief.manifest,mcp:JSON.parse(mcp.result.content[0].text).manifest};
    });
    expect(fixture.mcp).toEqual(fixture.browser);
    await page.goto(`/tasks?boardId=${fixture.boardId}&taskId=${fixture.taskId}`);await page.getByRole("region",{name:"Task details"}).getByRole("tab",{name:"Context",exact:true}).click();await expect(page.getByRole("heading",{name:"Context for this task"})).toBeVisible();
    await page.getByRole("combobox",{name:"Work scope",exact:true}).selectOption("production");await expect(page.getByText("Checked",{exact:false})).toBeVisible();
    await page.goto(`/search?q=${encodeURIComponent(fixture.title)}`);await page.getByRole("combobox",{name:"Include",exact:true}).click();await page.getByRole("option",{name:"Approved documents only",exact:true}).click();await expect(page.locator(".doc-row").getByRole("heading",{name:fixture.title,exact:true})).toBeVisible();
    await page.locator(`a[href="/explore?kind=record&id=${fixture.recordId}&revision=1"]`).click();await expect(page.getByText("Task pins this exact revision",{exact:true})).toBeVisible();await page.getByRole("button",{name:"Show graph",exact:true}).click();await expect(page.getByRole("img",{name:/Relationship diagram/})).toBeVisible();
    const accessibility=await new AxeBuilder({page}).include(".pact-page").withTags(["wcag2a","wcag2aa"]).analyze();expect(accessibility.violations).toEqual([]);
    await page.screenshot({path:".scratch/discovery-desktop.png",fullPage:true});
    await page.goto(`/knowledge?id=${fixture.recordId}&revision=1`);await expect(page.getByText(/Applies to: production/)).toBeVisible();
    await page.goto("/knowledge");await expect(page.locator(".doc-card").getByRole("heading",{name:fixture.title,exact:true})).toBeVisible();
    const wiki=await new AxeBuilder({page}).include(".doc-groups").withTags(["wcag2a","wcag2aa"]).analyze();expect(wiki.violations).toEqual([]);
    await page.getByRole("button",{name:"List",exact:true}).click();await expect(page).toHaveURL(/view=list/);await expect(page.locator(".doc-card")).toHaveCount(0);await expect(page.locator(".doc-row").first()).toBeVisible();
    await page.getByRole("button",{name:"Tiles",exact:true}).click();await expect(page).not.toHaveURL(/view=list/);await expect(page.locator(".doc-card").first()).toBeVisible();
    await page.goto(`/learn?kind=record&id=${fixture.recordId}&revision=1`);await expect(page.getByText("Step 1 of",{exact:false})).toBeVisible();await page.getByRole("button",{name:"Next step",exact:true}).click();await expect(page.getByText("Step 2 of",{exact:false})).toBeVisible();
    await page.goto("/code");
    const codePage=page.getByRole("main");
    await codePage.getByRole("combobox",{name:"Board",exact:true}).selectOption(fixture.boardId);
    await expect(codePage.getByRole("combobox",{name:"Board",exact:true})).toHaveValue(fixture.boardId);
    await codePage.getByText("Import a prepared analysis",{exact:true}).click();
    await codePage.getByRole("textbox",{name:"Prepared graph JSON",exact:true}).fill(JSON.stringify({repository:"https://example.invalid/discovery/synthetic",commit:"a".repeat(40),toolVersion:"synthetic-test",graph:{nodes:[{id:"file:example",type:"file",name:"Example module",summary:"Synthetic code explanation",filePath:"src/example.ts"}],edges:[]},coverage:{paths:["src"],failures:[],complete:true},recordRefs:[{recordId:fixture.recordId,revision:1}]}));
    await codePage.getByRole("button",{name:"Import snapshot",exact:true}).click();await codePage.getByRole("textbox",{name:"Compare with a verified repository commit",exact:true}).fill("b".repeat(40));await codePage.getByRole("button",{name:/example.invalid\/discovery\/synthetic/}).first().click();await expect(page.getByText(/different commit; analysis may be stale/)).toBeVisible();await expect(page.getByRole("heading",{name:"Example module",exact:true})).toBeVisible();
    await page.goto("/context-guide");await expect(page.getByRole("heading",{name:"Use the same workflow through MCP"})).toBeVisible();
    await page.setViewportSize({width:390,height:844});await page.goto(`/search?q=${encodeURIComponent(fixture.title)}`);await expect(page.locator(".doc-row").first()).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);await page.screenshot({path:".scratch/discovery-mobile.png",fullPage:true});
    await page.evaluate(async(fixture)=>{
        const call=async(operation:string,input:unknown)=>{
            // Synthetic first-wording fixtures explicitly compare the subjects already in this test instance.
            const content = input as Record<string, unknown>;
            if ((operation === "context.propose" && !content.recordId) || (operation === "context.capture" && content.createDocument === true)) {
                const newDocumentReason = "This is an independent synthetic browser test subject, separate from the other fixtures.";
                const checked = await fetch("/api/pact", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "context.preflight", input: { documentMode: "new", baseRevision: 0, title: content.title, body: content.body, newDocumentReason } }) }).then(response => response.json());
                if (checked.error) throw new Error(checked.error.message);
                input = { ...content, ...(operation === "context.propose" ? { documentMode: "new" } : {}), newDocumentReason, comparedRecords: checked.data.relatedMasters.map((master: { recordId: string; revision: number; pending?: { id: string; revision: number } }) => ({ recordId: master.recordId, revision: master.revision, ...(master.pending ? { proposalId: master.pending.id, proposalRevision: master.pending.revision } : {}) })) };
            }
const r=await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})}).then(r=>r.json());if(r.error)throw new Error(r.error.message);return r.data;};
        const me=await fetch("/api/users/me").then(r=>r.json());const record=(await call("context.read",{area:"records",id:fixture.recordId}))[0];const source=record.sources[0];
        const newer=await call("context.capture",{title:fixture.title,body:"Newer synthetic evidence",provenance:{originPath:"synthetic/history",type:"test",conversionMethod:"text"},duplicate:"new-source",idempotencyKey:crypto.randomUUID()});
        const proposal=await call("context.propose",{title:fixture.title,slug:`history-${Date.now()}`,documentMode:"amend",recordId:fixture.recordId,baseRevision:1,changes:[{startLine:1,removed:[record.body],added:["Current synthetic requirement"]}],sources:[{sourceId:source.sourceId,revision:1},{sourceId:newer.id,revision:1}],kind:"ordinary",approvers:[String(me.user.id)],owner:String(me.user.id),rationale:"Synthetic reason: the fixture says so",nextAction:"Review",reviewOn:null,idempotencyKey:crypto.randomUUID()});
        await call("context.vote",{proposalId:proposal.id,revision:1,policyRevision:1,baseRevision:1,decision:"approve",reason:"Synthetic current-view check",idempotencyKey:crypto.randomUUID()});await call("context.apply",{proposalId:proposal.id,expectedRevision:1,idempotencyKey:crypto.randomUUID()});
    },fixture);
    await page.goto(`/knowledge?id=${fixture.recordId}`);await expect(page.getByText("Current version 2",{exact:true})).toBeVisible();
    await expect(page.getByRole("heading",{name:"Version history",exact:true}).or(page.getByText("Version history",{exact:true}))).toBeVisible();await page.getByRole("link",{name:"Version 1",exact:true}).click();await expect(page.getByRole("link",{name:"Read the current version 2",exact:true})).toBeVisible();
    await page.getByRole("link",{name:"Read the current version 2",exact:true}).click();await expect(page.locator(".context-body").getByText("Current synthetic requirement",{exact:true})).toBeVisible();

});
