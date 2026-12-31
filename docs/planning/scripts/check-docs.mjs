import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const root=new URL('../',import.meta.url);
const read=f=>fs.readFile(new URL(f,root),'utf8');
const [plan,blue,fsd,md]=await Promise.all(['PACT-Plan.html','PACT-Blueprint.html','PACT-Tasks-FSD.html','PACT-Tasks-FSD.md'].map(read));
const main=plan.match(/<main id="document-content">([\s\S]*?)<\/main>/)?.[1];
const embedded=blue.match(/<!-- BEGIN SYNCHRONIZED PLAN -->([\s\S]*?)<!-- END SYNCHRONIZED PLAN -->/)?.[1];
assert.ok(main,'Standalone plan body missing');assert.equal(main,embedded,'Blueprint current plan must exactly match standalone body');
assert.ok(plan.includes('Plan v0.5'));assert.ok(!main.includes('Jira owns execution status'));
for(let i=1;i<=25;i++)assert.ok(md.includes('AT-'+String(i).padStart(2,'0')),`Acceptance scenario ${i} missing`);
let links=0;for(const file of ['PACT-Plan.html','PACT-Technical-Breakdown.html','PACT-Tasks-FSD.html','PACT-Blueprint.html']){
 const html=await read(file),ids=[...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]);
 assert.equal(ids.length,new Set(ids).size,'Duplicate IDs in '+file);
 for(const [,href] of html.matchAll(/href="([^"]+)"/g)){
  if(href.startsWith('#')){assert.ok(ids.includes(href.slice(1)),`Missing anchor ${href} in ${file}`);continue;}
  if(/^[a-z]+:/i.test(href))continue;
  const target=new URL(href,new URL(file,root));target.hash='';
  await fs.access(target).catch(()=>{throw Error(`Missing local link ${href} in ${file}`)});links++;
 }
}
// The planning archive stays in the private repository; check it only where it exists.
const archived=await fs.access(new URL('archive/PACT-Plan-v0.4.html',root)).then(()=>true,()=>false);
if(archived){const oldPlan=await read('archive/PACT-Plan-v0.4.html'),oldBlue=await read('archive/PACT-Blueprint-before-v0.5.html');
assert.ok(oldPlan.includes('Plan v0.4'));assert.ok(oldPlan.includes('Jira owns execution status'));
assert.equal(oldPlan.match(/<main id="document-content">([\s\S]*?)<\/main>/)?.[1].trim(),oldBlue.match(/<!-- BEGIN SYNCHRONIZED PLAN -->([\s\S]*?)<!-- END SYNCHRONIZED PLAN -->/)?.[1].trim(),'Archived v0.4 content changed');}
assert.equal((fsd.match(/<section id=/g)||[]).length,15);
console.log(`Documentation checks passed: synchronized v0.5, ${archived?'preserved v0.4, ':''}15 FSD sections, 25 acceptance scenarios, ${links} local links, unique IDs and section anchors.`);
