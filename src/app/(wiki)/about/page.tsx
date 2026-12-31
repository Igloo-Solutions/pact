import Link from "next/link";
import { WikiShell } from "@/components/WikiShell";
import { runningBuild } from "@/modules/releases/build";
export default async function AboutPage() {
    const build = runningBuild();
    return (
        <WikiShell currentPath="/about">
            <main className="page about-page">
                <h1>About PACT</h1>
                <p className="lede">
                    PACT is one private workspace for a single project: what the project knows, what it
                    has agreed, what it is doing, and what it is building. People work in the browser and
                    agents work through MCP — on the same data, under the same permissions.
                </p>

                <section aria-labelledby="about-version">
                    <h2 id="about-version">Version</h2>
                    <p>
                        This workspace is running PACT version <strong>{build.version}</strong>
                        {build.commit && <>, build <code>{build.commit}</code></>}. Read what changed in
                        each version in the <Link href="/changelog">changelog</Link>.
                    </p>
                </section>

                <section>
                    <h2>How a file becomes knowledge</h2>
                    <ol className="about-chain">
                        <li>
                            <strong>You add a file.</strong>
                            <span>
                                A transcript, a specification, a PDF, a chat log. PACT keeps the whole text as
                                a <Link href="/sources">Source</Link>, together with where it came from and how it
                                was converted. A source is never edited and never approved. It is evidence, not agreement.
                            </span>
                        </li>
                        <li>
                            <strong>Intake reads it against the wiki.</strong>
                            <span>
                                Before anything is written down as knowledge, PACT checks what the wiki already
                                covers. What is genuinely new becomes one or more documents. What restates
                                something already written becomes a proposed change to that document instead, so
                                the same fact never ends up in two places saying two things.
                            </span>
                        </li>
                        <li>
                            <strong>It is broken into documents.</strong>
                            <span>
                                A <Link href="/knowledge">document</Link> is one subject at whatever size that
                                subject is — not one document per file. A long source often becomes several
                                documents, and several sources often feed one. Each document names the sources
                                behind it, so you can always get back to the evidence.
                            </span>
                        </li>
                        <li>
                            <strong>Each document carries its history.</strong>
                            <span>
                                The version shown first is what the project has agreed today. Every earlier
                                version is kept and listed, and a document can be archived without any version
                                being deleted.
                            </span>
                        </li>
                    </ol>
                </section>

                <section>
                    <h2>Nothing changes quietly</h2>
                    <p>
                        Changing a document&apos;s wording opens a <Link href="/decisions">decision</Link>: the
                        wording as it stands, the wording proposed, the reason it was raised, and the named
                        people who have to agree. Every decision has a key you can say out loud in a meeting,
                        and a column saying what work it is holding up.
                    </p>
                    <div className="card-grid">
                        <article className="card">
                            <strong>People decide</strong>
                            <small>
                                An agent can gather the evidence and propose the wording. Only a person can
                                approve it, and a conflict needs every named approver, with at least two
                                distinct people agreeing to the same revision.
                            </small>
                        </article>
                        <article className="card">
                            <strong>Approvals expire with the wording</strong>
                            <small>
                                If the proposed text moves after someone approved it, that approval no longer
                                counts. Nobody is recorded as having agreed to words they never read.
                            </small>
                        </article>
                        <article className="card">
                            <strong>The record survives the decision</strong>
                            <small>
                                What was agreed becomes the document&apos;s new current version, and the decision
                                stays as the record of who agreed to what, and why it was asked.
                            </small>
                        </article>
                    </div>
                </section>

                <section>
                    <h2>Work that says what it is waiting for</h2>
                    <p>
                        <Link href="/tasks">Tasks</Link> live on boards with typed fields, saved views, comments
                        and one level of subtasks. What makes them PACT tasks is what they are connected to.
                    </p>
                    <ul className="about-points">
                        <li>A task lists the decisions blocking it and links straight to them. Every board has a <em>Waiting on decision</em> status for work that cannot move until the wiki says something.</li>
                        <li>Opening a task gives you its context briefing: the documents it depends on, whether a newer version of any of them exists, and any review still unresolved.</li>
                        <li>An assignee can be a person or an agent. Handing off is changing the assignee and saying what was done and what remains.</li>
                    </ul>
                </section>

                <section>
                    <h2>Prototypes people can open</h2>
                    <p>
                        A <Link href="/pocs">POC</Link> is a whole front-end project, not a screenshot. Check it
                        out as a complete ZIP, edit it with your own tools or your own agent, then check a new
                        version back in. PACT stores and serves those files exactly as uploaded — it never edits
                        them, never adds to them, and never runs their build.
                    </p>
                    <p>
                        Every version is kept, and a wiki document can embed one page of a specific pinned
                        version. The words and the thing they describe stay together, and neither moves under
                        the other.
                    </p>
                </section>

                <section>
                    <h2>Agents work here, not around it</h2>
                    <p>
                        An agent gets its own identity, handle and inbox, separate from the key it
                        authenticates with, so it survives key rotation. It reads and writes through the same
                        operations, permissions, validation and version checks as the browser.
                    </p>
                    <ul className="about-points">
                        <li>Conversation between people and agents happens as task comments, not in a side channel nobody can search later.</li>
                        <li>An agent catches up from the commit-ordered feed, so it never skips or repeats work.</li>
                        <li>Agents are assignable, mentionable and accountable — and never approvers.</li>
                    </ul>
                </section>

                <section>
                    <h2>How it all connects</h2>
                    <ul className="about-points">
                        <li>A <strong>document</strong> points back to the sources it was built from.</li>
                        <li>A <strong>decision</strong> points at the document it changes and the tasks it is holding up.</li>
                        <li>A <strong>task</strong> points at the documents it depends on, the decisions blocking it and the POC it is building.</li>
                        <li><strong><Link href="/activity">Activity</Link></strong> carries every one of those moves in commit order, people and agents alike, so &quot;when did this change, and who changed it&quot; is always answerable.</li>
                    </ul>
                </section>

                <section>
                    <h2>One project, one deployment</h2>
                    <p>
                        Each project runs its own PACT: its own database, its own private file storage, its own
                        members. Login is required for everything, not just for pages — data, API and file paths
                        are closed the same way. Nothing here is shared with another project, and instance
                        details live in configuration rather than in the platform code.
                    </p>
                </section>

            </main>
        </WikiShell>
    );
}
