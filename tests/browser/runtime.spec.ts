import { expect, test } from "@playwright/test";
const password=process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password,"An isolated synthetic instance is required");
test("application headers and preview routing reject a forged forwarded host",async({request})=>{
    const response=await request.get("/login",{headers:{"X-Forwarded-Host":"127.0.0.1:4322"}});
    expect(response.status()).toBe(200);
    expect(response.headers()["content-security-policy"]).toContain("frame-ancestors 'self'");
    expect(response.headers()["x-frame-options"]).toBe("SAMEORIGIN");
    expect(response.headers()["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(response.headers()["strict-transport-security"]).toBeUndefined();
    const denied=await request.get("/api/poc-preview/invalid/index.html",{headers:{"X-Forwarded-Host":"127.0.0.1:4322"}});
    expect(denied.status()).toBe(404);
});
test.beforeEach(async({page})=>{
    await page.goto("/login");
    await page.getByLabel("Email",{exact:true}).fill("editor@synthetic.invalid");
    await page.getByLabel("Password",{exact:true}).fill(password!);
    await page.getByRole("button",{name:"Sign in",exact:true}).click();
    await expect(page).toHaveURL("/");
});
test("a live feed ends after logout and readiness exposes no project data",async({page})=>{
    const result=await page.evaluate(async()=>{
        const call=async(operation:string,input:unknown={})=>(await(await fetch("/api/pact",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,input})})).json()).data;
        const board=(await call("boards.list"))[0];
        const events=await call("tasks.events",{boardId:board.id,latest:true,limit:1});
        const abort=new AbortController();
        const response=await fetch(`/api/pact/events?boardId=${board.id}&after=${events.cursor}`,{signal:abort.signal});
        const reader=response.body!.getReader();await reader.read();
        await fetch("/api/users/logout",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
        let text="";const timer=setTimeout(()=>abort.abort(),10000);
        try{for(;;){const item=await reader.read();if(item.done)break;text+=new TextDecoder().decode(item.value);}}finally{clearTimeout(timer);await reader.cancel().catch(()=>{});}
        return {text,readiness:await(await fetch("/ready")).json()};
    });
    expect(result.text).toContain("UNAUTHENTICATED");
    expect(result.readiness).toEqual({status:"ready"});
});
test("Activity reconnects after normal stream expiry and preserves its Live setting",async({page})=>{
    let connections=0;
    await page.route("**/api/pact/events?**",async route=>{
        connections++;
        await route.fulfill({status:200,contentType:"text/event-stream",body:'retry: 100\n\nevent: ready\nid: 10\ndata: {"cursor":10}\n\nevent: end\nid: 10\ndata: {"cursor":10}\n\n'});
    });
    await page.goto("/activity");
    await page.getByRole("button",{name:"Live off",exact:true}).click();
    await expect.poll(()=>connections).toBeGreaterThanOrEqual(2);
    await expect(page.getByRole("button",{name:"Live",exact:true})).toHaveAttribute("aria-pressed","true");
    await page.getByRole("button",{name:"Live",exact:true}).click();
});
