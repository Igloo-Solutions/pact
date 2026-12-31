/** Convert metadata only. Never execute or upload repository source files. */
import { readFile, writeFile, realpath } from "node:fs/promises";
import { resolve, dirname, basename } from "node:path";
import { codeGraph } from "../src/modules/context/code";

const [inputPath,outputPath,repository,toolVersion,...paths]=process.argv.slice(2);
if(!inputPath||!outputPath||!repository||!toolVersion||!paths.length)throw new Error("Usage: npx tsx scripts/code-context.ts <graph.json> <output.json> <https-repository-url> <tool-version-or-commit> <covered-path> [...paths]. Output is private; store outside this repository.");
const output=resolve(await realpath(dirname(resolve(outputPath))),basename(outputPath)),workspace=await realpath('.');
if(output.toLowerCase()===workspace.toLowerCase()||output.toLowerCase().startsWith(workspace.toLowerCase()+"\\")||output.startsWith(workspace+"/"))throw new Error("Store the private prepared graph outside the PACT repository");
const raw=await readFile(inputPath,"utf8");if(Buffer.byteLength(raw)>10000000)throw new Error("Graph exceeds 10MB; analyze a smaller area");
const graph=JSON.parse(raw);
if(!/^[a-f0-9]{40,64}$/.test(graph.project?.gitCommitHash??""))throw new Error("Analysis must identify a full commit hash");
const converted=codeGraph.parse({nodes:graph.nodes.map((n:Record<string,unknown>)=>({id:n.id,type:n.type,name:n.name,summary:n.summary??"",...(n.filePath?{filePath:String(n.filePath).replaceAll("\\","/")} :{}),...(n.lineRange?{lineRange:n.lineRange}:{})})),edges:graph.edges.map((e:Record<string,unknown>)=>({source:e.source,target:e.target,type:e.type,direction:e.direction}))});
await writeFile(output,JSON.stringify({repository,commit:graph.project.gitCommitHash,toolVersion,graph:converted,recordRefs:[],coverage:{paths,failures:["Completeness has not been independently verified"],complete:false}},null,2),{flag:"wx"});
console.log("Prepared metadata saved. Import through Code context or code.import with a board-scoped credential. Review coverage and any record links before importing.");
