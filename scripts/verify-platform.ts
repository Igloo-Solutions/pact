import { database } from "../src/modules/db";
const db=database();
try {
    const violations:Record<string,number>={};
    const checks:Record<string,string>={
        recordRevision:"SELECT count(*)::int n FROM pact.records r WHERE r.revision>0 AND NOT EXISTS(SELECT 1 FROM pact.record_revisions v WHERE v.record_id=r.id AND v.revision=r.revision)",
        approvalReceipt:"SELECT count(*)::int n FROM pact.record_revisions v WHERE classification='approved' AND NOT EXISTS(SELECT 1 FROM pact.applications a WHERE a.id=v.receipt_id AND a.record_id=v.record_id AND a.revision=v.revision)",
        missingOutbox:"SELECT count(*)::int n FROM pact.events e WHERE NOT EXISTS(SELECT 1 FROM pact.outbox o WHERE o.id=e.id)",
        taskPin:"SELECT count(*)::int n FROM pact.tasks t CROSS JOIN LATERAL jsonb_array_elements(COALESCE(t.data->'contextLinks','[]')) p WHERE NOT EXISTS(SELECT 1 FROM pact.record_revisions v WHERE v.record_id::text=p->>'recordId' AND v.revision::text=p->>'revision' AND v.classification='approved')",
    };
    for(const [name,sql] of Object.entries(checks))violations[name]=(await db.query(sql)).rows[0].n;
    const tables=(await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='pact' ORDER BY table_name")).rows;
    const counts:Record<string,number>={};
    for(const {table_name} of tables){if(!/^[a-z_]+$/.test(table_name))throw new Error("Unexpected table name");counts[table_name]=(await db.query(`SELECT count(*)::int n FROM pact.${table_name}`)).rows[0].n;}
    console.log(JSON.stringify({counts,violations},null,2));
    if(Object.values(violations).some(Boolean))process.exitCode=1;
}finally{await db.end();}
