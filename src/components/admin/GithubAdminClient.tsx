"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { RepositorySettings } from "@/components/pact/RepositorySettings";
import { ListSkeleton } from "@/components/pact/Loading";
import { PageHeader } from "@/components/pact/PageHeader";
import { Field, SettingsSection, SwitchRow } from "@/components/settings/kit";
import { api, operationKey } from "@/components/pact/api";
import { paramOne, useViewParams } from "@/lib/view-params";
import type { Board } from "@/modules/tasks/service";

/** GitHub for the project: the App connection, the repositories this project builds from, and the
 *  optional merge-to-review automation. Repositories belong to the project, so they are not picked
 *  per board. The automation is per board, because it moves a task on one board into review, so that
 *  section keeps its board picker. */
export function GithubAdminClient() {
    const [boards, setBoards] = useState<Board[]>(), [error, setError] = useState(""), [notice, setNotice] = useState("");
    const [params, setParams] = useViewParams();
    useEffect(() => { void api<Board[]>("boards.list").then(setBoards).catch(e => setError(e.message)); }, []);
    const ids = boards?.map(b => b.id) ?? [];
    const boardId = paramOne(params, "boardId", ids, boards?.find(b => !b.archived)?.id ?? ids[0] ?? "");
    const board = boards?.find(b => b.id === boardId);
    const saveMapping = async (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault(); setError(""); setNotice("");
        const f = new FormData(event.currentTarget);
        try { await api("github.configure", { boardId, repository: String(f.get("repository")), repositoryId: String(f.get("repositoryId")), installationId: String(f.get("installationId")), fromStatus: String(f.get("fromStatus")), toStatus: String(f.get("toStatus")), enabled: f.get("enabled") === "on", idempotencyKey: operationKey() }); setNotice("Saved."); }
        catch (e) { setError(e instanceof Error ? e.message : "Save failed"); }
    };
    return <main className="pact-page settings-page">
        <PageHeader title="GitHub" lede="Connect the repositories this project builds from, so pull requests show up on the tasks they work on. GitHub decides what merges; PACT decides what is done." />
        {error && <p role="alert">{error}</p>}
        <RepositorySettings />
        {!boards && !error && <ListSkeleton rows={1} />}
        {board && <SettingsSection title="Move a task to review on merge" description="Optional, one board at a time. When a pull request merges, the task it drives moves to review. It never marks a task done.">
            <form aria-label="Merge to review" onSubmit={saveMapping}>
                {boards && boards.length > 1 && <Field label="Board"><select value={boardId} onChange={e => setParams({ boardId: e.target.value })}>{boards.map(b => <option key={b.id} value={b.id}>{b.name}{b.archived ? " (archived)" : ""}</option>)}</select></Field>}
                <Field label="Repository"><input name="repository" required placeholder="owner/repository" /></Field>
                <div className="field-pair"><Field label="Repository ID" hint="A number, from GitHub."><input name="repositoryId" required inputMode="numeric" pattern="[0-9]+" /></Field><Field label="Installation ID" hint="A number, from the App's settings."><input name="installationId" required inputMode="numeric" pattern="[0-9]+" /></Field></div>
                <div className="field-pair"><Field label="From"><select name="fromStatus">{board.definition.statuses.filter(s => s.category === "active").map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select></Field><Field label="To"><select name="toStatus">{board.definition.statuses.filter(s => s.category === "review").map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select></Field></div>
                <SwitchRow name="enabled" label="Turn this on" />
                <div className="set-actions"><Button>Save</Button>{notice && <span role="status">{notice}</span>}</div>
            </form>
        </SettingsSection>}
    </main>;
}
