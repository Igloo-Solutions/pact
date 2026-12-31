import { test,expect } from '@playwright/test';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
const password=process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password,'Requires isolated synthetic fixtures');
test('repository refresh checks stop when complete and resume on activity',async({page})=>{
    await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill('admin@synthetic.invalid');await page.getByLabel('Password',{exact:true}).fill(password!);await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page).toHaveURL('/');
    let reads=0,refreshing=true;
    await page.route('**/api/pact',async route=>{
        if(route.request().postDataJSON().operation!=='repositories.list')return route.continue();
        reads++;
        await route.fulfill({contentType:'application/json',body:JSON.stringify({data:{configured:true,syncEnabled:true,refreshing,data:[]}})});
    });
    await page.clock.install();
    await page.goto('/repositories');
    await expect(page.getByRole('status').filter({hasText:'Refreshing GitHub information'})).toBeVisible();
    refreshing=false;
    await page.clock.fastForward(2100);
    await expect(page.getByRole('status').filter({hasText:'Refreshing GitHub information'})).toHaveCount(0);
    const completed=reads;
    await page.clock.fastForward(120000);
    expect(reads).toBe(completed);
    await page.getByRole('heading',{name:'Repositories',exact:true}).first().click();
    await expect.poll(()=>reads).toBeGreaterThan(completed);
});
test('project repository view, task PR cards, disconnect privacy and responsive layouts',async({page},testInfo)=>{
    const uri=new URL(process.env.DATABASE_URL??'http://invalid');
    if(!['localhost','127.0.0.1'].includes(uri.hostname)||!uri.pathname.endsWith('_test'))throw new Error('Local synthetic database required');
    await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill('admin@synthetic.invalid');await page.getByLabel('Password',{exact:true}).fill(password!);await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page).toHaveURL('/');
    const fixture=await page.evaluate(async()=>{
        const call=async(operation:string,input:unknown)=>{const r=await fetch('/api/pact',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation,input})});const j=await r.json();if(!r.ok)throw Error(JSON.stringify(j));return j.data;};
        const board=await call('boards.create',{name:'GitHub browser fixture',key:'G'+crypto.randomUUID().replaceAll('-','').slice(0,10).toUpperCase(),timezone:'UTC',idempotencyKey:crypto.randomUUID()});
        const task=await call('tasks.create',{boardId:board.id,schemaVersion:board.schema_version,patch:{title:'Verify connected delivery evidence'},idempotencyKey:crypto.randomUUID()});
        const me=await fetch('/api/users/me').then(r=>r.json());return {board,task,userId:String(me.user.id)};
    });
    const db=new Pool({connectionString:uri.toString()}),repoId=randomUUID(),name=`synthetic/browser-${repoId.slice(0,8)}`;
    try{
        await db.query("INSERT INTO pact.repositories(id,repository_id,installation_id,full_name,owner_id,synced_at,history_complete,recent_complete) VALUES($1,$2,'1',$3,$4,now(),true,true)",[repoId,String(Date.now()),name,fixture.userId]);
        // A repository belongs to the project, so connecting it is all that is needed; no board row shares it.
        await db.query("INSERT INTO pact.pull_requests(repository_id,number,data,provider_updated_at) VALUES($1,42,$2,now())",[repoId,JSON.stringify({number:42,title:'Improve project delivery visibility',repository:name,url:`https://github.com/${name}/pull/42`,state:'merged',headSha:'a'.repeat(40),mergeSha:'b'.repeat(40),evidence:{checks:{state:'passed',count:3,complete:true},reviews:{approved:1,changesRequested:0,outdated:0,complete:true},deployments:[],deploymentCoverage:'not_connected',evidenceAt:new Date().toISOString()}})]);
        await page.goto(`/tasks?boardId=${fixture.board.id}&taskId=${fixture.task.id}`);
        await page.getByRole('tab',{name:'Development',exact:true}).click();
        await page.getByLabel('Pull request URL',{exact:true}).fill(`https://github.com/${name}/pull/42`);
        await page.getByLabel('Required implementation',{exact:true}).check();await page.getByRole('button',{name:'Link pull request',exact:true}).click();
        const panel=page.getByRole('region',{name:'Development',exact:true});await expect(panel.getByRole('link',{name:'Improve project delivery visibility'})).toBeVisible();
        await expect(panel).toContainText('Recently verified');await expect(panel).toContainText('Deployment and human acceptance');
        for(const [width,theme] of [[1440,'light'],[390,'dark']] as const){
            await page.setViewportSize({width,height:1000});if(!(await page.locator('html').getAttribute('class'))?.split(' ').includes(theme))await page.getByRole('button',{name:'Toggle color theme',exact:true}).click();await expect(page.locator('html')).toHaveClass(new RegExp(theme));
            await expect(page.getByRole('region',{name:'Task details',exact:true})).toBeVisible();await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:testInfo.outputPath(`task-development-${width}-${theme}.png`),fullPage:true});
            expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
            if(width===390){const main=await page.locator('.drawer-main').boundingBox(),fields=await page.locator('.drawer-fields').boundingBox();expect(fields!.y).toBeGreaterThanOrEqual(main!.y+main!.height-1);}
        }
        await page.setViewportSize({width:1440,height:1000});await page.goto('/repositories');
        await page.getByRole('button',{name:'Browse pull requests',exact:true}).click();await expect(page.getByRole('link',{name:'#42 Improve project delivery visibility'})).toBeVisible();
        await page.getByRole('button',{name:'Browse pull requests',exact:true}).click();await expect(page.getByRole('link',{name:'#42 Improve project delivery visibility'})).toBeVisible();
        await expect(page.getByRole('link',{name:fixture.task.task_key+': Verify connected delivery evidence',exact:true})).toBeVisible();await page.screenshot({path:testInfo.outputPath('repository-history.png'),fullPage:true});
        await page.evaluate(async({boardId,repositoryId})=>{const r=await fetch('/api/pact',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation:'repositories.disconnect',input:{boardId,repositoryId,expectedVersion:1,idempotencyKey:crypto.randomUUID()}})});if(!r.ok)throw Error('Disconnect failed');},{boardId:fixture.board.id,repositoryId:repoId});
        await page.goto(`/tasks?boardId=${fixture.board.id}&taskId=${fixture.task.id}`);await page.getByRole('tab',{name:'Development',exact:true}).click();await expect(page.getByRole('region',{name:'Development',exact:true})).toContainText('Repository information is unavailable');
        await expect(page.getByRole('region',{name:'Development',exact:true})).not.toContainText('Improve project delivery visibility');
        await page.getByRole('button',{name:'Remove unavailable link',exact:true}).click();
        await expect(panel).toContainText('No connected pull requests');
        await page.goto('/admin/github');
        await expect(page.getByRole('heading',{name:'Set up a GitHub App',exact:true})).toBeVisible();
        await page.screenshot({path:testInfo.outputPath('repository-setup.png'),fullPage:true});
    }finally{await db.query('UPDATE pact.repositories SET enabled=false WHERE id=$1',[repoId]);await db.end();}
});

test('repository loading, failed-read retry and empty view remain distinct',async({page},testInfo)=>{
    await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill('admin@synthetic.invalid');await page.getByLabel('Password',{exact:true}).fill(password!);await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page).toHaveURL('/');
    let release!:()=>void,fail=true;const held=new Promise<void>(resolve=>{release=resolve;});
    await page.route('**/api/pact',async route=>{
        if(route.request().postDataJSON().operation==='repositories.list'&&fail){await held;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'DEPENDENCY_UNAVAILABLE',message:'Repository read temporarily unavailable'}})});}
        else await route.continue();
    });
    try{
        await page.goto('/repositories');await expect(page.locator('.repository-settings .skeleton').first()).toBeVisible();
        await page.screenshot({path:testInfo.outputPath('repository-loading.png'),fullPage:true});
    }finally{release();}
    await expect(page.locator('.repository-settings').getByRole('alert')).toContainText('Repository read temporarily unavailable');
    await expect(page.locator('.repository-settings')).not.toContainText('No repositories are connected');
    await page.screenshot({path:testInfo.outputPath('repository-error.png'),fullPage:true});
    fail=false;await page.getByRole('button',{name:'Retry',exact:true}).click();
    await expect(page.locator('.repository-settings')).toContainText('No repositories are connected');
    await page.screenshot({path:testInfo.outputPath('repository-empty.png'),fullPage:true});
});
