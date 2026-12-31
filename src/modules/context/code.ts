import { z } from "zod";
import { auth } from "./service";
import { recordRef } from "./contracts";
import { transaction, receipt, id, hash, fail } from "../db";
import { actorId, type Actor } from "../identity";
import { getBoard } from "../tasks/service";

const relativePath=z.string().min(1).max(500).refine(p=>!p.startsWith("/")&&!p.includes("\\")&&!p.includes(":")&&!p.split("/").some(s=>s===".."||s==="."||!s),"Use a relative repository path");
const node=z.object({id:z.string().min(1).max(500),type:z.string().min(1).max(50),name:z.string().min(1).max(300),summary:z.string().max(2000).default(""),filePath:relativePath.optional(),lineRange:z.tuple([z.number().int().positive(),z.number().int().positive()]).optional()}).strict();
const edge=z.object({source:z.string().min(1).max(500),target:z.string().min(1).max(500),type:z.string().min(1).max(50),direction:z.enum(["forward","backward","bidirectional"])}).strict();
export const codeGraph=z.object({nodes:z.array(node).max(1000),edges:z.array(edge).max(3000)}).strict().superRefine((g,ctx)=>{
    const ids=new Set(g.nodes.map(n=>n.id));
    if(ids.size!==g.nodes.length)ctx.addIssue({code:"custom",message:"Node IDs must be unique"});
    if(g.edges.some(e=>!ids.has(e.source)||!ids.has(e.target)))ctx.addIssue({code:"custom",message:"Every edge must reference existing nodes"});
    if(g.nodes.some(n=>n.lineRange&&n.lineRange[1]<n.lineRange[0]))ctx.addIssue({code:"custom",message:"Invalid line range"});
    if(Buffer.byteLength(JSON.stringify(g))>750000)ctx.addIssue({code:"custom",message:"Graph exceeds 750KB; analyze a smaller area"});
});
export type CodeGraph=z.infer<typeof codeGraph>;
const repository=z.string().url().max(1000).refine(v=>{const u=new URL(v);return u.protocol==="https:"&&!u.username&&!u.password&&!u.search&&!u.hash;},"Use an HTTPS repository URL without credentials or query parameters");
export const importCodeInput=z.object({boardId:z.string().uuid(),repository,commit:z.string().regex(/^[a-f0-9]{40,64}$/),toolVersion:z.string().min(1).max(150),graph:codeGraph,
        recordRefs:z.array(recordRef).max(100).default([]),coverage:z.object({paths:z.array(relativePath).min(1).max(100),failures:z.array(z.string().max(500)).max(100).default([]),complete:z.boolean()}).strict(),idempotencyKey:z.string()}).strict();
export async function importCode(actor:Actor,input:unknown){
    const args=importCodeInput.parse(input);
    return transaction(async tx=>{await auth(tx,actor,true);await getBoard(tx,actor,args.boardId,true);
        for(const r of args.recordRefs)if(!(await tx.query("SELECT 1 FROM pact.record_revisions WHERE record_id=$1 AND revision=$2",[r.recordId,r.revision])).rowCount)fail("VALIDATION_ERROR","Linked record revision not found");
        return receipt(tx,actorId(actor),"code.import",args.idempotencyKey,args,async()=>{
            const digest=hash({graph:args.graph,coverage:args.coverage,refs:args.recordRefs,toolVersion:args.toolVersion});
            await tx.query(`INSERT INTO pact.code_snapshots(id,board_id,repository,commit_hash,tool_version,content_hash,graph,record_refs,coverage,actor)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(board_id,repository,commit_hash,content_hash) DO NOTHING`,[id(),args.boardId,args.repository,args.commit,args.toolVersion,digest,JSON.stringify(args.graph),JSON.stringify(args.recordRefs),JSON.stringify(args.coverage),actorId(actor)]);
            return (await tx.query("SELECT id,repository,commit_hash,content_hash,created_at FROM pact.code_snapshots WHERE board_id=$1 AND repository=$2 AND commit_hash=$3 AND content_hash=$4",[args.boardId,args.repository,args.commit,digest])).rows[0];
        });
    });
}
export const listCodeInput=z.object({boardId:z.string().uuid(),history:z.boolean().default(false),offset:z.number().int().min(0).default(0),limit:z.number().int().min(1).max(50).default(20)}).strict();
export async function listCode(actor:Actor,input:unknown){const args=listCodeInput.parse(input);
    return transaction(async tx=>{await auth(tx,actor);await getBoard(tx,actor,args.boardId);const rows=(await tx.query("SELECT c.id,c.repository,c.commit_hash,c.tool_version,c.coverage,c.created_at FROM pact.code_snapshots c WHERE board_id=$1 AND ($4 OR NOT EXISTS(SELECT 1 FROM pact.code_snapshots newer WHERE newer.board_id=c.board_id AND newer.repository=c.repository AND (newer.created_at,newer.id)>(c.created_at,c.id))) ORDER BY created_at DESC,id LIMIT $2 OFFSET $3",[args.boardId,args.limit+1,args.offset,args.history])).rows;return {data:rows.slice(0,args.limit),hasMore:rows.length>args.limit};});}
export const getCodeInput=z.object({boardId:z.string().uuid(),snapshotId:z.string().uuid(),expectedCommit:z.string().regex(/^[a-f0-9]{40,64}$/).optional(),changedPaths:z.array(relativePath).max(100).default([])}).strict();
export async function getCode(actor:Actor,input:unknown){const args=getCodeInput.parse(input);
    return transaction(async tx=>{await auth(tx,actor);await getBoard(tx,actor,args.boardId);const row=(await tx.query("SELECT * FROM pact.code_snapshots WHERE id=$1 AND board_id=$2",[args.snapshotId,args.boardId])).rows[0];if(!row)fail("NOT_FOUND","Code snapshot not found");
        const latest=(await tx.query("SELECT id FROM pact.code_snapshots WHERE board_id=$1 AND repository=$2 ORDER BY created_at DESC,id DESC LIMIT 1",[args.boardId,row.repository])).rows[0];
        const staleRecords=[];
        for(const r of row.record_refs){const current=(await tx.query("SELECT revision FROM pact.records WHERE id=$1",[r.recordId])).rows[0];if(!current||current.revision!==r.revision)staleRecords.push(r);}
        const graph=row.graph as CodeGraph;
        const changed=graph.nodes.filter(n=>n.filePath&&args.changedPaths.includes(n.filePath)).map(n=>n.id),changedSet=new Set(changed);
        const affected=[...new Set(graph.edges.filter(e=>changedSet.has(e.source)||changedSet.has(e.target)).flatMap(e=>[e.source,e.target]))].filter(n=>!changedSet.has(n));
        return {...row,currentSnapshotId:latest.id,isLatestSnapshot:latest.id===row.id,staleRecords,impact:{changedNodeIds:changed,affectedNodeIds:affected,unmappedPaths:args.changedPaths.filter(p=>!graph.nodes.some(n=>n.filePath===p)),note:"One-hop possible impact from supplied changed paths. This does not establish complete behavioral or test coverage."},commitMatches:args.expectedCommit?row.commit_hash===args.expectedCommit:null,classification:"derived code analysis",note:"This snapshot describes one commit. Repository freshness is unknown unless compared with a verified commit. Links are evidence, not requirement approvals."};
    });}
