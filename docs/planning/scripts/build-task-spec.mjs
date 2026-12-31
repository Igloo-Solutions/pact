import fs from 'node:fs/promises';
const root=new URL('../',import.meta.url);
const md=await fs.readFile(new URL('PACT-Tasks-FSD.md',root),'utf8');
const plan=await fs.readFile(new URL('PACT-Plan.html',root),'utf8');
let css=plan.match(/<style>([\s\S]*?)<\/style>/)?.[1];
if(!css)throw Error('Plan stylesheet missing');
css+='\n.sidebar{max-height:calc(100vh - 40px);overflow:auto}@media(max-width:980px){.sidebar{max-height:none;overflow:visible}}';
const esc=s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const inline=s=>esc(s).replace(/\[([^\]]+)\]\(([^)]+)\)/g,(_,label,url)=>{
 if(!/^(?:https?:\/\/|(?:\.\.\/)?[\w./-])/.test(url))throw Error('Unexpected link '+url);
 return `<a href="${url}">${label}</a>`;
}).replace(/`([^`]+)`/g,'<code>$1</code>').replace(/\*\*([^*]+)\*\*/g,'<strong>$1</strong>');
const slug=s=>s.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
const lines=md.split(/\r?\n/),toc=[];let html='',section=false;
for(let i=0;i<lines.length;){const line=lines[i];if(!line.trim()||line.startsWith('# ')){i++;continue;}
 if(line.startsWith('```')){const block=[];i++;while(i<lines.length&&!lines[i].startsWith('```'))block.push(lines[i++]);i++;html+=`<pre><code>${esc(block.join('\n'))}</code></pre>`;continue;}
 const head=line.match(/^(#{2,3}) (.+)$/);if(head){const level=head[1].length,id=slug(head[2]);if(level===2){if(section)html+='</section>';html+=`<section id="${id}">`;section=true;toc.push([id,head[2]]);}html+=`<h${level}${level===3?` id="${id}"`:''}>${inline(head[2])}</h${level}>`;i++;continue;}
 if(line.startsWith('|')){const table=[];while(i<lines.length&&lines[i].startsWith('|'))table.push(lines[i++]);const cells=l=>l.slice(1,-1).split('|').map(x=>x.trim());if(!table[1]?.match(/^\|[- :|]+\|$/))throw Error('Table separator missing');html+='<div class="table-wrap"><table><thead><tr>'+cells(table[0]).map(c=>`<th scope="col">${inline(c)}</th>`).join('')+'</tr></thead><tbody>';const width=cells(table[0]).length;for(const row of table.slice(2)){const c=cells(row);if(c.length!==width)throw Error('Table width mismatch: '+row);html+='<tr>'+c.map(x=>`<td>${inline(x)}</td>`).join('')+'</tr>';}html+='</tbody></table></div>';continue;}
 const paragraph=[];while(i<lines.length&&lines[i].trim()&&!/^(#{1,3} |\||```)/.test(lines[i]))paragraph.push(lines[i++]);html+=`<p>${inline(paragraph.join(' '))}</p>`;
}
if(section)html+='</section>';
const output=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="PACT task module functional specification: editable boards, scoped MCP, custom fields, cadence and GitHub."><title>PACT tasks | Functional specification v0.1</title><style>${css}\npre{overflow:auto;background:#14212b;color:#eef6f3;padding:20px;border-radius:10px}pre code{background:transparent;border:0;padding:0;color:inherit}td{overflow-wrap:anywhere}.sidebar a{font-size:12px}.table-wrap{max-width:100%;overflow:auto}.table-wrap table{min-width:620px}p{overflow-wrap:anywhere}@media print{.sidebar,.mast-links{display:none}.layout{display:block}.table-wrap{overflow:visible}.table-wrap table{min-width:0}section{break-inside:auto}tr{break-inside:avoid}}@media(max-width:760px){.layout{display:block}.sidebar{position:static;max-height:none}.wrap{width:calc(100% - 24px)}h1{overflow-wrap:anywhere}}</style></head><body><div class="wrap"><header class="mast"><div class="kicker">Functional specification · v0.1 · September 9, 2026</div><h1>PACT tasks</h1><p class="lede">Approved context and execution in one application. An editable task board for people, a scoped task contract for agents.</p><nav class="mast-links" aria-label="Related documents"><a class="button" href="PACT-Plan.html">Plan v0.5</a><a class="button" href="PACT-Technical-Breakdown.html">Implementation</a><a class="button" href="PACT-Blueprint.html">Blueprint & history</a><a class="button" href="PACT-Tasks-FSD.md">Markdown source</a><button class="button" onclick="window.print()">Print specification</button></nav></header><div class="layout"><aside class="sidebar" aria-label="Specification sections"><div class="nav-label">In this specification</div>${toc.map(([id,t])=>`<a href="#${id}">${esc(t)}</a>`).join('')}</aside><main id="document-content">${html}</main></div><footer>PACT tasks · Proposed functionality · Documentation only; no implementation tests represented as complete</footer></div></body></html>`;
await fs.writeFile(new URL('PACT-Tasks-FSD.html',root),output);
console.log(`Generated FSD HTML: ${toc.length} sections, ${output.length} characters.`);
