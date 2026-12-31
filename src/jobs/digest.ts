import { Temporal } from "@js-temporal/polyfill";
import { transaction,id } from "../modules/db";
import { queueEmail } from "../modules/notifications/preferences";
const digestTime=Temporal.PlainTime.from("08:00");
export async function dailyDigest(now=Temporal.Now.instant()){
    if(process.env.PACT_JOBS_ENABLED!=="true")return {disabled:true};
    return transaction(async tx=>{
        const boards=(await tx.query("SELECT * FROM pact.boards WHERE NOT archived ORDER BY id")).rows;
        let generated=0;
        for(const board of boards){
            const localNow=now.toZonedDateTimeISO(board.timezone);
            if(Temporal.PlainTime.compare(localNow.toPlainTime(),digestTime)<0)continue;
            const today=localNow.toPlainDate().toString();
            const terminal=board.definition.statuses.filter((s:{category:string})=>["done","canceled"].includes(s.category)).map((s:{id:string})=>s.id);
            const users=(await tx.query(`SELECT t.assignee_id id,count(*)::int n FROM pact.tasks t
                JOIN users u ON u.id::text=t.assignee_id AND NOT COALESCE(u.disabled,false)
                WHERE t.board_id=$1 AND NOT t.archived AND NOT(t.status_id=ANY($2::text[]))
                    AND (t.due_date<=$3 OR t.data->>'reviewOn'<=$3)
                GROUP BY t.assignee_id ORDER BY t.assignee_id`,[board.id,terminal,today])).rows;
            for(const user of users){
                const count=user.n;
                const notificationId=id();
                const inserted=await tx.query("INSERT INTO pact.digests(board_id,user_id,local_date,notification_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING notification_id",[board.id,user.id,today,notificationId]);
                if(!inserted.rowCount)continue;
                await tx.query("INSERT INTO pact.notifications(id,event_id,user_id,data,category) VALUES($1,$1,$2,$3,'digest')",[notificationId,user.id,JSON.stringify({title:`${count} ${count===1?"task":"tasks"} due or scheduled for review`,operation:"daily-digest",boardId:board.id,localDate:today})]);generated++;
                await queueEmail(tx,notificationId,user.id,"digest");
            }
        }
        return {generated};
    });
}
