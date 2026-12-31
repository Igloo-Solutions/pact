import { transaction } from '../db';
import type { Actor } from '../identity';
import { event } from '../tasks/service';

/** Automatic links are written by the synchronization itself, never in the name of the member who connected GitHub. */
export const GITHUB_LINKS_SERVICE='github-links';
const MAX_KEYS=20;
/** Half of what a task holds, so links nobody asked for never use up the places people need. */
const MAX_LINKS=50;

/** Task keys a pull request names in its title or branch: BOARD-12, in any case, as a whole word. A bare number is not a
 *  key, because nothing says which board it belongs to, and neither is the start of a version such as release-1.4. */
export function taskKeysIn(...texts:(string|null|undefined)[]):string[]{
    const keys=new Set<string>();
    for(const text of texts)for(const match of (text??'').matchAll(/(?<![A-Za-z0-9])([A-Za-z0-9]{1,24}-[1-9]\d{0,9})(?![A-Za-z0-9]|\.\d)/g))keys.add(match[1].toUpperCase());
    return [...keys].slice(0,MAX_KEYS);
}

/** Link each pull request to the tasks it names. A link somebody already made is left as it is, and one somebody removed
 *  is not made again. Links are evidence only: the task's status, version and people do not change, and nobody is notified. */
export async function linkNamedTasks(repository:{id:string;owner_id:string},named:Map<number,string[]>){
    const keys=[...new Set([...named.values()].flat())];if(!keys.length)return 0;
    const wanted=[...named].flatMap(([number,list])=>list.map(key=>({number,key})));
    // A link that was made before and is gone was removed by somebody. The event that made it is the evidence, because
    // removals recorded before 0.22.0 do not name the pull request.
    // Every missing link in one read, so a pass over pull requests that are all linked already writes nothing.
    const missing=await transaction(async tx=>(await tx.query(`SELECT DISTINCT t.id AS task_id,t.board_id,w.number
        FROM jsonb_to_recordset($2::jsonb) AS w(number int,key text) JOIN pact.tasks t ON t.task_key=w.key JOIN pact.boards b ON b.id=t.board_id
        WHERE NOT t.archived AND NOT b.archived
        AND NOT EXISTS(SELECT 1 FROM pact.development_links l WHERE l.task_id=t.id AND l.repository_id=$1 AND l.number=w.number)
        AND NOT EXISTS(SELECT 1 FROM pact.events e WHERE e.task_id=t.id AND e.operation='tasks.link_external'
            AND e.data->>'repositoryId'=$1::text AND e.data->>'number'=w.number::text)
        ORDER BY w.number,t.id`,[repository.id,JSON.stringify(wanted)])).rows as {task_id:string;board_id:string;number:number}[]);
    const actor:Actor={userId:repository.owner_id,serviceId:GITHUB_LINKS_SERVICE,role:'editor',scopes:[],sectionScopes:[]};
    let linked=0;
    // One short transaction per link, taking the board first like every other task write.
    for(const row of missing)linked+=await transaction(async tx=>{
        await tx.query('SELECT 1 FROM pact.boards WHERE id=$1 FOR UPDATE',[row.board_id]);
        const inserted=await tx.query(`INSERT INTO pact.development_links(task_id,repository_id,number,relationship,required,linked_by)
            SELECT t.id,r.id,$3,'implements',false,$4 FROM pact.tasks t JOIN pact.repositories r ON r.id=$2 AND r.enabled
            WHERE t.id=$1 AND NOT t.archived AND (SELECT count(*) FROM pact.development_links l WHERE l.task_id=t.id)<$5
            ON CONFLICT(task_id,repository_id,number) DO NOTHING`,[row.task_id,repository.id,row.number,`service:${GITHUB_LINKS_SERVICE}`,MAX_LINKS]);
        if(!inserted.rowCount)return 0;
        await event(tx,actor,row.board_id,row.task_id,'tasks.link_external',{repositoryId:repository.id,number:row.number,removed:false,relationship:'implements',required:false,automatic:true});
        return 1;
    });
    return linked;
}
