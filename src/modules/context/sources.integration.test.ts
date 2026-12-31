import { fixtureCapture as capture, fixturePromote as promote, fixtureUpdate as update } from "@/modules/context/test-fixtures";
import { beforeAll,afterAll,describe,it,expect } from "vitest";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { database,id } from "../db";
import { type Actor } from "../identity";
import { organize,categories,readContext,vote,apply,archive,intake,distinctiveTerms } from "./service";
import { search } from "./discovery";

const enabled=!!process.env.PACT_TEST_DATABASE_URL;
describe.skipIf(!enabled)("frozen sources and documents",()=>{
    let admin:Actor,editor:Actor;
    const provenance=(originPath:string)=>({originPath,type:"document",conversionMethod:"Synthetic fixture"});
    beforeAll(async()=>{
        const uri=new URL(process.env.PACT_TEST_DATABASE_URL!);
        if(!["localhost","127.0.0.1"].includes(uri.hostname)||!uri.pathname.endsWith("_test"))throw new Error("Tests require an isolated local *_test database");
        process.env.DATABASE_URL=uri.toString();process.env.PACT_SESSION_SECRET=id()+id();
        const actors=[];
        for(const role of ["admin","editor"]){const row=(await database().query("INSERT INTO users(email,role,disabled) VALUES($1,$2,false) RETURNING id",[`${role}-${id()}@synthetic.invalid`,role])).rows[0];actors.push({userId:String(row.id),role,scopes:[],sectionScopes:[]} as Actor);}
        [admin,editor]=actors;
    },30000);
    afterAll(async()=>{await database().end();delete (globalThis as typeof globalThis&{pactPool?:unknown}).pactPool;});
    const unique=()=>id().slice(0,8);
    const organizeTitle=(recordId:string,title:string)=>database().query("UPDATE pact.records SET title=$1 WHERE id=$2",[title,recordId]);

    it("captures a source once and refuses source revisions",async()=>{
        const tag=unique();
        const source=await capture(editor,{title:`Fixture ${tag}`,body:"Original text",provenance:provenance(`fixtures/${tag}.md`),idempotencyKey:id()});
        expect(source.revision).toBe(1);
        await expect(capture(editor,{sourceId:source.id,expectedRevision:1,title:`Fixture ${tag}`,body:"Changed",provenance:provenance(`fixtures/${tag}.md`),idempotencyKey:id()})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        const listed=await readContext(editor,{area:"sources",search:`Fixture ${tag}`}) as {id:string;revision:number;documents:unknown[]}[];
        expect(listed.map(s=>s.revision)).toEqual([1]);
        expect(listed[0].documents).toEqual([]);
    });

    it("reports a re-upload as a duplicate with its documents, unless a separate source is chosen",async()=>{
        const tag=unique();
        const long=`Version one ${tag}. `.repeat(20);
        const source=await capture(editor,{title:`Terms ${tag}`,body:long,provenance:provenance(`drive/terms-${tag}.pdf`),createDocument:true,category:"Legal",idempotencyKey:id()}) as {id:string;document:{id:string;revision:number;category:string}};
        expect(source.document.revision).toBe(1);
        expect(source.document.category).toBe("Legal");
        let error:unknown;
        await capture(editor,{title:`terms ${tag}`,body:"Version two",provenance:provenance("somewhere/else"),idempotencyKey:id()}).catch(e=>{error=e;});
        expect(error).toMatchObject({code:"DUPLICATE_SOURCE",details:{choices:["update-document","new-source"]}});
        const details=(error as {details:{matches:{sourceId:string;identical:boolean;documents:{recordId:string}[]}[]}}).details;
        expect(details.matches[0].sourceId).toBe(source.id);
        expect(details.matches[0].identical).toBe(false);
        expect(details.matches[0].documents[0].recordId).toBe(source.document.id);
        // The document may be renamed by a later version; a match on the document title still finds the original.
        await organizeTitle(source.document.id,`Terms ${tag} renamed`);
        await expect(capture(editor,{title:`Terms ${tag} renamed`,body:"Version three",provenance:provenance("elsewhere/again"),idempotencyKey:id()})).rejects.toMatchObject({code:"DUPLICATE_SOURCE"});
        await expect(capture(editor,{title:`Other ${tag}`,body:long,provenance:provenance("same-bytes"),idempotencyKey:id()})).rejects.toMatchObject({code:"DUPLICATE_SOURCE"});
        await capture(editor,{title:`Short ${tag}`,body:"Version one",provenance:provenance(`short-${tag}`),idempotencyKey:id()});
        const separate=await capture(editor,{title:`terms ${tag}`,body:"Version two",provenance:provenance("somewhere/else"),duplicate:"new-source",idempotencyKey:id()});
        expect(separate.id).not.toBe(source.id);
        expect(separate.revision).toBe(1);
    });

    it("promotes a source into a document exactly once; the source itself never changes",async()=>{
        const tag=unique();
        const source=await capture(editor,{title:`SOP ${tag}`,body:"Step one\nStep two",provenance:provenance(`ops/sop-${tag}.md`),idempotencyKey:id()});
        const document=await promote(editor,{sourceId:source.id,category:"Standards and process",idempotencyKey:id()});
        expect(document.revision).toBe(1);
        const [read]=await readContext(editor,{area:"records",id:document.id}) as {classification:string;body:string;originals:{sourceId:string}[];pending_review:number}[];
        expect(read.classification).toBe("promoted");
        expect(read.body).toBe("Step one\nStep two");
        expect(read.originals.map(o=>o.sourceId)).toEqual([source.id]);
        expect(read.pending_review).toBe(0);
        await expect(promote(editor,{sourceId:source.id,idempotencyKey:id()})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        const [after]=await readContext(editor,{area:"sources",id:source.id}) as {body:string;revision:number;documents:{recordId:string}[]}[];
        expect(after.body).toBe("Step one\nStep two");
        expect(after.documents.map(d=>d.recordId)).toEqual([document.id]);
    });

    it("turns an uploaded update into a reviewed document version, never a source change",async()=>{
        const tag=unique();
        const source=await capture(admin,{title:`FSD ${tag}`,body:"Line A\nLine B\nLine C",provenance:provenance(`drive/fsd-${tag}.docx`),createDocument:true,idempotencyKey:id()}) as {id:string;document:{id:string}};
        const recordId=source.document.id;
        await expect(update(admin,{recordId,body:"Line A\nLine B\nLine C",rationale:"Synthetic reason: a newer fixture arrived",provenance:provenance(`drive/fsd-${tag}-v2.docx`),idempotencyKey:id()})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        const proposal=await update(admin,{recordId,expectedRevision:1,body:"Line A\nLine B changed\nLine C\nLine D",rationale:"Synthetic reason: a newer fixture arrived",provenance:provenance(`drive/fsd-${tag}-v2.docx`),idempotencyKey:id()});
        expect(proposal.state).toBe("open");
        expect(proposal.base_revision).toBe(1);
        expect(proposal.diff).toEqual({linesAdded:2,linesRemoved:1,linesBefore:3,linesAfter:4});
        expect(proposal.provenance.originPath).toBe(`drive/fsd-${tag}-v2.docx`);
        expect(proposal.sources).toEqual([{sourceId:source.id,revision:1}]);
        await expect(update(admin,{recordId,body:"Another",rationale:"Synthetic reason: a newer fixture arrived",provenance:provenance("x"),idempotencyKey:id()})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        const [pending]=await readContext(admin,{area:"records",id:recordId}) as {pending_review:number}[];
        expect(pending.pending_review).toBe(1);
        await vote(admin,{proposalId:proposal.id,revision:proposal.revision,policyRevision:proposal.policy_revision,baseRevision:1,decision:"approve",reason:"Fixture",idempotencyKey:id()});
        const applied=await apply(admin,{proposalId:proposal.id,expectedRevision:proposal.revision,idempotencyKey:id()});
        expect(applied.revision).toBe(2);
        const [current]=await readContext(admin,{area:"records",id:recordId}) as {classification:string;body:string;revision:number;pending_review:number}[];
        expect(current.revision).toBe(2);
        expect(current.classification).toBe("approved");
        expect(current.body).toContain("Line D");
        expect(current.pending_review).toBe(0);
        const [original]=await readContext(admin,{area:"sources",id:source.id}) as {body:string}[];
        expect(original.body).toBe("Line A\nLine B\nLine C");
        const editorUpdate=await update(editor,{recordId,body:"Line A\nEditor upload\nLine C\nLine D",rationale:"Synthetic reason: a newer fixture arrived",provenance:provenance("mail"),idempotencyKey:id()});
        expect(editorUpdate.state).toBe("draft");
    });

    it("lets the sender correct an untriaged draft, and records a plain hash of the text",async()=>{
        const tag=unique();
        const body=`Quoted "text"\nwith a second line ${tag}`;
        const source=await capture(admin,{title:`Hash ${tag}`,body,provenance:provenance(`drive/hash-${tag}.md`),createDocument:true,idempotencyKey:id()}) as {id:string;content_hash:string;document:{id:string}};
        expect(source.content_hash).toBe(createHash("sha256").update(body).digest("hex"));
        const recordId=source.document.id;
        const draft=await update(editor,{recordId,body:`Quoted "text"\nDraft with a mistake`,rationale:"Synthetic reason: a newer fixture arrived",provenance:provenance("mail"),idempotencyKey:id()});
        await expect(update(editor,{recordId,body:"Second upload",rationale:"Synthetic reason: a newer fixture arrived",provenance:provenance("mail"),idempotencyKey:id()})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        const stranger=(await database().query("INSERT INTO users(email,role,disabled) VALUES($1,'editor',false) RETURNING id",[`editor-${id()}@synthetic.invalid`])).rows[0];
        await expect(update({...editor,userId:String(stranger.id)},{recordId,body:`Quoted "text"\nNot mine`,rationale:"Synthetic reason: a newer fixture arrived",provenance:provenance("mail"),replaceProposalId:draft.id,idempotencyKey:id()})).rejects.toMatchObject({code:"FORBIDDEN"});
        const correctedBody=`Quoted "text"\nDraft corrected`;
        const corrected=await update(editor,{recordId,body:correctedBody,rationale:"Synthetic reason: a newer fixture arrived",provenance:provenance("mail-2"),replaceProposalId:draft.id,idempotencyKey:id()});
        expect(corrected.id).toBe(draft.id);expect(corrected.state).toBe("draft");expect(corrected.revision).toBe(draft.revision+1);
        expect(corrected.body).toBe(correctedBody);
        expect(corrected.provenance.contentHash).toBe(createHash("sha256").update(correctedBody).digest("hex"));
        const pending=await readContext(admin,{area:"review",search:`Hash ${tag}`}) as {id:string}[];
        expect(pending.map(p=>p.id)).toEqual([draft.id]);
        // Once triaged, the draft is open and the sender goes through revise or resolve instead.
        await database().query("UPDATE pact.proposals SET state='open' WHERE id=$1",[draft.id]);
        await expect(update(editor,{recordId,body:"Too late",rationale:"Synthetic reason: a newer fixture arrived",provenance:provenance("mail"),replaceProposalId:draft.id,idempotencyKey:id()})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
    });

    it("organizes documents into reading categories",async()=>{
        const tag=unique();
        const source=await capture(editor,{title:`Brand ${tag}`,body:"Colors",provenance:provenance(`brand/${tag}.md`),createDocument:true,idempotencyKey:id()}) as {document:{id:string;category:string|null}};
        expect(source.document.category).toBeNull();
        const organized=await organize(editor,{recordId:source.document.id,category:`Brand ${tag}`,idempotencyKey:id()});
        expect(organized.category).toBe(`Brand ${tag}`);
        const listed=await categories(editor,{}) as {category:string|null;documents:number}[];
        expect(listed.find(c=>c.category===`Brand ${tag}`)?.documents).toBe(1);
        await expect(organize(editor,{recordId:id(),category:"x",idempotencyKey:id()})).rejects.toMatchObject({code:"NOT_FOUND"});
    });

    it("migration promotes previously versioned sources into documents and retires later source rows",async()=>{
        const tag=unique(),sourceId=id(),legacyId=id(),legacyRecord=id();
        for(const revision of [1,2,3])await database().query("INSERT INTO pact.sources(id,revision,title,body,provenance,content_hash,actor,created_at) VALUES($1,$2,$3,$4,$5,$6,'fixture',now()-interval '1 day'*$7)",[sourceId,revision,`Terms of Service ${tag} v${revision}`,`Body ${revision}`,JSON.stringify({originPath:`drive/tos-${tag}`,type:"legacy-wiki",conversionMethod:"fixture"}),`hash-${tag}-${revision}`,4-revision]);
        for(const revision of [1,2])await database().query("INSERT INTO pact.sources(id,revision,title,body,provenance,content_hash,actor) VALUES($1,$2,$3,$4,$5,$6,'fixture')",[legacyId,revision,`Wiki page ${tag}`,`Page ${revision}`,JSON.stringify({originPath:`pages/${tag}`,type:"legacy-wiki",conversionMethod:"fixture",legacy:{collection:"wiki_pages"}}),`hash-${tag}-page-${revision}`]);
        await database().query("INSERT INTO pact.records(id,slug,title,revision) VALUES($1,$2,$3,2)",[legacyRecord,`legacy-${tag}`,`Wiki page ${tag}`]);
        for(const revision of [1,2])await database().query("INSERT INTO pact.record_revisions(record_id,revision,body,sources,classification) VALUES($1,$2,$3,$4,'legacy')",[legacyRecord,revision,`Page ${revision}`,JSON.stringify([{sourceId:legacyId,revision}])]);
        await database().query((await readFile(new URL("../migrations/0007-frozen-sources.sql",import.meta.url),"utf8")).replace(/\r\n/g,"\n"));
        const promoted=(await database().query("SELECT r.*,(SELECT count(*)::int FROM pact.record_revisions v WHERE v.record_id=r.id AND v.classification='promoted') AS versions FROM pact.records r WHERE r.slug=$1",[`terms-of-service-${tag}-v1`])).rows[0];
        expect(promoted.revision).toBe(3);
        expect(promoted.versions).toBe(3);
        expect(promoted.title).toBe(`Terms of Service ${tag} v3`);
        expect(promoted.category).toBe("Legal and policy");
        const retired=(await database().query("SELECT revision,retired FROM pact.sources WHERE id=$1 ORDER BY revision",[sourceId])).rows;
        expect(retired).toEqual([{revision:1,retired:false},{revision:2,retired:true},{revision:3,retired:true}]);
        const legacy=(await database().query("SELECT revision,category,(SELECT count(*)::int FROM pact.record_revisions v WHERE v.record_id=r.id) AS versions FROM pact.records r WHERE id=$1",[legacyRecord])).rows[0];
        expect(legacy).toEqual({revision:2,category:"Wiki pages",versions:2});
        expect((await database().query("SELECT count(*)::int AS n FROM pact.records WHERE title=$1",[`Wiki page ${tag}`])).rows[0].n).toBe(1);
        const [visible]=await readContext(editor,{area:"sources",id:sourceId}) as {revision:number;documents:{recordId:string}[]}[];
        expect(visible.revision).toBe(1);
        expect(visible.documents.map(d=>d.recordId)).toEqual([promoted.id]);
    });
    it("intake reports overlapping documents so material updates them instead of becoming a new document",async()=>{
        const tag=unique();
        const spec=`# Geofence ${tag}

The geofence${tag} warning period is 180 seconds. A renter leaving the geofence${tag} boundary receives a warning notification before the rental${tag} is flagged.`;
        const base=await capture(editor,{title:`Geofence rules ${tag}`,body:spec,provenance:provenance(`spec/geofence-${tag}.md`),createDocument:true,idempotencyKey:id()}) as {document:{id:string}};
        expect(distinctiveTerms("Geofence rules",spec)).toContain(`geofence${tag}`.toLowerCase());
        const meeting=`Call notes. We agreed the geofence${tag} warning period stays at 180 seconds and the rental${tag} boundary notification wording changes. Unrelated: lunch.`;
        const checked=await intake(editor,{title:`Call ${tag}`,body:meeting}) as {duplicates:unknown[];related:{recordId:string;termsMatched:number}[];guidance:string};
        expect(checked.duplicates).toEqual([]);
        expect(checked.related.map(r=>r.recordId)).toContain(base.document.id);
        expect(checked.guidance).toContain("source only");
        const captured=await capture(editor,{title:`Call ${tag}`,body:meeting,provenance:provenance(`calls/${tag}.vtt`),idempotencyKey:id()}) as {document?:unknown;related:{recordId:string}[]};
        expect(captured.document).toBeUndefined();
        expect(captured.related.map(r=>r.recordId)).toContain(base.document.id);
        const unrelated=await intake(editor,{title:`Zebra ${tag}`,body:`Completely different zebra${tag} husbandry material about stripes${tag}.`}) as {related:{recordId:string}[]};
        expect(unrelated.related.map(r=>r.recordId)).not.toContain(base.document.id);
    });

    it("archives a document without deleting it and hides it from the wiki, search and intake",async()=>{
        const tag=unique();
        const kept=await capture(editor,{title:`Handbook ${tag}`,body:`Handbook${tag} body about onboarding${tag} steps`,provenance:provenance(`hb/${tag}`),createDocument:true,category:`Cat ${tag}`,idempotencyKey:id()}) as {document:{id:string}};
        const old=await capture(editor,{title:`Handbook notes ${tag}`,body:`Notes${tag} about onboarding${tag} steps duplicated`,provenance:provenance(`hbn/${tag}`),createDocument:true,category:`Cat ${tag}`,idempotencyKey:id()}) as {id:string;document:{id:string}};
        await expect(archive(editor,{recordId:old.document.id,reason:"Merged",mergedInto:old.document.id,idempotencyKey:id()})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        const archived=await archive(editor,{recordId:old.document.id,reason:"Merged into the handbook",mergedInto:kept.document.id,idempotencyKey:id()});
        expect(archived.archived_at).toBeTruthy();
        const listed=await readContext(editor,{area:"records",search:tag}) as {id:string}[];
        expect(listed.map(r=>r.id)).toEqual([kept.document.id]);
        const withArchived=await readContext(editor,{area:"records",search:tag,archived:true}) as {id:string}[];
        expect(withArchived.map(r=>r.id).sort()).toEqual([kept.document.id,old.document.id].sort());
        const [direct]=await readContext(editor,{area:"records",id:old.document.id}) as {archived_reason:string;merged_into_title:string;body:string}[];
        expect(direct.archived_reason).toBe("Merged into the handbook");
        expect(direct.merged_into_title).toBe(`Handbook ${tag}`);
        expect(direct.body).toContain("duplicated");
        expect((await categories(editor,{}) as {category:string;documents:number}[]).find(c=>c.category===`Cat ${tag}`)?.documents).toBe(1);
        expect((await search(editor,{query:`Notes${tag}`,filter:"knowledge"})).data.map((r:{id:string})=>r.id)).not.toContain(old.document.id);
        expect((await intake(editor,{title:"x "+tag,body:`onboarding${tag} steps Notes${tag} duplicated onboarding${tag}`}) as {related:{recordId:string}[]}).related.map(r=>r.recordId)).not.toContain(old.document.id);
        await expect(update(editor,{recordId:old.document.id,body:"New text",rationale:"Synthetic reason: a newer fixture arrived",provenance:provenance("x"),idempotencyKey:id()})).rejects.toMatchObject({code:"VALIDATION_ERROR"});
        const [source]=await readContext(editor,{area:"sources",id:old.id}) as {documents:{archived:boolean}[]}[];
        expect(source.documents[0].archived).toBe(true);
        const restored=await archive(editor,{recordId:old.document.id,archived:false,reason:"Restored",idempotencyKey:id()});
        expect(restored.archived_at).toBeNull();
    });
    it("lists the most recently updated documents first for the overview",async()=>{
        const tag=unique();
        const first=await capture(admin,{title:`Aaa recent ${tag}`,body:`first${tag}`,provenance:provenance(`r1/${tag}`),createDocument:true,idempotencyKey:id()}) as {document:{id:string}};
        const second=await capture(admin,{title:`Zzz recent ${tag}`,body:`second${tag}`,provenance:provenance(`r2/${tag}`),createDocument:true,idempotencyKey:id()}) as {document:{id:string}};
        await database().query("UPDATE pact.record_revisions SET created_at=now()+interval '1 minute' WHERE record_id=$1",[second.document.id]);
        const byTitle=await readContext(admin,{area:"records",search:`recent ${tag}`}) as {id:string}[];
        expect(byTitle.map(r=>r.id)).toEqual([first.document.id,second.document.id]);
        const recent=await readContext(admin,{area:"records",search:`recent ${tag}`,sort:"recent"}) as {id:string}[];
        expect(recent.map(r=>r.id)).toEqual([second.document.id,first.document.id]);
    });
});
