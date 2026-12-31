"use client";

import type { ConnectingApp, UsageEvent as StoredEvent } from "@/modules/credentials/store";
import { ago, when } from "./shared";

export type UsageEvent = StoredEvent & { keyName: string };
export type UsageReport = { apps: ConnectingApp[]; events: UsageEvent[]; summary: { total: number; last24Hours: number; errorsLast24Hours: number } };

export function McpUsage({ usage }: { usage: UsageReport }) {
    const { summary, apps, events } = usage;
    return <section aria-label="Usage">
        <dl className="count-strip">
            <div><dt>Calls in the last 24 hours</dt><dd>{summary.last24Hours.toLocaleString("en-US")}</dd></div>
            <div className={summary.errorsLast24Hours ? "is-bad" : undefined}><dt>Failed in the last 24 hours</dt><dd>{summary.errorsLast24Hours.toLocaleString("en-US")}</dd></div>
            <div><dt>Calls since the start</dt><dd>{summary.total.toLocaleString("en-US")}</dd></div>
        </dl>
        {!events.length ? <div className="empty-panel"><strong>No calls yet</strong><p>Every call an agent makes shows here with the key it used.</p></div> : <>
            <h2 className="list-title">Latest calls</h2>
            <div className="table-scroll"><table className="plain-table is-stacking">
                <thead><tr><th>When</th><th>Key</th><th>Call</th><th>Result</th><th>Client</th><th className="is-number">Time taken</th></tr></thead>
                <tbody>{events.map(event => <tr key={event.id}>
                    <td data-label="When" title={when(event.createdAt)}>{ago(event.createdAt)}</td><td data-label="Key"><strong title={event.keyId}>{event.keyName}</strong></td><td data-label="Call"><code>{event.toolName ?? event.rpcMethod}</code></td>
                    <td data-label="Result">{event.outcome === "error" ? <span className="state-tag is-bad">Failed{event.statusCode >= 400 ? `, ${event.statusCode}` : ""}</span> : "OK"}</td>
                    <td data-label="Client">{event.clientName ? [event.clientName, event.clientVersion].filter(Boolean).join(" ") : event.userAgent || "Unknown"}</td><td data-label="Time taken" className="is-number">{event.durationMs.toLocaleString("en-US")} ms</td>
                </tr>)}</tbody>
            </table></div></>}
        {apps.length > 0 && <>
            <h2 className="list-title">Apps that have connected</h2>
            <div className="table-scroll"><table className="plain-table is-stacking">
                <thead><tr><th>App</th><th>Protocol</th><th>Shows PACT screens</th><th>Last connected</th></tr></thead>
                <tbody>{apps.map(app => <tr key={JSON.stringify(app)}><td data-label="App"><strong>{app.name}</strong> {app.version}</td><td data-label="Protocol">{app.protocol ?? "Not stated"}</td><td data-label="Shows PACT screens">{app.ui ? "Yes" : "No"}</td><td data-label="Last connected" title={when(app.lastSeen)}>{ago(app.lastSeen)}</td></tr>)}</tbody>
            </table></div></>}
    </section>;
}
