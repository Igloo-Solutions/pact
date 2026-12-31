"use client";
import { Assignee, PreviewingWork, BulkAssignee } from "./Assignee";
import type { Team } from "@/modules/teams";
import { DevelopmentPanel } from "./DevelopmentPanel";
import { BriefingPanel } from "./DiscoveryPanels";
import { Button } from "@/components/ui/button";
import { ListSkeleton, LoadingStatus, TableSkeleton, TableSkeletonRows } from "./Loading";
import { useKeyWidth } from "@/lib/key-width";
import { createPortal } from "react-dom";
import { Fragment, startTransition, useEffect, useMemo, useState, useCallback, useRef } from "react";
import { ChevronDown, ChevronRight, CornerDownRight, CornerLeftUp, MoreHorizontal, Pencil, Plus, Paperclip, Settings2, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DatePicker } from "./DatePicker";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { MarkdownDoc } from "@/components/MarkdownDoc";
import type { Board, Task } from "@/modules/tasks/service";
import type { TaskDecision } from "@/modules/tasks/decisions";
import type { LinkedTask } from "@/modules/tasks/blockers";
import type { TaskData, TaskQuery } from "@/modules/tasks/contracts";
import { api, operationKey } from "./api";
import { DuplicatePrompt, duplicateMatches, notDuplicate, type DuplicateMatch } from "./DuplicatePrompt";
import { Avatar, personName } from "./Avatar";
import { BoardFilters } from "./BoardFilters";
import { optionSwatches, paletteSwatch, type Swatch } from "@/lib/board-colors";
import { useViewParams } from "@/lib/view-params";
import { personalView, queryFromParams, queryToParams, mergeTaskPages, refreshTaskPages, TASK_PAGE, type TaskPage } from "@/lib/task-query";
import type { MilestoneList, MilestoneRow } from "./milestone-parts";
import { MilestoneField } from "./MilestoneField";
import { useWorkspace } from "./workspace-data";
import { ReviewPanel, ReviewQueue, useReviewQueue } from "./ReviewActions";
import type { ReviewState } from "@/modules/tasks/review";
import { reviewStatement, type ReviewRecord } from "@/lib/review-statement";
import { ATTACHMENT_ACCEPT, attachmentType, attachmentLimit, attachmentLimitMessage } from "@/modules/tasks/attachment-policy";
type Member={id:string;email:string;handle?:string|null;displayName?:string|null;avatar?:string|null;disabled:boolean;kind?:"person"|"agent"};
/** Assignee choices combine members and agent identities; agents show as @handle. */
const memberLabel=(m:Member)=>m.kind==="agent"?`@${m.handle} (agent${m.disabled?", inactive":""})`:`${personName(m)}${m.displayName?` · ${m.email}`:""}${m.disabled?" (inactive)":""}`;
type Column={id:string;label:string;width:number;hidden:boolean;type:string;options?:{id:string;label:string}[];colors?:Record<string,Swatch>;render?:(value:unknown)=>React.ReactNode};
function columnsFor(board:Board,members:Member[],milestones:MilestoneRow[]=[]):Column[] {
    const column=(id:string,label:string,type="text",options?:Column['options'],render?:Column["render"],colors?:Column["colors"]):Column=>({id,label,type,options,render,colors,width:id==="key"?96:id==="title"?320:type==="date"?110:id==="assigneeId"?248:id==="type"?110:130,hidden:id==="development"||id==="startDate"||id==="reviewOn"||id==="createdAt"});
    const person=(value:unknown)=>{const m=members.find(x=>x.id===value);return m?<Avatar person={m} size={22} withName/>:null;};
    // Who or what made the task. The value is the audit actor, so an agent shows as itself and not as its sponsor.
    const creator=(value:unknown)=>{if(typeof value!=="string"||!value)return null;const who=actorName(value,members);return <span className="creator-cell"><Avatar person={who.person} size={22}/><span>{who.label}</span></span>;};
    const creators=members.map(m=>({id:`${m.kind==="agent"?"agent":"user"}:${m.id}`,label:memberLabel(m)}));
    const created=(value:unknown)=>typeof value==="string"?<time dateTime={value} title={new Date(value).toLocaleString()}>{new Date(value).toLocaleDateString(undefined,{year:"numeric",month:"short",day:"numeric"})}</time>:null;
    // What a task waits on, as the keys people say out loud. Unresolved blocking links read as blocked; a link
    // kept for reading, or one whose decision is settled, is shown quietly so the column never overstates.
    const decisions=(value:unknown)=>{const links=(value??[]) as TaskDecision[];if(!links.length)return null;
        return <>{links.map(d=><a key={d.proposalId} href={`/decisions?id=${d.proposalId}`} title={`${d.title} · ${d.objections?.length?"objection standing, waiting on a revision":d.open?"waiting":"settled"}`} className={`decision-chip${d.blocking&&d.open?" is-blocking":""}${d.objections?.length?" has-objection":""}`}>{d.decisionKey}{d.objections?.length?<span className="decision-objection"> · objection</span>:null}</a>)}</>;};
    // What a task holds up: how many open tasks wait on it and the most urgent of them. Nothing is shown when it
    // blocks nothing. The priority is reported, never applied: the task keeps the priority a person gave it.
    const priorities=board.definition.priorities,prioritySwatch=optionSwatches("priority",priorities);
    const blocks=(value:unknown)=>{const b=value as Task["blocking"];if(!b?.open)return null;const top=priorities.find(p=>p.id===b.highestPriorityId),swatch=top&&prioritySwatch[top.id];
        return <span className="blocks-cell" title={`Blocks ${b.open} open task${b.open===1?"":"s"}${top?`; the most urgent is ${top.label}`:""}`}>Blocks {b.open}{top&&<> · <span className="blocks-priority" style={swatch?{["--pill-bg" as string]:swatch.bg,["--pill-fg" as string]:swatch.fg}:undefined}>{top.label}</span></>}</span>;};
    // The milestone a task is in, its own or, for a subtask, its parent's. Filter values are milestone keys.
    const milestone=(value:unknown)=>{const m=value as Task["milestone"];if(!m)return null;return <a href={`/milestones?id=${m.id}`} className={`milestone-chip is-${m.status}${m.inherited?" is-inherited":""}`} title={`${m.key} · ${m.title}${m.inherited?" · from its parent task":""}`}><strong>{m.key}</strong> {m.title}{m.inherited&&<small className="muted"> · via parent</small>}</a>;};
    return [column("key","ID"),column("title","Task"),column("milestone","Milestone","relation",milestones.map(m=>({id:m.key,label:`${m.key} · ${m.title}`})),milestone),column("decisions","Blocked by","relation",undefined,decisions),column("blocks","Blocks","readonly",undefined,blocks),column("type","Type","select",board.definition.types),column("statusId","Status","select",board.definition.statuses,undefined,optionSwatches("status",board.definition.statuses)),column("assigneeId","Assignee","select",members.map(m=>({id:m.id,label:memberLabel(m)})),person),column("priorityId","Priority","select",board.definition.priorities,undefined,optionSwatches("priority",board.definition.priorities)),column("createdBy","Created by","creator",creators,creator),column("createdAt","Created","readonly",undefined,created),column("development","Development","relation",undefined,value=>{const d=value as Task["development"];return d?<span>{d.total} PR{d.total===1?"":"s"}, {d.unverified?"update needed":`${d.merged} merged`}</span>:null;}),column("startDate","Start","date"),column("dueDate","Due","date"),column("reviewOn","Review","date"),...board.definition.fields.filter(f=>!f.retired).map(f=>column(`custom:${f.id}`,f.label,f.type==="person"?"select":f.type,f.type==="person"?members.filter(m=>!m.disabled&&m.kind!=="agent").map(m=>({id:m.id,label:memberLabel(m)})):f.options,f.type==="person"?person:undefined,f.type==="single-select"?optionSwatches("other",f.options):undefined))];
}
function display(value:unknown):string {return value==null?"":Array.isArray(value)?value.join(", "):String(value);}
/** A whole-cell choice: the cell shows the current option in its color and opens a colored menu to pick another. */
function ChoiceCell({value,column,disabled,onSave}:{value:unknown;column:Column;disabled:boolean;onSave:(value:unknown)=>Promise<void>}) {
    const [open,setOpen]=useState(false),[status,setStatus]=useState(""),[anchor,setAnchor]=useState<{top?:number;bottom?:number;left:number;width:number}|null>(null);
    const cell=useRef<HTMLDivElement>(null);
    // The table scrolls in a clipped box, so the menu is positioned against the viewport rather than the cell.
    // Opens downward when there is room, otherwise upward, since a fixed menu cannot be scrolled into view.
    const openMenu=()=>{const rect=cell.current?.getBoundingClientRect();if(rect){const below=window.innerHeight-rect.bottom-8,above=rect.top-8;setAnchor(below>=280||below>=above?{top:rect.bottom+4,left:rect.left,width:rect.width}:{bottom:window.innerHeight-rect.top+4,left:rect.left,width:rect.width});}else setAnchor(null);setOpen(true);setStatus("");};
    const current=typeof value==="string"?value:"";const swatch=column.colors?.[current];const option=column.options?.find(o=>o.id===current);
    const pick=async(next:string|null)=>{setOpen(false);if((next??"")===current)return;setStatus("Saving...");try{await onSave(next);setStatus("");}catch(error){setStatus(error instanceof Error?error.message:"Save failed");}};
    return <div ref={cell} className={`choice-cell${column.colors?" is-colored":""}${swatch?"":" is-blank"}`} style={swatch?{["--pill-bg" as string]:swatch.bg,["--pill-fg" as string]:swatch.fg}:undefined} onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();setOpen(false);}}}>
        <button type="button" className="choice-trigger" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-label={`Edit ${column.label}: ${current||"empty"}`} onClick={()=>{if(open)setOpen(false);else openMenu();}}>{column.render?.(value)??(option?.label||<span className="muted" aria-hidden="true">—</span>)}</button>
        {open&&createPortal(<><div className="choice-backdrop" onClick={()=>setOpen(false)} aria-hidden="true"/><div className="choice-menu" role="listbox" aria-label={column.label} style={anchor?{position:"fixed",top:anchor.top??"auto",bottom:anchor.bottom,left:anchor.left,minWidth:anchor.width,maxHeight:"min(60vh, 480px)",overflowY:"auto"}:undefined} onKeyDown={e=>{if(e.key==="Escape"){e.stopPropagation();setOpen(false);}}}>
            <button type="button" role="option" aria-selected={!current} className="choice-option is-clear" onClick={()=>void pick(null)}>Clear</button>
            {(column.options??[]).map(o=>{const s=column.colors?.[o.id];return <button type="button" role="option" key={o.id} aria-selected={o.id===current} className={`choice-option${s?" is-colored":""}`} style={s?{["--pill-bg" as string]:s.bg,["--pill-fg" as string]:s.fg}:undefined} onClick={()=>void pick(o.id)}>{column.render?.(o.id)??o.label}</button>;})}
        </div></>,document.body)}
        {status&&<small role="status" className="choice-status">{status}</small>}
    </div>;
}
/** idle replaces the click-to-edit button, for a cell whose click does something else; it is given the way to start editing. */
function EditableCell({value,column,disabled,onSave,idle}:{value:unknown;column:Column;disabled:boolean;onSave:(value:unknown)=>Promise<void>;idle?:(start:()=>void)=>React.ReactNode}) {
    const [editing,setEditing]=useState(false),[attempt,setAttempt]=useState(display(value)),[status,setStatus]=useState("");
    useEffect(()=>{if(!editing)setAttempt(display(value));},[value,editing]);
    const save=async()=>{
        let next:unknown=attempt;
        if(column.type==="number")next=attempt===""?null:Number(attempt);
        else if(column.type==="checkbox")next=attempt==="true";
        else if(column.type==="multi-select")next=attempt?attempt.split(",").map(v=>v.trim()).filter(Boolean):[];
        else if(attempt===""&&column.id!=="title")next=null;
        setStatus("Saving...");
        try{await onSave(next);setStatus("Saved");setEditing(false);}catch(error){setStatus(error instanceof Error?error.message:"Save failed");}
    };
    const keyboard=(event:React.KeyboardEvent)=>{if(event.key==="Escape"){setAttempt(display(value));setEditing(false);setStatus("");}if(event.key==="Enter"){event.preventDefault();void save();}};
    const swatch=column.colors&&typeof value==="string"?column.colors[value]:undefined;
    // Dates use the calendar popover: one click opens it and choosing a day saves.
    if(column.type==="date")return <><DatePicker label={column.label} value={typeof value==="string"?value:null} disabled={disabled} onChange={async next=>{setStatus("");try{await onSave(next);}catch(error){setStatus(error instanceof Error?error.message:"Save failed");}}}/>{status&&<small role="status" className="cell-status">{status}</small>}</>;
    if(!editing&&idle)return <>{idle(()=>{setEditing(true);setStatus("");})}</>;
    if(!editing)return <Button variant="outline" className={`cell-value${column.colors?" cell-pill":""}${swatch?"":" is-blank"}`} style={swatch?{["--pill-bg" as string]:swatch.bg,["--pill-fg" as string]:swatch.fg}:undefined} disabled={disabled} onClick={()=>{setEditing(true);setStatus("");}} aria-label={`Edit ${column.label}: ${display(value)||"empty"}`}>{column.render?.(value)??((column.options?.find(o=>o.id===value)?.label??display(value))||<span className="muted" aria-hidden="true">—</span>)}</Button>;
    return <div className="cell-editor" onKeyDown={keyboard}>
        {column.type==="multi-select"?<select multiple autoFocus aria-label={column.label} value={attempt.split(",").map(v=>v.trim()).filter(Boolean)} onChange={e=>setAttempt(Array.from(e.target.selectedOptions,o=>o.value).join(","))}>{column.options?.map(o=><option key={o.id} value={o.id}>{o.label}</option>)}</select>:['select','single-select','checkbox'].includes(column.type)?<select autoFocus aria-label={column.label} value={attempt} onChange={e=>setAttempt(e.target.value)}><option value="">Unassigned</option>{column.type==="checkbox"?<><option value="true">Yes</option><option value="false">No</option></>:(column.options??[]).map(o=><option key={o.id} value={o.id}>{o.label}</option>)}</select>:<input autoFocus aria-label={column.label} type={column.type==="date"?"date":column.type==="number"?"number":"text"} value={attempt} onChange={e=>setAttempt(e.target.value)} />}
        <Button variant="outline" onClick={()=>void save()} disabled={status==="Saving..."}>Save</Button><Button variant="outline" onClick={()=>{setEditing(false);setAttempt(display(value));}}>Cancel</Button><small role="status">{status}</small>
    </div>;
}
type Comment={id:string;body:string;actor:string;version:number;deleted:boolean;created_at:string;mentions?:string[]};
type TaskSummary={id:string;task_key:string;title:string;statusId:string;assigneeId:string|null;priorityId?:string|null;dueDate?:string|null;version:number;archived:boolean};
/** A plain click opens in place; a modified click is left to the browser, so a task can open in a new tab. */
const plainClick=(e:React.MouseEvent)=>e.button===0&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey;
type Attachment={id:string;commentId:string|null;name:string;contentType:string;bytes:number;url:string;actor:string;createdAt:string};
type TaskDetail=Omit<Task,"blockedBy">&{review?:ReviewState;blockedBy:LinkedTask[];blocks:LinkedTask[];attachments?:Attachment[];parent:TaskSummary|null;subtasks:TaskSummary[];comments:Comment[];commentsNextCursor:string|null;activityNextCursor:string|null;activity:{id:string;actor:string;operation:string;created_at:string;data?:unknown}[];pins:{recordId:string;revision:number;newerRevision:number|null;conflicted:boolean;title?:string}[]};
/** Resolve an audit actor string to a readable name using members and agents. */
function actorName(actor:string,members:Member[]):{label:string;kind:"agent"|"person"|"key";person:Member}{
    if(actor.startsWith("agent:")){const a=members.find(m=>m.kind==="agent"&&m.id===actor.slice(6))??{id:actor.slice(6),email:"",handle:null,disabled:true,kind:"agent" as const};return {label:a.handle?`@${a.handle}`:"Agent",kind:"agent",person:a};}
    // Mail turned into work by the intake has no member behind it to show.
    if(actor==="service:inbound-email")return {label:"Email intake",kind:"agent",person:{id:"",email:"",handle:null,displayName:"Email intake",disabled:false,kind:"agent" as const}};
    // Pull requests linked by the GitHub synchronization because they name the task.
    if(actor==="service:github-links")return {label:"GitHub sync",kind:"agent",person:{id:"",email:"",handle:null,displayName:"GitHub sync",disabled:false,kind:"agent" as const}};
    const id=actor.startsWith("user:")?actor.slice(5):actor.startsWith("key:")?actor.slice(actor.lastIndexOf(":")+1):"";const m=members.find(x=>x.kind!=="agent"&&x.id===id)??{id,email:"",displayName:"Former member",disabled:true,kind:"person" as const};
    const label=personName(m);return {label:actor.startsWith("key:")?`${label} (agent key)`:label,kind:actor.startsWith("key:")?"key":"person",person:m};
}
function relativeTime(iso:string):string{const s=(Date.now()-new Date(iso).getTime())/1000;if(s<60)return "just now";if(s<3600)return `${Math.floor(s/60)} min ago`;if(s<86400)return `${Math.floor(s/3600)} h ago`;if(s<86400*7)return `${Math.floor(s/86400)} d ago`;return new Date(iso).toLocaleDateString(undefined,{month:"short",day:"numeric"});}
const activityLabels:Record<string,string>={"tasks.create":"created this task","tasks.update":"updated fields","tasks.comment":"commented","tasks.attach":"attached a file","tasks.detach":"removed a file","tasks.link_external":"linked a pull request","tasks.unlink_external":"removed a pull request link","tasks.schema-backfill":"schema backfill","tasks.import-updates":"imported tracker history","milestone.placed":"placed it in a milestone","milestone.released":"sent it back to Triage","milestone.suggestion_dismissed":"dismissed a milestone suggestion"};
const drawerTabs=[["thread","Conversation"],["details","Details"],["development","Development"],["context","Context"],["history","History"]] as const;
/** One task on a page of its own. The breadcrumb leads back to the board view it was opened from, through its parent. */
function TaskDetailPage({taskId,board,members,milestones,editable,viewer,onClose,onUpdated,onOpen,href}:{taskId:string;board:Board;members:Member[];milestones:MilestoneRow[];editable:boolean;viewer:Viewer;onClose:()=>void;onUpdated:()=>void;onOpen:(id:string)=>void;href:(taskId?:string)=>string}) {
    const {teams}=useWorkspace();
    const panel=useRef<HTMLElement>(null),detailRequest=useRef(0),descriptionBase=useRef(""),loadedTask=useRef("");
    const [historyLoading,setHistoryLoading]=useState<"comments"|"activity"|null>(null);
    const [descriptionMode,setDescriptionMode]=useState<"reading"|"editing"|"saving">("reading");
    const [task,setTask]=useState<TaskDetail>(),[error,setError]=useState(""),[description,setDescription]=useState(""),[comment,setComment]=useState(""),[url,setUrl]=useState(""),[tab,setTab]=useState<(typeof drawerTabs)[number][0]>("thread"),[posting,setPosting]=useState(false);
    const [recordId,setRecordId]=useState(""),[revision,setRevision]=useState(1),[driving,setDriving]=useState(false),[sourceId,setSourceId]=useState(""),[sourceRevision,setSourceRevision]=useState(1),[decisionRef,setDecisionRef]=useState("");
    const load=useCallback(async()=>{const request=++detailRequest.current;setHistoryLoading(null);const next=await api<TaskDetail>("tasks.get",{boardId:board.id,taskId}).catch(error=>{if(request===detailRequest.current)throw error;return undefined;});if(!next||request!==detailRequest.current)return;const initial=loadedTask.current!==taskId,previous=descriptionBase.current;setTask(next);setDescription(current=>initial||current===previous?next.data.description??"":current);descriptionBase.current=next.data.description??"";loadedTask.current=taskId;},[board.id,taskId]);
    useEffect(()=>{setTask(undefined);setError("");void load().catch(e=>setError(e.message));window.scrollTo({top:0});return()=>{detailRequest.current++;};},[load]);
    useEffect(()=>{const onKey=(e:KeyboardEvent)=>{const typing=e.target instanceof HTMLElement&&e.target.closest("input,textarea,select,[contenteditable=true],[role=listbox],[role=dialog]");if(e.key==="Escape"&&!typing&&!document.querySelector(".choice-menu"))onClose();};document.addEventListener("keydown",onKey);return()=>document.removeEventListener("keydown",onKey);},[onClose]);
    const older=async(kind:"comments"|"activity")=>{
        const cursor=task?.[kind==="comments"?"commentsNextCursor":"activityNextCursor"];if(!cursor||historyLoading)return;
        const request=detailRequest.current;setHistoryLoading(kind);setError("");
        try{const page=await api<{data:TaskDetail[typeof kind];nextCursor:string|null}>("tasks.history",{boardId:board.id,taskId,kind,cursor});if(request===detailRequest.current)setTask(current=>current?{...current,[kind]:[...page.data,...current[kind]],[kind==="comments"?"commentsNextCursor":"activityNextCursor"]:page.nextCursor}:current);}
        catch(e){if(request===detailRequest.current)setError(e instanceof Error?e.message:"History unavailable");}
        finally{if(request===detailRequest.current)setHistoryLoading(null);}
    };
    const [hints,setHints]=useState<string[]>([]);
    const savedDescription=task?.data.description??"";
    const hasDescription=!!savedDescription.trim();
    const descriptionChanged=description!==savedDescription;
    const editingDescription=editable&&(descriptionMode!=="reading"||descriptionChanged);
    const update=async(patch:TaskData,archived?:boolean,decisions?:{decision:string;blocking:boolean}[])=>{if(!task)return;try{const saved=await api<Task>("tasks.update",{boardId:board.id,taskId,expectedVersion:task.version,schemaVersion:board.schema_version,idempotencyKey:operationKey(),patch,archived,...(decisions?{decisions}:{})});if(patch.description!==undefined||archived!==undefined)setHints(saved.hints??[]);await load();onUpdated();return true;}catch(e){setError(e instanceof Error?e.message:"Save failed");return false;}};
    // Editing one link means sending the whole set, so the current links are the starting point every time.
    const linkedDecisions=()=>(task?.decisions??[]).map(d=>({decision:d.decisionKey,blocking:d.blocking}));
    const uploadAttachment=async(file:File,commentId:string|null)=>{const response=await fetch(`/api/tasks/${board.id}/${taskId}/attachments${commentId?`?commentId=${commentId}`:""}`,{method:"POST",headers:{"Content-Type":attachmentType(file.type,file.name)||"application/octet-stream","X-File-Name":encodeURIComponent(file.name),"Idempotency-Key":operationKey()},body:file});if(!response.ok){const text=await response.text();let message=text;try{message=(JSON.parse(text) as {error?:{message?:string}}).error?.message??text;}catch{/* Plain-text transfer errors, including size limits. */}throw new Error(message||`Upload failed (${response.status})`);}await load();};
    const removeAttachment=async(attachment:Attachment,reason:string)=>{const response=await fetch(attachment.url,{method:"DELETE",headers:reason?{"X-Removal-Reason":encodeURIComponent(reason)}:{}});if(!response.ok){const text=await response.text();let message=text;try{message=(JSON.parse(text) as {error?:{message?:string}}).error?.message??text;}catch{/* Plain-text transfer errors. */}throw new Error(message||`Remove failed (${response.status})`);}await load();};
    const postComment=async()=>{if(!comment.trim())return;setPosting(true);try{const result=await api<{unresolvedMentions?:string[]}>("tasks.comment",{boardId:board.id,taskId,body:comment,idempotencyKey:operationKey()});setComment("");setError(result.unresolvedMentions?.length?`Posted. No member or agent has the handle ${result.unresolvedMentions.map(h=>"@"+h).join(", ")}.`:"");await load();}catch(e){setError(e instanceof Error?e.message:"Comment failed");}finally{setPosting(false);}};
    const people=members.filter(m=>m.kind!=="agent"),agents=members.filter(m=>m.kind==="agent");
    const [subtaskTitle,setSubtaskTitle]=useState(""),[adding,setAdding]=useState(false),[subtaskDupes,setSubtaskDupes]=useState<DuplicateMatch[]|null>(null),[subtaskReason,setSubtaskReason]=useState(""),[parents,setParents]=useState<{id:string;task_key:string;title:string}[]>();
    const addSubtask=async()=>{if(!subtaskTitle.trim()||!task)return;setAdding(true);try{await api("tasks.create",{boardId:board.id,schemaVersion:board.schema_version,idempotencyKey:operationKey(),patch:{title:subtaskTitle.trim(),parentId:task.id},...notDuplicate(subtaskDupes,subtaskReason)});setSubtaskTitle("");setSubtaskDupes(null);setSubtaskReason("");setError("");await load();onUpdated();}catch(e){const held=duplicateMatches(e);if(held){setSubtaskDupes(held);return;}setError(e instanceof Error?e.message:"Subtask failed");}finally{setAdding(false);}};
    // Tasks this one could sit under: top-level tasks other than itself. Read only when the menu is opened.
    const loadParents=async()=>{if(parents)return;try{const found:{id:string;task_key:string;title:string}[]=[];let cursor:string|undefined;do{const page=await api<{data:Task[];nextCursor:string|null}>("tasks.list",{boardId:board.id,query:{filters:[{field:"parentId",op:"empty"}],sorts:[{field:"createdAt",direction:"desc"}],limit:200,cursor}});found.push(...page.data.filter(t=>t.id!==taskId).map(t=>({id:t.id,task_key:t.task_key,title:t.data.title??""})));cursor=page.nextCursor??undefined;}while(cursor&&found.length<1000);setParents(found);}catch(e){setError(e instanceof Error?e.message:"Tasks unavailable");}};
    // What this task waits on. Saving sends the whole set, so the current blockers are the starting point every time.
    // The candidates are read once, when a person starts looking, and matched by key or title as they type.
    const [blockerText,setBlockerText]=useState(""),[candidates,setCandidates]=useState<{id:string;task_key:string;title:string;statusId:string}[]>(),[savingBlockers,setSavingBlockers]=useState(false);
    const saveBlockers=async(blockedBy:string[])=>{if(!task)return false;setSavingBlockers(true);try{await api<Task>("tasks.update",{boardId:board.id,taskId,expectedVersion:task.version,schemaVersion:board.schema_version,idempotencyKey:operationKey(),patch:{},blockedBy});setError("");await load();onUpdated();return true;}catch(e){setError(e instanceof Error?e.message:"Save failed");return false;}finally{setSavingBlockers(false);}};
    const loadCandidates=async()=>{if(candidates)return;try{const found:{id:string;task_key:string;title:string;statusId:string}[]=[];let cursor:string|undefined;do{const page=await api<{data:Task[];nextCursor:string|null}>("tasks.list",{boardId:board.id,query:{sorts:[{field:"key",direction:"desc"}],limit:200,cursor}});found.push(...page.data.map(t=>({id:t.id,task_key:t.task_key,title:t.data.title??"",statusId:t.data.statusId??""})));cursor=page.nextCursor??undefined;}while(cursor&&found.length<1000);setCandidates(found);}catch(e){setError(e instanceof Error?e.message:"Tasks unavailable");}};
    const needle=blockerText.trim().toLowerCase(),taken=new Set([taskId,...(task?.blockedBy??[]).map(b=>b.id)]);
    const blockerOptions=needle?(candidates??[]).filter(c=>!taken.has(c.id)&&(c.task_key.toLowerCase().includes(needle)||c.title.toLowerCase().includes(needle))).slice(0,8):[];
    const addBlocker=async(ref:string)=>{if(!task)return;if(await saveBlockers([...task.blockedBy.map(b=>b.id),ref]))setBlockerText("");};
    const statusLabel=(id:string)=>board.definition.statuses.find(s=>s.id===id)?.label??id;
    const statusSwatches=optionSwatches("status",board.definition.statuses),prioritySwatches=optionSwatches("priority",board.definition.priorities);
    const pill=(swatch:Swatch|undefined)=>swatch?{["--pill-bg" as string]:swatch.bg,["--pill-fg" as string]:swatch.fg}:undefined;
    const linkedRow=(b:LinkedTask)=><a className="subtask-row blocker-row" href={href(b.id)} onClick={e=>{if(plainClick(e)){e.preventDefault();onOpen(b.id);}}} aria-label={`Open ${b.key}: ${b.title}`}><span className="subtask-key">{b.key}</span><span className="subtask-title">{b.title}{b.archived&&<small className="muted"> · archived</small>}</span><span className="subtask-priority" style={pill(b.priorityId?prioritySwatches[b.priorityId]:undefined)}>{board.definition.priorities.find(p=>p.id===b.priorityId)?.label??""}</span><span className="subtask-status" style={pill(statusSwatches[b.statusId])}>{statusLabel(b.statusId)}</span></a>;
    const isDone=(id:string)=>["done","canceled"].includes(board.definition.statuses.find(s=>s.id===id)?.category??"");
    // Archived subtasks stay listed and marked, but the count follows the board's and leaves them out.
    const live=(task?.subtasks??[]).filter(s=>!s.archived),closed=live.filter(s=>isDone(s.statusId)).length;
    const field=(label:string,key:"statusId"|"type"|"priorityId",options:{id:string;label:string;retired?:boolean}[])=>task&&<div className="prop"><span className="prop-label">{label}</span><Select value={task.data[key]??""} disabled={!editable} onValueChange={v=>void update({[key]:v})}><SelectTrigger aria-label={label} size="sm" className="prop-control"><SelectValue placeholder={`Choose ${label.toLowerCase()}`}/></SelectTrigger><SelectContent>{options.filter(o=>!o.retired||o.id===task.data[key]).map(o=><SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}</SelectContent></Select></div>;
    const dateField=(label:string,key:"startDate"|"dueDate"|"reviewOn")=>task&&<div className="prop"><span className="prop-label">{label}</span><DatePicker variant="field" label={label} disabled={!editable} value={task.data[key]??null} onChange={next=>void update({[key]:next})}/></div>;
    return <section ref={panel} className="task-drawer task-panel task-page-panel" aria-label="Task details">
        <nav className="task-breadcrumb" aria-label="Task breadcrumb"><a href={href()} onClick={e=>{if(plainClick(e)){e.preventDefault();onClose();}}}>Tasks</a>{task?.parent&&<><ChevronRight size={13} aria-hidden="true"/><a href={href(task.parent.id)} title={task.parent.title} onClick={e=>{if(plainClick(e)){e.preventDefault();onOpen(task.parent!.id);}}}>{task.parent.task_key}</a></>}<ChevronRight size={13} aria-hidden="true"/><span aria-current="page">{task?.task_key??"Task"}</span></nav>
        <div className="drawer-head"><div><p className="eyebrow">{[task?.parent&&`Subtask of ${task.parent.task_key}`,task?.archived&&"Archived"].filter(Boolean).join(", ")}</p><h1>{task?.data.title??"Task"}</h1></div></div>
        <p role="alert">{error}</p>{!task&&!error&&<ListSkeleton detail/>}{task?.review&&<ReviewPanel boardId={board.id} task={{id:task.id,task_key:task.task_key,title:task.data.title??"",version:task.version,assigneeId:task.data.assigneeId??null}} review={task.review} members={members} editable={editable} onDecided={async()=>{setError("");await load();onUpdated();}}/>}{task&&<div className="drawer-body">
            <div className="drawer-main">
                <section className="task-description" aria-label="Description">
                    <div className="task-description-head">
                        <h2>Description</h2>
                        {!editingDescription&&!hasDescription&&<span className="muted">No description.</span>}
                        {editable&&!editingDescription&&<Button variant="outline" size="sm" onClick={()=>setDescriptionMode("editing")}>{hasDescription?"Edit description":"Add a description"}</Button>}
                    </div>
                    {editingDescription?<form onSubmit={async e=>{
                        e.preventDefault();
                        setDescriptionMode("saving");
                        setDescriptionMode(await update({description})?"reading":"editing");
                    }}>
                        <textarea aria-label="Description" autoFocus rows={14} readOnly={descriptionMode==="saving"} value={description} placeholder="What needs to happen, and how will anyone know it is done?" onChange={e=>setDescription(e.target.value)}/>
                        <Button disabled={!descriptionChanged||descriptionMode==="saving"}>Save description</Button>
                        <Button type="button" variant="ghost" disabled={descriptionMode==="saving"} onClick={()=>{setDescription(savedDescription);setDescriptionMode("reading");}}>Cancel</Button>
                    </form>:hasDescription&&<MarkdownDoc markdown={savedDescription}/>}
                    {hints.length>0&&<aside className="task-hints" aria-label="Suggestions for this task"><strong>Saved. A suggestion:</strong><ul>{hints.map(h=><li key={h}>{h.replace(" (patch.parentId)","")}</li>)}</ul><Button variant="ghost" size="sm" onClick={()=>setHints([])}>Dismiss</Button></aside>}
                </section>
                {!task.parent&&(task.subtasks.length>0||editable)&&<section className={`subtasks${task.subtasks.length?"":" is-empty"}`} aria-label="Subtasks">
                    <div className="subtasks-head"><h3>Subtasks</h3>{live.length>0&&<><span className="subtask-progress" role="img" aria-label={`${closed} of ${live.length} subtasks closed`}><span style={{width:`${Math.round(100*closed/live.length)}%`}}/></span><small className="muted">{closed} of {live.length} closed</small></>}</div>
                    {task.subtasks.length>0&&<ul className="subtask-list">{task.subtasks.map(s=>{const swatch=statusSwatches[s.statusId],who=members.find(m=>m.id===s.assigneeId);return <li key={s.id} className={isDone(s.statusId)?"is-closed":undefined}><a className="subtask-row" href={href(s.id)} onClick={e=>{if(plainClick(e)){e.preventDefault();onOpen(s.id);}}} aria-label={`Open subtask ${s.task_key}: ${s.title}`}><span className="subtask-key">{s.task_key}</span><span className="subtask-title">{s.title}{s.archived&&<small className="muted"> · archived</small>}</span><span className="subtask-due">{s.dueDate?new Date(`${s.dueDate}T00:00:00`).toLocaleDateString(undefined,{month:"short",day:"numeric"}):""}</span><span className="subtask-priority" style={s.priorityId&&prioritySwatches[s.priorityId]?{["--pill-bg" as string]:prioritySwatches[s.priorityId].bg,["--pill-fg" as string]:prioritySwatches[s.priorityId].fg}:undefined}>{board.definition.priorities.find(p=>p.id===s.priorityId)?.label??""}</span><span className="subtask-status" style={swatch?{["--pill-bg" as string]:swatch.bg,["--pill-fg" as string]:swatch.fg}:undefined}>{statusLabel(s.statusId)}</span>{who?<Avatar person={who} size={20}/>:<span className="subtask-nobody" aria-label="Unassigned"/>}</a></li>;})}</ul>}
                    {editable&&<form className="subtask-add" onSubmit={e=>{e.preventDefault();void addSubtask();}}><Plus size={14} aria-hidden="true"/><input aria-label="New subtask title" placeholder={task.subtasks.length?"Add a subtask":"Add a subtask for each deliverable or owner"} maxLength={300} value={subtaskTitle} onChange={e=>{setSubtaskTitle(e.target.value);setSubtaskDupes(null);}}/><Button variant="outline" size="sm" disabled={adding||!subtaskTitle.trim()||!!subtaskDupes&&!subtaskReason.trim()}>{subtaskDupes?"Add anyway":"Add"}</Button></form>}{editable&&subtaskDupes&&<DuplicatePrompt boardId={board.id} matches={subtaskDupes} reason={subtaskReason} onReason={setSubtaskReason}/>}
                </section>}
                <Tabs value={tab} onValueChange={v=>setTab(v as typeof tab)} className="drawer-tabs"><TabsList aria-label="Task sections">{drawerTabs.map(([id,label])=><TabsTrigger key={id} value={id} aria-controls={undefined}>{label}{id==="thread"&&task.comments.length?<span className="tab-count">{task.comments.length}</span>:null}</TabsTrigger>)}</TabsList></Tabs>
                {tab==="thread"&&<section className="thread" aria-label="Conversation">
                    {task.commentsNextCursor&&<Button variant="outline" disabled={historyLoading!==null} onClick={()=>void older("comments")}>{historyLoading==="comments"?"Loading comments...":"Load older comments"}</Button>}
                    {task.comments.length===0&&<p className="muted">No comments yet. Start the conversation here; agents working this task reply in the same thread.</p>}
                    <AttachmentList attachments={(task.attachments??[]).filter(a=>!a.commentId)} editable={editable} viewer={viewer} label="Files on this task" onUpload={file=>uploadAttachment(file,null)} onRemove={removeAttachment}/>
                    {task.comments.map(c=><div key={c.id}><CommentEditor comment={c} who={actorName(c.actor,members)} editable={editable} onSave={async(body,deleted,reason)=>{await api("tasks.comment",{boardId:board.id,taskId,commentId:c.id,expectedVersion:c.version,body,deleted,reason,idempotencyKey:operationKey()});await load();}}/><AttachmentList attachments={(task.attachments??[]).filter(a=>a.commentId===c.id)} editable={editable} uploadable={editable&&!c.deleted} viewer={viewer} compact onUpload={file=>uploadAttachment(file,c.id)} onRemove={removeAttachment}/></div>)}
                    <form className="composer" onSubmit={e=>{e.preventDefault();void postComment();}}><textarea aria-label="New comment" required value={comment} placeholder="Write a comment. Use @handle to notify a member or agent." onChange={e=>setComment(e.target.value)} onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==="Enter"){e.preventDefault();void postComment();}}}/>
                        <div className="composer-row"><small className="muted">{[...teams.filter(t=>!t.archived),...people.filter(m=>m.handle&&!m.disabled),...agents.filter(m=>!m.disabled)].slice(0,8).map(m=>`@${m.handle}`).join("  ")||"Give members handles in Admin to enable mentions."}</small><Button variant="outline" disabled={!editable||posting}>Comment</Button></div></form>
                </section>}
                {tab==="development"&&<DevelopmentPanel key={task.id} boardId={board.id} taskId={task.id} version={task.version} editable={editable} onChanged={async()=>{await load();onUpdated();}}/>}
                {tab==="details"&&<section aria-label="Details">
                    <h3>Checklist</h3>{(task.data.checklist??[]).map((item,index)=><label key={index} className="checkline"><input type="checkbox" checked={item.done} disabled={!editable} onChange={e=>void update({checklist:task.data.checklist!.map((v,i)=>i===index?{...v,done:e.target.checked}:v)})}/>{item.text}</label>)}<form onSubmit={async e=>{e.preventDefault();const form=e.currentTarget,text=String(new FormData(form).get("text"));if(await update({checklist:[...(task.data.checklist??[]),{text,done:false}]})){const input=form.elements.namedItem("text") as HTMLInputElement;if(input.value===text)input.value="";}}}><input name="text" required placeholder="Add a checklist item" aria-label="Checklist item"/><Button variant="outline" disabled={!editable}>Add item</Button></form>
                    <h3>External links</h3>{task.data.externalLinks?.map(link=><p key={link.url}><a href={link.url} target="_blank" rel="noreferrer">{link.url}</a>{link.driving&&" · Driving PR"}</p>)}<form onSubmit={async e=>{e.preventDefault();if(await update({externalLinks:[...(task.data.externalLinks??[]),{provider:url.includes("github.com")?"github":url.includes("figma.com")?"figma":"other",url,driving}]}))setUrl(current=>current===url?"":current);}}><input type="url" required value={url} onChange={e=>setUrl(e.target.value)} placeholder="https://" aria-label="External URL"/><label><input type="checkbox" checked={driving} onChange={e=>setDriving(e.target.checked)}/>Driving GitHub PR</label><Button variant="outline" disabled={!editable}>Add link</Button></form>
                    <h3>Blocked by</h3>
                    {task.blockedBy.length===0&&<p className="muted">No task on this board holds this one up. Add the tasks that must finish first; each then lists this task under Blocks.</p>}
                    {task.blockedBy.length>0&&<ul className="subtask-list blocker-list" aria-label="Tasks this task waits on">{task.blockedBy.map(b=><li key={b.id} className={b.open?undefined:"is-closed"}>{linkedRow(b)}{editable&&<Button variant="ghost" size="sm" disabled={savingBlockers} aria-label={`Stop waiting on ${b.key}`} onClick={()=>void saveBlockers(task.blockedBy.filter(x=>x.id!==b.id).map(x=>x.id))}>Remove</Button>}</li>)}</ul>}
                    {editable&&<form className="blocker-add" onSubmit={e=>{e.preventDefault();const pick=blockerOptions[0]?.id??blockerText.trim();if(pick)void addBlocker(pick);}}>
                        <div className="blocker-add-row"><input value={blockerText} onFocus={()=>void loadCandidates()} onChange={e=>{setBlockerText(e.target.value);void loadCandidates();}} placeholder="Find a task by key or title" aria-label="Find a task this one waits on" autoComplete="off"/><Button variant="outline" disabled={savingBlockers||!blockerText.trim()}>Add blocker</Button></div>
                        {blockerOptions.length>0&&<ul className="blocker-options" aria-label="Matching tasks">{blockerOptions.map(c=><li key={c.id}><button type="button" disabled={savingBlockers} onClick={()=>void addBlocker(c.id)}><span className="subtask-key">{c.task_key}</span><span className="subtask-title">{c.title}</span><span className="subtask-status" style={pill(statusSwatches[c.statusId])}>{statusLabel(c.statusId)}</span></button></li>)}</ul>}
                        {needle&&candidates&&blockerOptions.length===0&&<p className="muted">No other task on this board matches. Add blocker sends what you typed as a key.</p>}
                    </form>}
                    <h3>Blocks</h3>
                    {task.blocks.length===0?<p className="muted">No task waits on this one.</p>:<ul className="subtask-list blocker-list" aria-label="Tasks waiting on this task">{task.blocks.map(b=><li key={b.id} className={b.open?undefined:"is-closed"}>{linkedRow(b)}</li>)}</ul>}
                    <h3>Waiting on decisions</h3>
                    {(task.decisions??[]).length===0&&<p className="muted">Nothing on the wiki is holding this task up. Link the decision it waits on and the decision lists this task in return.</p>}
                    {(task.decisions??[]).map(d=><div key={d.proposalId} className="decision-link">
                        <a href={`/decisions?id=${d.proposalId}`}><span className={`decision-chip${d.blocking&&d.open?" is-blocking":""}`}>{d.decisionKey}</span> {d.title}</a>
                        <p className="muted">{d.open?d.nextAction:"Settled"}</p>
                        {/* An objection puts the next move with the decision's owner, so the task says so rather than reading as parked. */}
                        {(d.objections??[]).map(o=>{const who=members.find(m=>m.id===o.userId);return <p key={o.userId} className="decision-objection-note"><strong>Objection from {who?memberLabel(who):o.userId}</strong> {o.reason}</p>;})}
                        <div className="decision-link-actions">
                            <label><input type="checkbox" checked={d.blocking} disabled={!editable} onChange={e=>void update({},undefined,linkedDecisions().map(v=>v.decision===d.decisionKey?{...v,blocking:e.target.checked}:v))}/>Blocks this task</label>
                            <Button variant="ghost" size="sm" disabled={!editable} onClick={()=>void update({},undefined,linkedDecisions().filter(v=>v.decision!==d.decisionKey))}>Unlink</Button>
                        </div>
                    </div>)}
                    <form onSubmit={async e=>{e.preventDefault();if(!decisionRef.trim())return;if(await update({},undefined,[...linkedDecisions(),{decision:decisionRef.trim(),blocking:true}]))setDecisionRef(current=>current===decisionRef?"":current);}}><label>Decision<input value={decisionRef} onChange={e=>setDecisionRef(e.target.value)} placeholder="DECI-7" aria-label="Decision key"/></label><Button variant="outline" disabled={!editable||!decisionRef.trim()}>Link decision</Button></form>
                    <h3>Approved context pins</h3>{task.pins.length===0&&<p className="muted">No pinned requirements.</p>}{task.pins.map(pin=><div key={pin.recordId}><a href={`/knowledge?id=${pin.recordId}&revision=${pin.revision}`}>{pin.title??"Record"} · version {pin.revision}</a>{pin.conflicted&&<strong> Unresolved conflict</strong>}{pin.newerRevision&&<p>Version {pin.newerRevision} is available. <Button variant="outline" disabled={!editable} onClick={()=>void update({contextLinks:task.data.contextLinks!.map(v=>v.recordId===pin.recordId?{...v,revision:pin.newerRevision!}:v)})}>Adopt approved version {pin.newerRevision}</Button></p>}</div>)}
                    <form onSubmit={e=>{e.preventDefault();void update({contextLinks:[...(task.data.contextLinks??[]),{recordId,revision,kind:"approved"}]});}}><label>Record ID<input required value={recordId} onChange={e=>setRecordId(e.target.value)}/></label><label>Approved revision<input type="number" min={1} value={revision} onChange={e=>setRevision(Number(e.target.value))}/></label><Button variant="outline" disabled={!editable}>Pin revision</Button></form>
                    <h3>Unreviewed evidence</h3>{task.data.evidenceLinks?.map(link=><p key={link.sourceId}><a href={"/sources?id="+link.sourceId+"&revision="+link.revision}>Source {link.sourceId}, revision {link.revision}</a></p>)}<form onSubmit={e=>{e.preventDefault();void update({evidenceLinks:[...(task.data.evidenceLinks??[]),{sourceId,revision:sourceRevision}]});}}><label>Source ID<input required value={sourceId} onChange={e=>setSourceId(e.target.value)}/></label><label>Source revision<input type="number" min={1} value={sourceRevision} onChange={e=>setSourceRevision(Number(e.target.value))}/></label><Button variant="outline" disabled={!editable}>Link evidence</Button></form>
                    <PendingTaskActions task={task} board={board} editable={editable} onUpdated={async()=>{await load();onUpdated();}}/>
                </section>}
                {tab==="context"&&<BriefingPanel boardId={board.id} taskId={task.id} version={task.version}/>}
                {tab==="history"&&<section aria-label="History"><ol className="thread history">{[...task.activity].reverse().map(a=>{const who=actorName(a.actor,members);return <li key={a.id} className={`thread-item history-item is-${who.kind}`}><div className="thread-meta"><Avatar person={who.person} size={22}/><div className="thread-who"><strong>{who.label} <span className="muted">{reviewLabel(a,members,teams)??activityLabels[a.operation]??a.operation}{fileName(a)?<> · {fileName(a)}</>:null}</span></strong><span><time dateTime={a.created_at} title={new Date(a.created_at).toLocaleString()}>{relativeTime(a.created_at)}</time></span></div></div></li>;})}</ol>{task.activityNextCursor&&<Button variant="outline" disabled={historyLoading!==null} onClick={()=>void older("activity")}>{historyLoading==="activity"?"Loading activity...":"Load older activity"}</Button>}<details><summary>Technical reference</summary><code>{task.id}</code></details></section>}
            </div>
            <aside className="drawer-fields" aria-label="Task fields">
                {field("Status","statusId",board.definition.statuses)}
                <div className="prop"><span className="prop-label">Assignee</span><Assignee detail board={board} task={task} editable={editable} onSaved={()=>{void load().catch(e=>setError(e.message));onUpdated();}}/></div>
                {field("Priority","priorityId",board.definition.priorities)}
                {field("Type","type",board.definition.types)}
                <MilestoneField task={task} board={board} milestones={milestones} editable={editable} onSaved={async()=>{await load();onUpdated();}}/>
                {task.subtasks.length===0&&<div className="prop"><span className="prop-label">Parent</span><Select value={task.data.parentId??"none"} disabled={!editable} onOpenChange={open=>{if(open)void loadParents();}} onValueChange={v=>void update({parentId:v==="none"?null:v})}><SelectTrigger aria-label="Parent task" size="sm" className="prop-control"><SelectValue placeholder="None"/></SelectTrigger><SelectContent><SelectItem value="none">None</SelectItem>{task.parent&&!parents?.some(p=>p.id===task.parent!.id)&&<SelectItem value={task.parent.id}>{task.parent.task_key} · {task.parent.title}</SelectItem>}{(parents??[]).map(p=><SelectItem key={p.id} value={p.id}><span className="parent-option"><span className="parent-option-key">{p.task_key}</span>{p.title}</span></SelectItem>)}</SelectContent></Select></div>}
                {dateField("Start","startDate")}{dateField("Due","dueDate")}{dateField("Review on","reviewOn")}
                {task.data.createdBy&&(()=>{const who=actorName(task.data.createdBy,members);return <div className="prop"><span className="prop-label">Created by</span><span className="prop-static prop-created"><Avatar person={who.person} size={18}/><span>{who.label}<small className="muted">{new Date(task.created_at).toLocaleDateString(undefined,{year:"numeric",month:"short",day:"numeric"})}</small></span></span></div>;})()}
                {board.definition.fields.filter(f=>!f.retired).length>0&&<details><summary>Custom fields</summary>{board.definition.fields.filter(f=>!f.retired).map(f=><p key={f.id}><span className="muted">{f.label}</span> {display(task.data.customValues?.[f.id])||"—"}</p>)}<p className="muted">Edit custom fields in the table.</p></details>}
                <div className="drawer-actions"><Button variant="outline" onClick={async()=>{try{await api("tasks.subscribe",{boardId:board.id,taskId,subscribed:true});setError("You now follow this task.");}catch(e){setError(e instanceof Error?e.message:"Subscription failed");}}}>Follow</Button><Button variant="outline" disabled={!editable} onClick={()=>void update({},!task.archived)}>{task.archived?"Restore":"Archive"}</Button><a href={`/activity?boardId=${board.id}`}>Board activity</a></div>
            </aside>
        </div>}</section>;
}
type ColumnLayout=Pick<Column,"id"|"width"|"hidden">;
type SavedView={id:string;name:string;definition:{query:TaskQuery;columns:ColumnLayout[]};version:number};
const noViews:SavedView[]=[];
/** The board's columns in the order, width and visibility someone chose. A column the choice does not know stays hidden. */
function arrange(all:Column[],chosen:ColumnLayout[]|undefined):Column[]{
    if(!chosen)return all;
    return [...chosen.flatMap(c=>{const base=all.find(v=>v.id===c.id);return base?[{...base,...c}]:[];}),...all.filter(c=>!chosen.some(v=>v.id===c.id)).map(c=>({...c,hidden:true}))];
}
export function BoardClient() {
    // The board a reader is looking at — board, search, filters, sort, grouping and the open task —
    // lives in the address, so a refresh returns to it and Back closes the task it opened.
    const [params,setParams]=useViewParams();
    const {boards,me,members:people,allAgents,error:workspaceError,refreshed}=useWorkspace(), role=me.role, meId=me.id;
    const members=useMemo<Member[]>(()=>[...people.map(m=>({...m,kind:"person" as const})),...allAgents.map(a=>({id:a.id,email:"",handle:a.handle,disabled:a.disabled,kind:"agent" as const}))],[people,allAgents]);
    const boardId=params.get("boardId")??"", drawer=params.get("taskId")??undefined, activeView=params.get("savedView")??"";
    const board=boards?.find(b=>b.id===boardId), editable=role!=="reader"&&!board?.archived;
    const [result,setResult]=useState<(ReturnType<typeof mergeTaskPages>&{key:string})>(),[layout,setLayout]=useState<{boardId:string;view:string;columns:ColumnLayout[]}>();
    const [error,setError]=useState(""),[requestState,setRequestState]=useState({key:"",pending:false}),[title,setTitle]=useState(""),[adding,setAdding]=useState(false),[dupes,setDupes]=useState<DuplicateMatch[]|null>(null),[dupeReason,setDupeReason]=useState(""),[selected,setSelected]=useState<Set<string>>(new Set()),[collapsed,setCollapsed]=useState<Set<string>>(new Set());
    const [milestones,setMilestones]=useState<MilestoneRow[]>([]);
    const [viewsRead,setViewsRead]=useState<{boardId:string;views:SavedView[];at:string}>(),[viewsFailed,setViewsFailed]=useState(""),[viewsAsked,setViewsAsked]=useState(0);
    const savedViews=viewsRead?.boardId===boardId?viewsRead.views:noViews;
    // Column choices are kept apart from the columns, which are built again whenever boards, members or milestones are.
    // A choice belongs to the board and the view it was made on; without one, a saved view's own columns apply.
    const savedLayout=savedViews.find(v=>v.id===activeView)?.definition.columns;
    const chosen=layout?.boardId===boardId&&layout.view===activeView?layout.columns:savedLayout?.length?savedLayout:undefined;
    const columns=useMemo(()=>board?arrange(columnsFor(board,members,milestones),chosen):[],[board,members,milestones,chosen]);
    const setColumns=(next:ColumnLayout[])=>setLayout({boardId,view:activeView,columns:next.map(({id,width,hidden})=>({id,width,hidden}))});
    // The task list needs the boards. Members and agents only name people, so a list of them that failed does not hold it up.
    const initialized=!!boards||!!workspaceError;
    // The address names a board and a view before any task is read, so the starting view is read once, not twice.
    const addressed=!!board&&(params.has("view")||params.has("savedView"));
    // URL filters depend on the board schema, not presentation columns initialized by an effect.
    const columnIds=useMemo(()=>board?columnsFor(board,[]).map(c=>c.id):[],[board]);
    const search=params.toString();
    const query=useMemo(()=>queryFromParams(new URLSearchParams(search),columnIds),[search,columnIds]);
    // Your own id in the address is your own view, not a preview of yourself.
    const asParam=params.get("as")||undefined, forMember=personalView(query.view)&&asParam!==meId?asParam:undefined;
    const target=members.find(m=>m.id===forMember);
    const previewName=forMember?(target?personName(target):"Unknown member"):undefined;
    // A new task belongs to whoever's work is on screen, and only in views that list assigned work. An unknown target gets none.
    const newAssignee=query.view==="my-open"||query.view==="my"?forMember?(target&&!target.disabled?target.id:undefined):meId||undefined:undefined;
    const workLabel=previewName?`${previewName}'s ${query.view==="my-open"?"open work":"work"}`:query.view==="my-open"?"My open work":"My work";
    const offerLabel=previewName?`Available to ${previewName}`:"Available to you";
    const previewBanner=previewName&&<div className="mb-4 flex items-center justify-between gap-3 rounded-md border border-border bg-muted px-4 py-2" role="status">
        <strong>Previewing {query.view==="available"?`work available to ${previewName}`:workLabel}</strong>
        <Button variant="outline" size="sm" onClick={()=>setParams({as:null})}>Back to mine</Button>
    </div>;
    const setQuery=useCallback((next:TaskQuery,savedView?:string)=>setParams({...queryToParams(next,columnIds),savedView:savedView??null,as:personalView(next.view)?forMember:null}),[setParams,columnIds,forMember]);
    const setDrawer=useCallback((taskId?:string)=>setParams({taskId:taskId??null},{history:"push"}),[setParams]);
    const requestKey=addressed?JSON.stringify({boardId,query,forMember}):"";
    const tasks=result?.key===requestKey?result.data:[], nestedSubtasks=result?.key===requestKey?result.nestedSubtasks??[]:[], total=result?.key===requestKey?result.matchTotal??result.total:0, nextCursor=result?.key===requestKey?result.nextCursor:null;
    const loading=!initialized||!!board&&!addressed||!!requestKey&&(requestState.key!==requestKey||requestState.pending);
    const requestId=useRef(0),activeRequestKey=useRef("");
    useEffect(()=>{
        if(!boards||addressed)return;
        const patch:Record<string,string|null>={};
        if(!board){patch.boardId=boards.find(b=>!b.archived)?.id??boards[0]?.id??null;patch.taskId=null;}
        if(!params.has("view")&&!params.has("savedView"))patch.view="my-open";
        setParams(patch);
    },[boards,board,addressed,params,setParams]);
    useEffect(()=>{void api<MilestoneList>("milestones.list",{summary:true}).then(list=>setMilestones(list.data)).catch(()=>setMilestones([]));},[]);
    // Saved views are read again when the workspace is, for example on returning to a page the router kept, and on Reload.
    // The views already shown stay in use meanwhile, and a column layout changed here is kept apart from them.
    const viewsAt=`${refreshed}:${viewsAsked}`, viewsFor=!drawer&&(viewsRead?.boardId!==boardId||viewsRead.at!==viewsAt)&&board?.id;
    useEffect(()=>{if(!viewsFor)return;let active=true;void api<SavedView[]>("views.list",{boardId:viewsFor}).then(views=>{if(active){setViewsRead({boardId:viewsFor,views,at:viewsAt});setViewsFailed("");}}).catch(e=>{if(active){setViewsFailed(viewsFor);setError(e instanceof Error?e.message:"Saved views could not be loaded");}});return()=>{active=false;};},[viewsFor,viewsAt]);
    // A link straight to a task reads the list, its saved views and the reviews only when the reader goes back to the board.
    const listed=!drawer||!!result;
    const reviews=useReviewQueue(board,meId,editable&&listed);
    // A list kept behind an open task does not see what others decided meanwhile, so the queue is read again on return.
    // Its rows stay shown until then. A task opened from a link has no list yet, and the queue is read when it appears.
    const taskWasOpen=useRef(false), reloadReviews=reviews.load;
    useEffect(()=>{if(drawer){taskWasOpen.current=true;return;}if(taskWasOpen.current&&result)void reloadReviews();taskWasOpen.current=false;},[drawer]);
    const loaded=useRef<{key:string;pages:TaskPage[];preview?:TaskPage} | null>(null);
    const load=useCallback(async(cursor?:string)=>{
        if(!requestKey||activeRequestKey.current!==requestKey)return;
        const current=++requestId.current, input=JSON.parse(requestKey) as {boardId:string;query:TaskQuery};
        setRequestState({key:requestKey,pending:true});
        try{
            // My work also shows what the reader could take, as its own section below their own work. Only their own
            // work pages; the tasks on offer come in one read, since a long offer list belongs in Available to me.
            const offerRead=(input.query.view==="my-open"||input.query.view==="my")&&!cursor?api<TaskPage>("tasks.list",{...input,nested:true,query:{...input.query,view:"available",limit:TASK_PAGE}}):undefined;
            const previous=loaded.current?.key===requestKey?loaded.current:null;
            const read=(cursor?:string)=>api<TaskPage>("tasks.list",{...input,nested:true,query:{...input.query,cursor}});
            const [page,offer]=await Promise.all([read(cursor),offerRead]);
            if(current!==requestId.current)return;
            const pages=cursor&&previous?[...previous.pages,page]:await refreshTaskPages(page,previous?.pages.length??1,read);
            if(current!==requestId.current)return;
            const preview=cursor?previous?.preview:offer;
            loaded.current={key:requestKey,pages,preview};
            setResult({...mergeTaskPages(pages,preview),key:requestKey});setError("");
        }catch(e){if(current===requestId.current)setError(e instanceof Error?e.message:"Load failed");}
        finally{if(current===requestId.current)setRequestState({key:requestKey,pending:false});}
    },[requestKey]);
    const latestLoad=useRef(load);
    useEffect(()=>{latestLoad.current=load;activeRequestKey.current=requestKey;if(listed)void load();setSelected(new Set());return()=>{activeRequestKey.current="";requestId.current++;};},[load,requestKey,listed]);
    const save=async(task:Task,column:Column,value:unknown)=>{if(!board)return;const patch=column.id.startsWith("custom:")?{customValues:{[column.id.slice(7)]:value}}:{[column.id]:value};const saved=await api<Task>("tasks.update",{boardId,taskId:task.id,expectedVersion:task.version,schemaVersion:board.schema_version,idempotencyKey:operationKey(),patch});const keep=(t:Task)=>t.id===saved.id?{...saved,availability:t.availability,milestone:t.milestone,subtasks:t.subtasks,parent_key:t.parent_key,decisions:t.decisions,development:t.development,blocking:t.blocking,blockedBy:t.blockedBy}:t;if(loaded.current?.key===requestKey){
            for(const page of [...loaded.current.pages,loaded.current.preview])if(page){
                page.data=page.data.map(keep);
                page.nestedSubtasks=page.nestedSubtasks?.map(keep);
            }
        }
        setResult(old=>old?{...old,data:old.data.map(keep),nestedSubtasks:old.nestedSubtasks?.map(keep)}:old);
        // Any save moves the task's version. The queue takes the new version at once, so it can be decided straight away,
        // and is read again in case the save moved the task into or out of it.
        reviews.patch(saved);
        if(column.id==="statusId"||column.id==="assigneeId"||reviews.tasks.some(t=>t.id===task.id))void reviews.load();
        // A subtask's status moves its parent's count. A waiting task's status or priority moves what its blockers
        // report, and a blocker's status moves whether the tasks waiting on it still read as blocked.
        const linked=!!task.blockedBy?.length||!!task.blocking?.open;
        if(column.id==="statusId"&&(linked||task.data.parentId||task.data.availableTo?.length||query.view!=="all"||query.filters.length||query.sorts.length)||linked&&column.id==="priorityId")void load();};
    const groupColumn=columns.find(c=>c.id===query.group);
    const groups=new Map<string,{label:string;swatch?:Swatch;rows:Task[]}>();
    for(const task of tasks){const raw=query.group?(query.group.startsWith("custom:")?task.data.customValues?.[query.group.slice(7)]:task.data[query.group as keyof TaskData]):null;const offered=!query.group&&!!result?.offered?.includes(task.id);const key=offered?"offered":query.group==="assigneeId"&&!raw&&task.availability?.live?"Available":query.group?display(raw)||"":"all";const option=groupColumn?.options?.find(o=>o.id===key);const member=query.group==="assigneeId"?members.find(m=>m.id===key):undefined;const label=offered?offerLabel:query.group?(member?personName(member):query.group==="createdBy"&&key?actorName(key,members).label:option?.label??(key||"Unassigned")):query.view==="available"?offerLabel:personalView(query.view)?workLabel:"All work";const swatch=groupColumn?.colors?.[key]??(member?paletteSwatch(member.id):undefined);const entry=groups.get(key)??{label,swatch,rows:[]};entry.rows.push(task);groups.set(key,entry);}
    // The first screens of a long list are drawn at once and the rest right after, so 200 tasks open as fast as 50.
    const [drawn,setDrawn]=useState(false), hasRows=tasks.length>0;
    useEffect(()=>{if(drawn||!hasRows)return;const timer=setTimeout(()=>startTransition(()=>setDrawn(true)),0);return()=>clearTimeout(timer);},[drawn,hasRows]);
    let room=drawn?Infinity:FIRST_ROWS;
    // Fixed table layout clips what does not fit, so the ID column follows the widest key loaded, measured in the
    // font the page renders, whatever width a saved view stored: the key plus cell (6px) and link (4px) padding a side.
    const keyWidth=useKeyWidth(useMemo(()=>[...tasks,...nestedSubtasks].map(t=>t.task_key),[tasks,nestedSubtasks]))+24;
    const visibleColumns=columns.filter(c=>!c.hidden).map(c=>c.id==="key"?{...c,width:Math.max(c.width,keyWidth)}:c);
    // Subtasks arrive with their parent and stay folded until the parent's chevron opens them, except under a parent
    // shown only as context, which starts open because its subtasks are the reason it is there. The open task is
    // a page of its own; its address keeps the board view, so the breadcrumb and Back return to the same rows.
    const [toggled,setToggled]=useState<Map<string,boolean>>(new Map());
    const offeredKids=useMemo(()=>new Set(result?.offeredSubtasks??[]),[result?.offeredSubtasks]);
    const subtasksOf=useMemo(()=>{const map=new Map<string,Task[]>();for(const t of nestedSubtasks)map.set(t.data.parentId!,[...(map.get(t.data.parentId!)??[]),t]);return map;},[nestedSubtasks]);
    const rows=useMemo(()=>[...tasks.filter(t=>!t.context),...nestedSubtasks],[tasks,nestedSubtasks]);
    const taskHref=useCallback((taskId?:string)=>{const next=new URLSearchParams(search);if(taskId)next.set("taskId",taskId);else next.delete("taskId");return `/tasks?${next}`;},[search]);
    const applyBulk=async(patch:TaskData)=>{if(!board)return;try{const results=await api<{ok:boolean;error?:{message:string}}[]>("tasks.bulk",{items:rows.filter(t=>selected.has(t.id)).map(t=>({boardId,taskId:t.id,expectedVersion:t.version,schemaVersion:board.schema_version,idempotencyKey:operationKey(),patch}))});await load();void reviews.load();setError(results.map((r,i)=>`${i+1}: ${r.ok?"Saved":r.error?.message}`).join("; "));}catch(e){setError(e instanceof Error?e.message:"Bulk update failed");}};
    const exportCsv=async()=>{if(!board)return;try{const result=await api<{content:string}>("tasks.export",{boardId,format:"csv",query});const url=URL.createObjectURL(new Blob([result.content],{type:"text/csv;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download=`${board.key}-tasks.csv`;a.click();URL.revokeObjectURL(url);}catch(e){setError(e instanceof Error?e.message:"Export failed");}};
    const saveView=async(name:string)=>{if(!board)return;try{const existing=savedViews.find(v=>v.name===name);const view=await api<(typeof savedViews)[number]>("views.save",{boardId,viewId:existing?.id,expectedVersion:existing?.version,name,definition:{query,columns:columns.map(({id,width,hidden})=>({id,width,hidden}))},idempotencyKey:operationKey()});setViewsRead({boardId,views:[...savedViews.filter(v=>v.id!==view.id),view],at:viewsAt});setLayout(undefined);setParams({savedView:view.id});}catch(e){setError(e instanceof Error?e.message:"View save failed");}};
    if(drawer)return <PreviewingWork.Provider value={!!forMember}><main className="pact-page board-page task-page">{previewBanner}{board?<TaskDetailPage key={drawer} taskId={drawer} board={board} members={members} milestones={milestones} editable={editable} viewer={{actor:`user:${meId}`,admin:role==="admin"}} onClose={()=>setDrawer(undefined)} onUpdated={()=>{if(result){void load();void reviews.load();}}} onOpen={id=>setDrawer(id)} href={taskHref}/>:workspaceError?<p role="alert">{workspaceError}</p>:<ListSkeleton detail/>}</main></PreviewingWork.Provider>;
    // The reviews sit above the filters and the table, so all three appear together and nothing moves down the page later.
    // Changing the query leaves a saved view, but the columns on screen stay as they were.
    const changeQuery=(next:TaskQuery)=>{if(activeView)setLayout({boardId,view:"",columns:columns.map(({id,width,hidden})=>({id,width,hidden}))});setQuery(next);};
    // A saved view brings its own columns, so the table waits for those too.
    const settled=!!board&&addressed&&reviews.settled&&(!activeView||viewsRead?.boardId===boardId||viewsFailed===boardId);
    return <PreviewingWork.Provider value={!!forMember}><main className="pact-page board-page">{previewBanner}<div className="page-heading board-heading is-inline"><div className="page-heading-text">{board?.archived&&<p className="eyebrow">Archived board</p>}<h1>{board?.name??"Tasks"}</h1></div><div className="board-heading-side">{board&&role==="admin"&&<a className="board-gear" href={`/boards/${board.id}/settings`} aria-label={`Settings for ${board.name}`} title="Board settings"><Settings2 size={16}/></a>}{board&&<Popover open={adding} onOpenChange={setAdding}><PopoverTrigger asChild><Button disabled={!editable}><Plus size={15}/>Add task</Button></PopoverTrigger><PopoverContent align="end" className="w-96"><form className="add-task-form" onSubmit={async e=>{e.preventDefault();try{await api("tasks.create",{boardId,schemaVersion:board.schema_version,idempotencyKey:operationKey(),patch:{title,...(newAssignee?{assigneeId:newAssignee}:{})},...notDuplicate(dupes,dupeReason)});setTitle("");setDupes(null);setDupeReason("");setAdding(false);await latestLoad.current();void reviews.load();}catch(e){const held=duplicateMatches(e);if(held){setDupes(held);return;}setError(e instanceof Error?e.message:"Create failed");}}}>{newAssignee&&<p className="muted">Assigned to {newAssignee===meId?"you":previewName}</p>}<label>New task<input autoFocus aria-label="New task title" placeholder="What needs doing?" value={title} required maxLength={300} onChange={e=>{setTitle(e.target.value);setDupes(null);}}/></label>{dupes&&<DuplicatePrompt boardId={boardId} matches={dupes} reason={dupeReason} onReason={setDupeReason}/>}<div className="add-task-actions"><Button type="button" variant="ghost" size="sm" onClick={()=>setAdding(false)}>Cancel</Button><Button size="sm" disabled={!title.trim()||!!dupes&&!dupeReason.trim()}>{dupes?"Create anyway":"Create task"}</Button></div></form></PopoverContent></Popover>}</div></div>
        <p role="alert">{error||workspaceError}</p>{loading&&<LoadingStatus label="Loading tasks..."/>}{!settled&&!(boards&&!boards.length)&&!(error||workspaceError)&&<TableSkeleton/>}{boards&&!boards.length&&<p>No board yet. An administrator can create one in <a href="/settings">Settings</a>.</p>}{board&&settled&&<>
            {editable&&!forMember&&<ReviewQueue key={board.id} board={board} members={members} queue={reviews} href={taskHref} onOpen={setDrawer} onDecided={()=>{void load();void reviews.load();}}/>}
            <BoardFilters previewLabel={previewName?(query.view==="available"?offerLabel:workLabel):undefined}
                onPersonalView={(view,id)=>setParams({...queryToParams({...query,view,archived:false,filters:query.filters.filter(f=>f.field!=="assigneeId")},columnIds),as:id,savedView:null},{history:"push"})}
                columns={columns} milestones={milestones} people={members} meId={meId} query={query} setQuery={changeQuery} setColumns={setColumns} views={savedViews} activeView={activeView} onSelectView={id=>{const view=savedViews.find(v=>v.id===id);if(!view||!board)return;setLayout(undefined);setParams({...queryToParams(view.definition.query,columnIds),savedView:view.id,as:null});}} onSaveView={saveView} canSave={editable} onReload={()=>{void load();void reviews.load();setViewsAsked(n=>n+1);}} onExport={()=>void exportCsv()} loading={loading}/>
            
            {selected.size>0&&<div className="board-toolbar bulk-bar"><span>{selected.size} selected</span><select aria-label="Bulk status" defaultValue="" onChange={async e=>{const statusId=e.target.value;if(!statusId)return;await applyBulk({statusId});}}><option value="">Set status...</option>{board.definition.statuses.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select>{editable&&<BulkAssignee apply={applyBulk}/>}<Button variant="ghost" size="sm" onClick={()=>setSelected(new Set())}>Clear selection</Button></div>}
            <div className="board-table-wrap" id="task-list" role="region" aria-label="Task list" tabIndex={0} aria-busy={loading}><table className="task-table"><thead><tr><th className="select-col"><input type="checkbox" aria-label="Select loaded tasks" checked={rows.length>0&&selected.size===rows.length} onChange={e=>setSelected(new Set(e.target.checked?rows.map(t=>t.id):[]))}/></th>{visibleColumns.map(c=>{const sort=query.sorts.find(s=>s.field===c.id);return <th key={c.id} className={c.id==="title"?"sticky-title":undefined} style={{minWidth:c.width,width:c.width}} aria-sort={c.type==="relation"?undefined:sort?sort.direction==="asc"?"ascending":"descending":"none"}>{c.type==="relation"?<span className="column-label">{c.label}</span>:<Button variant="outline" onClick={()=>changeQuery({...query,sorts:[{field:c.id,direction:sort?.direction==="asc"?"desc":"asc"}]})}>{c.label}<span className="sort-mark" aria-hidden="true">{sort?sort.direction==="asc"?"↑":"↓":""}</span></Button>}</th>;})}</tr></thead><tbody>{loading&&tasks.length===0?<TableSkeletonRows columns={visibleColumns.length+1}/>:null}{[...groups].map(([key,group])=>{const most=room;room=Math.max(0,room-group.rows.length);return <TaskGroup most={most} board={board} onAssigned={()=>{void load();void reviews.load();}} key={key} label={group.label} swatch={group.swatch} rows={group.rows} columns={visibleColumns} collapsed={collapsed.has(key)} toggle={()=>{const next=new Set(collapsed);next.has(key)?next.delete(key):next.add(key);setCollapsed(next);}} selected={selected} select={id=>{const next=new Set(selected);next.has(id)?next.delete(id):next.add(id);setSelected(next);}} editable={editable} save={save} open={setDrawer} href={taskHref} subtasksOf={subtasksOf} offeredKids={offeredKids} toggled={toggled} setToggled={setToggled}/>;})}</tbody></table>{tasks.length===0&&!loading&&!error&&<p className="empty-state">No tasks match this view.</p>}</div><div className="board-toolbar board-foot"><p>{loading&&tasks.length===0?"Loading tasks...":`${rows.length} of ${total} tasks`} · {board.timezone}</p>{result?.key===requestKey&&result.truncated&&<a href={`/tasks?${(()=>{const next=new URLSearchParams(params);next.set("view","available");next.delete("savedView");next.delete("taskId");return next;})()}`}>Show all {result.offerTotal} {previewName?`available to ${previewName}`:"you can take"}</a>}{nextCursor&&<Button variant="outline" disabled={loading} onClick={()=>void load(nextCursor)}>Load more</Button>}</div>
        </>}</main></PreviewingWork.Provider>;
}
/** Rows drawn before the page first appears: more than a tall screen shows. */
const FIRST_ROWS=50;
function TaskGroup({most,board,onAssigned,label,swatch,rows,columns,collapsed,toggle,selected,select,editable,save,open,href,subtasksOf,offeredKids,toggled,setToggled}:{most:number;offeredKids:Set<string>;board:Board;onAssigned:()=>void;label:string;swatch?:Swatch;rows:Task[];columns:Column[];collapsed:boolean;toggle:()=>void;selected:Set<string>;select:(id:string)=>void;editable:boolean;save:(task:Task,column:Column,value:unknown)=>Promise<void>;open:(id?:string)=>void;href:(taskId?:string)=>string;subtasksOf:Map<string,Task[]>;toggled:Map<string,boolean>;setToggled:(next:Map<string,boolean>)=>void}) {
    const stripe=swatch?.bg??"hsl(var(--primary))";
    // A parent's subtasks that match the view sit under it once its chevron is opened. A subtask whose parent this
    // view leaves out is a row of its own and names its parent. The chevron is for subtasks only; the key opens the task.
    // A parent opens on its own when one of its subtasks is on offer, so work you could take is never folded away.
    const isOpen=(task:Task)=>toggled.get(task.id)??(!!task.context||!!subtasksOf.get(task.id)?.some(kid=>offeredKids.has(kid.id)));
    const ordered:{task:Task;nested:boolean}[]=[],outside=new Map<string,number>();
    for(const r of rows){ordered.push({task:r,nested:false});if(!isOpen(r))continue;const kids=subtasksOf.get(r.id)??[];for(const child of kids)ordered.push({task:child,nested:true});const more=(r.subtasks?.total??0)-kids.filter(k=>!k.archived).length;if(more>0)outside.set(r.id,more);}
    const anyKids=rows.some(r=>subtasksOf.get(r.id)?.length);
    const contextValue=(task:Task,c:Column)=>{if(c.id==="decisions"||c.id==="blocks"||c.id==="milestone")return staticCell(task,c)??<span className="muted" aria-hidden="true">—</span>;const value=c.id==="createdAt"?task.created_at:c.id==="decisions"?task.decisions:c.id==="development"?task.development:c.id.startsWith("custom:")?task.data.customValues?.[c.id.slice(7)]:task.data[c.id as keyof TaskData];return c.render?.(value)??c.options?.find(o=>o.id===value)?.label??(display(value)||<span className="muted" aria-hidden="true">—</span>);};
    const link=(taskId:string,label:string,className:string,body:React.ReactNode,title?:string)=><a className={className} href={href(taskId)} aria-label={label} title={title} onClick={e=>{if(plainClick(e)){e.preventDefault();open(taskId);}}}>{body}</a>;
    // Blocked by holds both kinds of wait: the decisions a task is linked to and the tasks on the board it waits on.
    // A task blocker is loud while it is still open, like a blocking decision that is still unsettled.
    function staticCell(task:Task,c:Column):React.ReactNode{
        if(c.id==="decisions"){const waits=task.blockedBy??[],chips=c.render?.(task.decisions);if(!chips&&!waits.length)return null;
            return <span className="decision-cell">{chips}{waits.map(b=><Fragment key={b.id}>{link(b.id,`Open ${b.key}, which this task waits on${b.open?"":" (closed)"}`,`decision-chip${b.open?" is-blocking":""}`,b.key,b.open?"Waiting on this task":"This task is closed and no longer holds work up")}</Fragment>)}</span>;}
        return c.render?.(c.id==="createdAt"?task.created_at:c.id==="milestone"?task.milestone:c.id==="blocks"?task.blocking:c.id==="development"?task.development:task.data[c.id as keyof TaskData]);
    }
    const titleCell=(task:Task,nested:boolean,cell:React.ReactNode)=>{const kids=subtasksOf.get(task.id)?.length??0,unfolded=isOpen(task);return <div className={`title-cell${nested?" is-nested":""}`}>
        {kids>0?<button type="button" className="subtask-toggle" aria-expanded={unfolded} aria-label={`${unfolded?"Hide":"Show"} ${kids} subtask${kids===1?"":"s"} of ${task.task_key}`} onClick={()=>setToggled(new Map(toggled).set(task.id,!unfolded))}>{unfolded?<ChevronDown size={14} aria-hidden="true"/>:<ChevronRight size={14} aria-hidden="true"/>}</button>:nested?<CornerDownRight className="subtask-elbow" size={14} aria-hidden="true"/>:anyKids?<span className="subtask-gutter" aria-hidden="true"/>:null}
        {!nested&&task.data.parentId&&link(task.data.parentId,`Open parent task ${task.parent_key??""}`,"parent-chip",<><CornerLeftUp size={11} aria-hidden="true"/>{task.parent_key??"Parent"}</>,"A subtask whose parent is not in this view. Open the parent")}
        {cell}
        {task.subtasks&&<span className={`subtask-chip${task.subtasks.done===task.subtasks.total?" is-complete":""}`} title={`${task.subtasks.done} of ${task.subtasks.total} subtasks closed`}><span className="subtask-chip-bar" aria-hidden="true"><span style={{width:`${Math.round(100*task.subtasks.done/task.subtasks.total)}%`}}/></span>{task.subtasks.done}/{task.subtasks.total}</span>}
    </div>;};
    return <><tr className="group-row" style={{["--group-color" as string]:stripe}}><td colSpan={columns.length+1}><Button variant="outline" aria-expanded={!collapsed} onClick={toggle}><span className="group-caret" aria-hidden="true">{collapsed?"▸":"▾"}</span><span className="group-dot" aria-hidden="true"/><span className="group-name">{label}</span><span className="group-count">{rows.reduce((n,r)=>n+(r.context?0:1)+(subtasksOf.get(r.id)?.length??0),0)}</span></Button></td></tr>{!collapsed&&(most<ordered.length?ordered.slice(0,most):ordered).map(({task,nested},index)=>{const parent=nested&&ordered[index+1]?.nested!==true?task.data.parentId!:"",more=parent?outside.get(parent):undefined;return <Fragment key={task.id}><tr className={`${selected.has(task.id)?"is-selected":""}${nested?" is-subtask":""}${task.context?" is-context":""}`} style={{["--group-color" as string]:stripe}} title={task.context?"Not in this view: shown because subtasks under it are":undefined}><td className="select-col">{task.context?null:<input aria-label={`Select ${task.data.title}`} type="checkbox" checked={selected.has(task.id)} onChange={()=>select(task.id)}/>}</td>{columns.map(c=><td key={c.id} data-col={c.id} className={`${c.id==="title"?"sticky-title ":c.id==="key"?"key-col ":""}col-${c.type}${c.colors&&!task.context?" col-pill":""}`}>{c.id==="key"?link(task.id,`Open task ${task.task_key}`,"task-key",task.task_key):c.id==="assigneeId"?<Assignee task={task} board={board} editable={editable&&!task.context} onSaved={onAssigned}/>:task.context?(c.id==="title"?titleCell(task,false,<span className="cell-static context-title">{task.data.title}</span>):<span className="cell-static">{contextValue(task,c)}</span>):(c.type==="creator"||c.type==="readonly"||c.type==="relation")?<span className="cell-static">{staticCell(task,c)??<span className="muted" aria-hidden="true">—</span>}</span>:(c.type==="select"||c.type==="single-select")?<ChoiceCell column={c} disabled={!editable} value={c.id.startsWith("custom:")?task.data.customValues?.[c.id.slice(7)]:task.data[c.id as keyof TaskData]} onSave={v=>save(task,c,v)}/>:c.id==="title"?titleCell(task,nested,<EditableCell column={c} disabled={!editable} value={task.data.title} onSave={v=>save(task,c,v)} idle={start=><>{link(task.id,`Open task ${task.task_key}: ${task.data.title??""}`,"cell-value title-link",task.data.title)}{editable&&<button type="button" className="title-rename" aria-label={`Edit Task: ${task.data.title??""}`} title="Rename" onClick={start}><Pencil size={13} aria-hidden="true"/></button>}</>}/>):<EditableCell column={c} disabled={!editable} value={c.id.startsWith("custom:")?task.data.customValues?.[c.id.slice(7)]:task.data[c.id as keyof TaskData]} onSave={v=>save(task,c,v)}/>}</td>)}</tr>{more&&<tr className="is-subtask subtask-more"><td className="select-col"/><td colSpan={columns.length}>{link(parent,`Open ${task.parent_key??"the parent task"} to see all its subtasks`,"subtask-more-link",`${more} more subtask${more===1?" is":"s are"} outside this view. Open the parent to see all of them.`)}</td></tr>}</Fragment>;})}</>;
}

/** Imported tracker updates start with a provenance line; show it as a source label instead of body text. */
function splitImported(body:string):{source?:{author:string;when:string;reply?:string};text:string}{
    const m=/^(.+?) wrote in Monday on (\S+?)(?: \(reply to post (\d+)\))?:\n\n([\s\S]*)$/.exec(body);
    if(!m)return {text:body};
    const when=Number.isNaN(Date.parse(m[2]))?m[2]:new Date(m[2]).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});
    return {source:{author:m[1],when,reply:m[3]},text:m[4].replace(/\n\nAttachments remain in the Monday archive \(asset IDs [^)]*\)\.$/,"")};
}
/** The person looking at the task: their audit identity and whether they may remove other people's files. */
type Viewer={actor:string;admin:boolean};
/** A review decision in the task history, in the words the reviewer's buttons use. */
const reviewLabel=(event:{data?:unknown},members:Member[],teams:Team[])=>{const review=(event.data as {review?:ReviewRecord}|undefined)?.review;if(!review)return undefined;const statement=reviewStatement(review,id=>{const team=teams.find(t=>"team:"+t.id===id);if(team)return "the "+team.name+" team";const m=members.find(x=>x.id===id);return m?personName(m):"a former member";});return `recorded: ${statement}`;};
/** The file an attach or removal event names, for the task history. */
const fileName=(event:{operation:string;data?:unknown})=>{if(event.operation!=="tasks.attach"&&event.operation!=="tasks.detach")return "";const name=(event.data as {attachment?:{name?:unknown}}|undefined)?.attachment?.name;return typeof name==="string"?name:"";};
/** Files beside the question they belong to. Images show inline; anything else downloads. Uploads and removals go over HTTP with the same session.
 *  The uploader removes their own file; an administrator may remove anyone's with a reason. The server enforces both. */
function AttachmentList({attachments,editable,uploadable=editable,viewer,label,compact,onUpload,onRemove}:{attachments:Attachment[];editable:boolean;uploadable?:boolean;viewer:Viewer;label?:string;compact?:boolean;onUpload:(file:File)=>Promise<void>;onRemove:(attachment:Attachment,reason:string)=>Promise<void>}){
    const [error,setError]=useState(""),[busy,setBusy]=useState(false),[removing,setRemoving]=useState<Attachment>(),[reason,setReason]=useState(""),[removeBusy,setRemoveBusy]=useState(false);
    const own=(a:Attachment)=>a.actor===viewer.actor,removable=(a:Attachment)=>editable&&(own(a)||viewer.admin);
    const remove=async()=>{if(!removing)return;setRemoveBusy(true);setError("");try{await onRemove(removing,own(removing)?"":reason.trim());setRemoving(undefined);setReason("");}catch(e){setError(e instanceof Error?e.message:"Remove failed");}finally{setRemoveBusy(false);}};
    const pick=async(file:File|undefined)=>{if(!file)return;setError("");const type=attachmentType(file.type,file.name);if(file.size>attachmentLimit(type)){setError(attachmentLimitMessage(type));return;}setBusy(true);try{await onUpload(file);}catch(e){setError(e instanceof Error?e.message:"Upload failed");}finally{setBusy(false);}};
    // A removed comment takes no new files, but the files it carried stay removable.
    if(!attachments.length&&!uploadable)return null;
    return <div className={`attachments${compact?" is-compact":""}`}>
        {label&&(attachments.length>0||!compact)&&<h3>{label}</h3>}
        {attachments.length>0&&<ul className="attachment-list">{attachments.map(a=><li key={a.id}>{a.contentType.startsWith("image/")&&a.contentType!=="image/svg+xml"?<a href={a.url} target="_blank" rel="noreferrer"><img src={a.url} alt={a.name} loading="lazy"/></a>:null}<a href={a.url} download={a.name} className="attachment-name"><Paperclip size={12} aria-hidden="true"/>{a.name}</a><span className="attachment-meta"><small className="muted">{a.bytes>1048576?`${(a.bytes/1048576).toFixed(1)} MB`:`${Math.max(1,Math.round(a.bytes/1024))} KB`}</small>{removable(a)&&<Button variant="ghost" size="icon-sm" aria-label={`Remove ${a.name}`} title="Remove file" disabled={removeBusy} onClick={()=>{setRemoving(a);setReason("");setError("");}}><X size={13} aria-hidden="true"/></Button>}</span></li>)}</ul>}
        {removing&&<div className="thread-edit attachment-remove" role="group" aria-label={`Remove ${removing.name}`}><p className="muted">Remove {removing.name}? It will no longer be listed or downloadable here. The task history records who removed it.</p>
            {!own(removing)&&<label>Moderation reason<input value={reason} placeholder="Required when removing someone else's file" onChange={e=>setReason(e.target.value)}/></label>}
            <div className="thread-edit-actions"><Button variant="ghost" size="sm" onClick={()=>{setRemoving(undefined);setReason("");}}>Cancel</Button><Button variant="outline" size="sm" disabled={removeBusy||(!own(removing)&&!reason.trim())} onClick={()=>void remove()}>{removeBusy?"Removing...":"Remove file"}</Button></div></div>}
        {uploadable&&<><label className="attachment-add" title="A ZIP up to 50 MB, or an image, PDF, text, Markdown, CSV or JSON file up to 10 MB"><Paperclip size={13} aria-hidden="true"/><span>{busy?"Uploading...":compact?"Attach a file to this comment":"Attach a file"}</span><input type="file" accept={ATTACHMENT_ACCEPT} disabled={busy} onChange={e=>{void pick(e.target.files?.[0]);e.target.value="";}}/></label>{!compact&&<small className="muted">A ZIP up to 50 MB, or an image, PDF, text, Markdown, CSV or JSON file up to 10 MB.</small>}</>}
        {error&&<p role="alert">{error}</p>}
    </div>;
}
function CommentEditor({comment,who,editable,onSave}:{comment:Comment;who:{label:string;kind:string;person:Member};editable:boolean;onSave:(body:string,deleted:boolean,reason:string)=>Promise<void>}){
    const [mode,setMode]=useState<"read"|"edit"|"remove">("read"),[body,setBody]=useState(comment.body),[reason,setReason]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
    const own=who.person.id&&comment.actor.endsWith(`:${who.person.id}`)||comment.actor===`agent:${who.person.id}`;
    const parsed=splitImported(comment.body);
    const run=async(deleted:boolean)=>{setBusy(true);setError("");try{await onSave(deleted?comment.body:body,deleted,reason);setMode("read");}catch(e){setError(e instanceof Error?e.message:"Save failed");}finally{setBusy(false);}};
    return <article className={`thread-item is-${who.kind}${comment.deleted?" is-deleted":""}`}>
        <div className="thread-meta"><Avatar person={who.person} size={26}/><div className="thread-who"><strong>{who.label}</strong><span><time dateTime={comment.created_at} title={new Date(comment.created_at).toLocaleString()}>{relativeTime(comment.created_at)}</time>{comment.version>1&&" · edited"}</span></div>
            {editable&&!comment.deleted&&mode==="read"&&<DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Comment actions" className="thread-actions"><MoreHorizontal size={15}/></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onSelect={()=>{setBody(comment.body);setMode("edit");}}>Edit comment</DropdownMenuItem><DropdownMenuItem onSelect={()=>setMode("remove")}>Remove comment</DropdownMenuItem></DropdownMenuContent></DropdownMenu>}</div>
        {parsed.source&&<p className="thread-source">Imported from the previous tracker · {parsed.source.author} · {parsed.source.when}{parsed.source.reply?` · reply to post ${parsed.source.reply}`:""}</p>}
        {mode==="read"&&(comment.deleted?<p className="thread-removed">{comment.body}</p>:<div className="thread-body"><MarkdownDoc markdown={parsed.text}/></div>)}
        {mode!=="read"&&<div className="thread-edit">
            {mode==="edit"&&<textarea aria-label="Edit comment text" value={body} onChange={e=>setBody(e.target.value)} rows={6}/>}
            {mode==="remove"&&<p className="muted">Remove this comment? The thread keeps a placeholder and the change is recorded in activity.</p>}
            {!own&&<label>Moderation reason<input value={reason} placeholder="Required when changing someone else's comment" onChange={e=>setReason(e.target.value)}/></label>}
            <div className="thread-edit-actions"><Button variant="ghost" size="sm" onClick={()=>setMode("read")}>Cancel</Button><Button variant="outline" size="sm" disabled={busy} onClick={()=>void run(mode==="remove")}>{mode==="remove"?"Remove comment":"Save comment"}</Button></div>
            <p role="alert">{error}</p>
        </div>}
    </article>;
}

type PendingAction={id:string;task_id:string;application_id:string;state:string;input:{idempotencyKey:string;patch:TaskData};result?:{error?:{message:string}}};
function PendingTaskActions({task,board,editable,onUpdated}:{task:Task;board:Board;editable:boolean;onUpdated:()=>Promise<void>}){
    const [actions,setActions]=useState<PendingAction[]>([]),[error,setError]=useState(""),[busy,setBusy]=useState(false);
    const load=useCallback(async()=>{const items=await api<PendingAction[]>("context.pending_tasks",{boardId:board.id});setActions(items.filter(item=>item.task_id===task.id));},[board.id,task.id]);
    useEffect(()=>{void load().catch(e=>setError(e.message));},[load,task.version]);
    const describe=(value:unknown):string=>value==null?"Clear value":Array.isArray(value)?value.map(describe).join("; "):typeof value==="object"?Object.entries(value).map(([key,item])=>key+": "+describe(item)).join(", "):String(value);
    const labels:Record<string,string>={title:"Title",statusId:"Status",assigneeId:"Assignee",availableTo:"Available to",priorityId:"Priority",type:"Type",dueDate:"Due",startDate:"Start",reviewOn:"Review on",description:"Description",contextLinks:"Approved context",evidenceLinks:"Evidence",externalLinks:"External links",customValues:"Custom fields",checklist:"Checklist"};
    return <section><h3>Decision task actions</h3><p role="alert">{error}</p>{actions.length===0?<p>No decision task actions for your account.</p>:actions.map(action=><article key={action.id}><p>{action.state==="done"?"Applied":action.state==="pending"?"Waiting to apply":action.state.replace(/^\w/,c=>c.toUpperCase())}<details><summary>Technical reference</summary><code>{action.application_id}</code></details></p><dl>{Object.entries(action.input.patch).map(([field,value])=><div key={field}><dt>{labels[field]??field}</dt><dd>{describe(value)}</dd></div>)}</dl>{action.result?.error&&<p>{action.result.error.message}</p>}{action.state!=="done"&&<><p>Review this change against the task above. Applying uses the current task version {task.version} and preserves the approved decision.</p><Button variant="outline" disabled={!editable||busy} onClick={async()=>{setBusy(true);setError("");try{const rebased=await api<PendingAction>("context.rebase_task",{boardId:board.id,actionId:action.id,expectedInputKey:action.input.idempotencyKey,expectedVersion:task.version,schemaVersion:board.schema_version,idempotencyKey:operationKey()});if(rebased.state!=="done"){const result=await api<{state:string;result?:{error?:{message:string}}}>("context.retry_task",{boardId:board.id,actionId:action.id});if(result.state!=="done")setError(result.result?.error?.message??"The task action is still pending");}await onUpdated();await load();}catch(e){setError(e instanceof Error?e.message:"Task action failed");}finally{setBusy(false);}}}>Apply pending task update</Button></>}</article>)}</section>;
}
