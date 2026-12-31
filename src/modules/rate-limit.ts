import { database,fail } from "./db";
import { actorId,type Actor } from "./identity";
import { housekeeping } from "../jobs/housekeeping";
let nextCleanup=0;
/** Requests one actor may make in a minute. The ceiling is per actor, not per session, so a whole
 *  browser suite signed in as one member counts as one caller and needs a higher ceiling than a
 *  person browsing does. Deployments leave PACT_RATE_LIMIT_PER_MINUTE unset and keep 300. */
export function requestCeiling(value:string|undefined){
    const parsed=Number(value);
    return Number.isSafeInteger(parsed)&&parsed>0?parsed:300;
}
export async function rateLimit(actor:Actor,budget:"interactive"|"preview"="interactive"){
    if(Date.now()>=nextCleanup){
        nextCleanup=Date.now()+5*60*1000;
        await housekeeping().catch(()=>console.warn(JSON.stringify({event:"housekeeping.failed"})));
    }
    const window=Math.floor(Date.now()/60000);
    const result=await database().query("INSERT INTO pact.rate_limits(actor,window_id,count) VALUES($1,$2,1) ON CONFLICT(actor,window_id) DO UPDATE SET count=pact.rate_limits.count+1 RETURNING count",[budget==="preview"?`preview:${actorId(actor)}`:actorId(actor),window]);
    const ceiling=budget==="preview"?requestCeiling(process.env.PACT_PREVIEW_RATE_LIMIT_PER_MINUTE??"1200"):requestCeiling(process.env.PACT_RATE_LIMIT_PER_MINUTE);
    if(result.rows[0].count>ceiling)fail("RATE_LIMITED","Request limit reached; retry after one minute");
}
