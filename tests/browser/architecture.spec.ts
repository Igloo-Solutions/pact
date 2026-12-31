import { test,expect } from '@playwright/test';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
const password=process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password,'Requires isolated synthetic fixtures');
const today=new Date().toISOString().slice(0,10);
const map={schemaVersion:1,verifiedOn:today,maintainer:'Platform team',summary:'A web app and a worker share one database. Files live in private storage.',
    environments:[{id:'production',name:'Production',purpose:'What people use every day.'},{id:'staging',name:'Staging',purpose:'Where a release is tried before it reaches people.'}],
    components:[{id:'web',name:'Web app',kind:'Next.js',purpose:'Serves the pages and the API',repositories:[{repository:'synthetic/storefront',paths:['src']}]},{id:'worker',name:'Worker',kind:'Node.js',purpose:'Sends email and runs scheduled jobs',repositories:[{repository:'synthetic/storefront',paths:['scripts/worker.ts']}]},{id:'database',name:'Database',kind:'PostgreSQL 17',purpose:'Holds accounts, orders and the audit trail',repositories:[]},{id:'files',name:'File storage',kind:'Object storage',purpose:'Keeps uploads, private to the app',repositories:[]},{id:'reports',name:'Reporting job',purpose:'Builds the monthly report',repositories:[]}],
    placements:[{component:'web',environment:'production',provider:'Railway',resource:'web service',region:'us-east',hostnames:['app.example.invalid']},{component:'worker',environment:'production',provider:'Railway',resource:'worker service',region:'us-east',hostnames:[]},{component:'database',environment:'production',provider:'Neon',resource:'main branch',region:'us-east-1',hostnames:[]},{component:'files',environment:'production',provider:'Cloudflare',resource:'R2 bucket',hostnames:[]},{component:'web',environment:'staging',provider:'Railway',resource:'web service',region:'us-east',hostnames:['staging.example.invalid']},{component:'database',environment:'staging',provider:'Neon',resource:'staging branch',region:'us-east-1',hostnames:[]}],
    connections:[{from:'web',to:'database',purpose:'Reads and writes every record'},{from:'web',to:'files',purpose:'Stores and serves uploads'},{from:'worker',to:'database',purpose:'Claims jobs and records results'}],
    documents:[],unknowns:['How long database backups are kept']};
const bodyOf=(value:unknown)=>`# How it fits together\n\nThe worker runs the same code as the web app.\n\n\`\`\`pact-architecture\n${JSON.stringify(value,null,2)}\n\`\`\`\n`;
test('an administrator chooses the map document, and everyone reads it one environment at a time',async({page})=>{
    test.setTimeout(180000);
    const uri=new URL(process.env.DATABASE_URL??'http://invalid');
    if(!['localhost','127.0.0.1'].includes(uri.hostname)||!uri.pathname.endsWith('_test'))throw new Error('Local synthetic database required');
    const db=new Pool({connectionString:uri.toString()}),recordId=randomUUID(),title=`Architecture ${recordId.slice(0,8)}`,shots=process.env.PACT_ARCH_SHOTS;
    const shoot=async(state:string)=>{if(!shots)return;for(const [label,width,height] of [['desk',1440,900],['tablet',820,1100],['phone',390,844]] as const)for(const theme of ['light','dark'] as const){await page.setViewportSize({width,height});await page.evaluate(t=>localStorage.setItem('theme',t),theme);await page.reload();await expect(page.getByRole('heading',{level:1,name:'Architecture'})).toBeVisible();await page.waitForTimeout(700);await page.screenshot({path:`${shots}/${label}-${theme}-${state}.png`,fullPage:true});}await page.setViewportSize({width:1280,height:720});};
    const write=async(revision:number,value:unknown)=>{await db.query("INSERT INTO pact.records(id,slug,title,revision) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET revision=$4",[recordId,`architecture-${recordId}`,title,revision]);await db.query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) VALUES($1,$2,$3,'[]','approved')",[recordId,revision,bodyOf(value)]);};
    try{
        await db.query('UPDATE pact.instance_settings SET architecture_record_id=NULL');await write(1,map);
        await page.goto('/login');await page.getByLabel('Email',{exact:true}).fill('admin@synthetic.invalid');await page.getByLabel('Password',{exact:true}).fill(password!);await page.getByRole('button',{name:'Sign in',exact:true}).click();await expect(page).toHaveURL('/');
        await page.goto('/');await page.getByRole('navigation',{name:'Primary'}).getByRole('link',{name:'Architecture',exact:true}).click();
        await expect(page.getByText('Nobody has written the map yet')).toBeVisible();
        await shoot('unconfigured');
        await page.getByText('Choose the document that holds the map').click();
        await page.getByLabel('Document',{exact:true}).selectOption({label:title});await page.getByRole('button',{name:'Use this document'}).click();
        const railway=page.getByRole('region',{name:'Railway'});
        await expect(railway.getByRole('heading',{name:'Web app'})).toBeVisible();await expect(railway.getByText('app.example.invalid',{exact:true})).toBeVisible();
        await expect(page.getByRole('region',{name:'Home not recorded'}).getByRole('heading',{name:'Reporting job'})).toBeVisible();
        await expect(page.getByRole('region',{name:'Check before relying on this'})).toContainText('How long database backups are kept');
        await shoot('ready');
        await page.getByRole('button',{name:'Staging',exact:true}).click();await expect(page).toHaveURL(/environment=staging/);
        await expect(railway.getByText('staging.example.invalid')).toBeVisible();await expect(page.getByText('Not in Staging: Worker, File storage.')).toBeVisible();
        // Every part named as a connection is on the page, so its link goes somewhere.
        for(const to of await page.locator('.arch-links a').evaluateAll(links=>links.map(a=>a.getAttribute('href')!)))await expect(page.locator(to)).toHaveCount(1);
        await expect(page.locator('.arch-links').getByText('File storage')).toHaveCount(0);
        await page.reload();await expect(railway.getByText('staging.example.invalid')).toBeVisible();
        // The document still reads as a document: the block shows as a pointer to this page, with the JSON folded away.
        await page.getByRole('link',{name:title}).first().click();await expect(page.locator('p',{hasText:'The worker runs the same code as the web app.'})).toBeVisible();await expect(page.locator('.arch-embed pre')).toBeHidden();await expect(page.getByRole('link',{name:'the Architecture page'})).toBeVisible();
        // One environment is still named, and two with the same name are told apart by their ids.
        await write(2,{...map,environments:[{id:'production',name:'Production'}],placements:map.placements.filter(p=>p.environment==='production')});await page.goto('/architecture');await expect(page.locator('.arch-purpose')).toHaveText('Production');
        await write(3,{...map,environments:map.environments.map(e=>({...e,name:'Live'}))});await page.reload();await page.getByRole('button',{name:'Live (staging)',exact:true}).click();await expect(page).toHaveURL(/environment=staging/);
        await write(4,{...map,placements:[{component:'ghost',environment:'production',provider:'Railway'}]});
        await page.goto('/architecture');await expect(page.getByRole('alert',{name:'The map cannot be read'})).toContainText('No component has the id ghost');
        await shoot('invalid');
        // An archived document can still be put aside from here.
        await db.query('UPDATE pact.records SET archived_at=now() WHERE id=$1',[recordId]);await page.reload();await page.getByText('Use a different document').click();
        await expect(page.getByLabel('Document',{exact:true}).locator('option:checked')).toHaveText(`${title} (in use)`);
        await page.getByLabel('Document',{exact:true}).selectOption('');await page.getByRole('button',{name:'Use no document'}).click();await expect(page.getByText('Nobody has written the map yet')).toBeVisible();
        for(const width of [1440,820,390]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(0);}
    }finally{
        await db.query('UPDATE pact.instance_settings SET architecture_record_id=NULL');await db.query('DELETE FROM pact.record_revisions WHERE record_id=$1',[recordId]).catch(()=>undefined);await db.query('DELETE FROM pact.records WHERE id=$1',[recordId]).catch(()=>undefined);await db.end();
    }
});
