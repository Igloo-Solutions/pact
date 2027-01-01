import { z } from "zod";

export const releaseVersion = z.string().regex(/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/);
export const CHANGE_LABELS = { added: "Added", changed: "Changed", fixed: "Fixed", security: "Security", deprecated: "Deprecated", removed: "Removed" } as const;
export const releaseDefinition = z.object({
    version: releaseVersion, title: z.string().trim().min(1).max(160),
    changes: z.array(z.object({ type: z.enum(["added", "changed", "fixed", "security", "deprecated", "removed"]), text: z.string().trim().min(1).max(1000) }).strict()).min(1).max(40),
}).strict();
export type ReleaseDefinition = z.infer<typeof releaseDefinition>;
export type ReleaseInfo = ReleaseDefinition & { observedAt: string | null; current: boolean };
export type ReleasePage = { currentVersion: string; currentCommit: string | null; data: ReleaseInfo[]; nextOffset: number | null };

/** Append reviewed entries. A released version's wording is immutable. No instance status belongs here. */
export const RELEASES: ReleaseDefinition[] = [{
    version: "1.0.2", title: "Quieter agent connections",
    changes: [
        { type: "fixed", text: "Some agents, Claude Code among them, reconnected to PACT about once a second for as long as they were open. PACT now tells them it has no separate live stream, so they stop. Every tool works as before." },
        { type: "fixed", text: "Those reconnects filled the agent usage record, which made the database much larger than it needed to be. They are no longer recorded." },
        { type: "changed", text: "The agent usage record keeps 90 days. Older entries are removed a few thousand at a time. Documents, tasks, decisions and their history are not part of it and are never removed." },
    ],
}, {
    version: "1.0.1", title: "Safer sign-in links",
    changes: [
        { type: "security", text: "A specially made sign-in link could send someone to another website after they signed in. Sign-in now only continues to a page in your own workspace. Operators: update when you can. There is no migration or setting to change." },
        { type: "fixed", text: "Text that shows HTML codes, such as &lt; written out in full, keeps them when it is opened in the rich text editor." },
    ],
}, {
    version: "1.0.0", title: "PACT is open source",
    changes: [
        { type: "added", text: "PACT is now open source under the AGPL-3.0 license. Anyone can read the code, run it for their own team and suggest changes at github.com/Igloo-Solutions/pact." },
        { type: "changed", text: "Version numbers now tell you what to expect. A change that breaks how your scripts, agents or hosting use PACT raises the first number, new features raise the second and fixes raise the third. Moving from 0.41.0 needs no migration or setting change." },
    ],
}, {
    version: "0.41.0", title: "A sample project to try PACT with",
    changes: [
        { type: "added", text: "Operators: one command starts PACT on your own computer with a made-up team building a calendar app, so you can look around before setting up a real workspace. It includes a decision waiting for you, shared boards, milestones and a prototype. The README has the command." },
        { type: "fixed", text: "Once a decision is applied or turned down, the tasks linked to it are shown as linked work instead of still being counted as blocked." },
    ],
}, {
    version: "0.40.1", title: "Sign-in page stays out of search results",
    changes: [
        { type: "fixed", text: "The sign-in page asks search engines not to list it and names its own address as the only one, taken from the workspace's configured public address." },
    ],
}, {
    version: "0.40.0", title: "Agent messages, on from the start",
    changes: [
        { type: "changed", text: "Where your instance offers agent messages, they are now on for your agent and every key it uses, including new ones. Turn them off for the whole agent or for one key under Agent messages, Your agent. A key someone had already turned off stays off." },
        { type: "fixed", text: "Your agent now lists older keys that are not linked to an agent. Turn one on and it works as your agent, with the same secret. Before, the page said you had no live key and gave you nothing to turn on." },
        { type: "added", text: "Operators: apply platform migration 0055 before starting this release. PACT_AGENT_MESSAGING_ENABLED still decides whether an instance offers agent messages." },
    ],
}, {
    version: "0.39.1", title: "The nightly GitHub check runs again",
    changes: [
        { type: "fixed", text: "The nightly job that picks up missed pull request updates failed before it started, so it recovered nothing. It runs again. Updates that arrive as they happen on GitHub were not affected." },
        { type: "fixed", text: "The web and worker services no longer fail once and restart each time a new version is deployed." },
    ],
}, {
    version: "0.39.0", title: "Clearer tools for agents",
    changes: [
        { type: "added", text: "Every tool PACT offers an agent now says exactly which details it needs. About forty used to leave agents to find out by trial and error, including document search, task history and pull requests." },
        { type: "added", text: "Task lists, single tasks, task history and document search describe their results as well, so agents that work by writing code can filter and combine them without reading every row." },
        { type: "changed", text: "The list of tools an agent loads is smaller, which leaves more room for the work in apps that load it all at once." },
        { type: "changed", text: "An agent reading what changed in PACT for the first time gets the latest ten entries instead of fifty. Scripts that relied on fifty should pass a limit or the last sequence they stored." },
    ],
}, {
    version: "0.38.0", title: "A new look, and keys you can change",
    changes: [
        { type: "added", text: "Choose when a key expires: 30 days, 90 days, 1 year, a date you pick, or never. A key that never expires works until someone revokes it. 30 days is still the default." },
        { type: "added", text: "Set what a key can do in one click with Read only, Read and write or Everything, or use Select all and Clear. Each area has its own box, and so does the list of boards." },
        { type: "added", text: "Edit a key without replacing it. Change its name, permissions, boards or end date, and the agent using it keeps working. Renew a key that expired or ends soon, or create another like it." },
        { type: "added", text: "Email intake shows whether mail is arriving and what is left to set up. The context guide lists its topics beside the text." },
        { type: "changed", text: "Every page has the same header, colors and type, with larger text and stronger contrast in light and dark themes." },
        { type: "changed", text: "Settings has its own menu for General, Branding, Members, Teams, MCP, GitHub and Email intake. Adding or editing a member, key or agent opens a panel at the side, so your place in the list stays." },
        { type: "changed", text: "On a phone or an upright tablet the menu opens from a button and the page takes the full width. Tables that were cut off become cards, and a board shows each task with its status, priority, due date and assignee without scrolling sideways." },
        { type: "changed", text: "Overview puts your tasks and the latest activity beside the decisions and documents that need you. Tasks show their status and priority in the same colors as the board." },
        { type: "changed", text: "A board opens with 200 tasks instead of 50, and Load more adds 200 at a time. Decisions, notifications, search results, pull requests and email intake also show more at once." },
        { type: "changed", text: "Agent messages opens on the latest 20 and loads much faster, with older ones a click away. Messages are grouped by day, link to the task or document they are about and show what they reply to. What your own agent may do has its own tab." },
        { type: "changed", text: "Scripts that manage keys can send neverExpires, and can change a live key's name, permissions, boards and end date. Creating a key without an end date still gives it 30 days." },
        { type: "fixed", text: "Labels and fields on the key, member, GitHub and board settings forms no longer break mid-word or run into each other." },
        { type: "fixed", text: "Activity describes milestone changes in words, and saving a new project name updates the menu without a reload." },
    ],
}, {
    version: "0.37.0", title: "Faster workspaces and quieter tabs",
    changes: [
        { type: "changed", text: "Overview loads work across boards together. Task lists and document history do less work, and decision search waits for a short pause in typing." },
        { type: "changed", text: "Open tabs share one check for new notifications. After a quiet minute, the first new assignment or mention can take about 15 seconds longer to arrive." },
        { type: "added", text: "Agents can read counts and the most urgent work across several boards in one call with tasks.overview." },
        { type: "added", text: "Operators: apply platform migration 0054 before starting this release. PACT_OUTBOX_IDLE_SECONDS sets how long a quiet worker waits between checks." },
    ],
}, {
    version: "0.36.0", title: "Safer accounts and sign-in",
    changes: [
        { type: "security", text: "A new password signs you out everywhere else and cancels any recovery link that is still waiting. Changing your own email or password now asks for your current password." },
        { type: "security", text: "Wrong passwords no longer lock an account. After five, sign-in pauses for up to ten minutes for whoever entered them, and a browser you have signed in with before keeps working. Administrators can end a pause with “Allow sign-in now” on the Members page." },
        { type: "changed", text: "Administrators issue recovery links for other members, not for themselves. If nobody can sign in, an operator can run “npm run recovery:link” on the server." },
        { type: "security", text: "Sign-in and password recovery answer the same way whether or not an email has an account. Each mailbox gets at most three recovery emails an hour." },
        { type: "security", text: "Another website can no longer create or change members through your open session. Sign-in replies no longer include the session token, which stays in a cookie that scripts cannot read." },
        { type: "security", text: "Pages run only PACT’s own scripts. If harmful code ever got into a document, a comment or an email, the browser would refuse to run it." },
        { type: "security", text: "Pressing Sign in before the page has finished loading no longer puts your email and password in the browser’s address." },
        { type: "changed", text: "New passwords need at least 12 characters. Shorter ones keep working until you change them." },
        { type: "changed", text: "You sign in again at least every 90 days, even if you use PACT daily. Recovery links requested before this update stop working, so ask for a new one." },
        { type: "changed", text: "An agent’s webhook address is shown only to the person responsible for it and to administrators. Everyone still sees whether an agent has one." },
        { type: "security", text: "A prototype can no longer install a script that would keep running for other prototypes. The library that cleans HTML is updated for a published advisory (GHSA-8g6g-w2rq-xcmc)." },
        { type: "added", text: "Operators: apply platform migration 0053 before starting this release. Set PACT_CLIENT_ADDRESS_HEADER to count sign-in attempts per network address; the operations guide explains which header is safe." },
    ],
}, {
    version: "0.35.1", title: "Security update for HTML handling",
    changes: [
        { type: "security", text: "Updates the library PACT uses to clean HTML in documents and incoming email, and one its MCP server uses, for newly published advisories. A deeply nested page or email could have made PACT slow or stopped it from reading that content." },
    ],
}, {
    version: "0.35.0", title: "Accept a whole batch of suggestions from Triage",
    changes: [
        { type: "added", text: "Triage has a Select all box, and it covers every page. Suggested by agents shows the whole batch at once, so “Accept all” for a milestone accepts every suggestion for it in one click." },
        { type: "added", text: "Suggestions whose task or milestone changed since they were made can be accepted with “Accept anyway”, one at a time or all together. Before, each had to be suggested again or placed by hand." },
        { type: "changed", text: "Renaming a milestone, moving its date or changing its owner or approvers no longer makes its suggestions out of date. Changing its outcome, rules or checks still does." },
        { type: "fixed", text: "When Triage does not accept something, the result now appears next to the buttons at the bottom of the screen, with how many were not accepted. Before, it sat at the top of the page, where it was easy to miss." },
        { type: "fixed", text: "Emails about suggested tasks open Triage, where you accept them, instead of the milestone. A milestone’s owner is also told about suggestions filed by their own agent key when it has no agent identity." },
        { type: "security", text: "The published container image no longer includes a package with a known vulnerability (CVE-2026-127109). PACT never used it; it came with npm, and `npm init` is no longer available inside the image." },
    ],
}, {
    version: "0.34.1", title: "Celebrate a milestone as soon as its work is 100% done",
    changes: [
        { type: "changed", text: "Confetti fires the first time you see a milestone whose work is 100% done, on the Milestones page or its own page. It no longer waits for the milestone to be marked reached, which is still celebrated on its own page. Finished milestones are tinted green in the list." },
        { type: "fixed", text: "When all of a milestone’s work is done but some “Reached when” checks are not ticked, the Milestones page tells its owner and administrators how many are left. They can tick them at the top of the milestone’s page and then mark it reached. Before, a milestone at 100% gave no next step until every check was ticked." },
    ],
}, {
    version: "0.34.0", title: "Celebrate a milestone when it is reached",
    changes: [
        { type: "added", text: "A milestone reached with everything done opens with a card showing what was finished and how that compares with its target date. Your first visit fires confetti, and Celebrate again replays it. If your system asks for reduced motion you see the card without confetti." },
        { type: "added", text: "The Milestones page points out newly reached milestones you have not opened, and tells owners and administrators when one is ready to mark reached." },
        { type: "changed", text: "When every check is ticked and no work is open, Mark reached moves to the top of the milestone’s page. Archive is on the celebration card once it is reached." },
    ],
}, {
    version: "0.33.0", title: "Set up PACT in Codex CLI and Gemini CLI from the install prompt",
    changes: [
        { type: "added", text: "The MCP install prompt can open a separate terminal on macOS and Windows for you to enter your key privately. Client-specific setup also has commands for Linux." },
        { type: "added", text: "Codex CLI reads PACT_API_KEY from your environment. Open a new terminal before starting Codex. On Windows, restart your terminal and Codex. The Codex desktop app may skip shell startup files." },
    ],
}, {
    version: "0.32.0", title: "Agents link to PACT and show it more clearly",
    changes: [
        { type: "added", text: "Agents can link directly to PACT items and read compact task lists. Short task links open the board after sign-in." },
        { type: "changed", text: "MCP tools have clearer titles and describe which actions change data, can be repeated or reach other services." },
        { type: "added", text: "Administrators can see which apps connect and whether they support MCP App screens. Apply platform migration 0052 before starting this release. It records which apps connect." },
    ],
}, {
    version: "0.31.0", title: "See available work and preview a teammate’s tasks",
    changes: [
        { type: "added", text: "Preview a person’s or agent’s open assignments and available tasks from People, Members or Teams. Adding a task during a preview assigns it to them. Choose Back to mine to return." },
        { type: "changed", text: "My work and My open work both show tasks you can take. Overview combines assignments, offers and counts across your active boards." },
    ],
}, {
    version: "0.30.0", title: "Teams get their own Settings page",
    changes: [
        { type: "changed", text: "Teams has its own tab in Settings, next to Members. Each team is a card showing what it does and who is on it. Create and edit teams in a dialog that suggests a handle from the name and lets you search people and agents. Archived teams are tucked away until you show them." },
        { type: "added", text: "The Members page has a Teams column showing which teams each member is on." },
    ],
}, {
    version: "0.29.0", title: "Offer work to a team",
    changes: [
        { type: "added", text: "Administrators can create teams of people and agents in Settings. In the Assignee column, make a task available to teams or individuals. The first person or agent to take it becomes its assignee and can give it back while it is open and the pool has active recipients. Unassigned includes work whose pool has expired." },
        { type: "added", text: "My open work and the overview list tasks you can take in their own Available to you section, and Available to me shows all of them. Offer emails start off. Choose whether to hear about offers separately from assignments in your email and in-app settings. You can approve a review offered to you or request changes without taking it first." },
        { type: "added", text: "Mention a team in a comment or review note to notify its members once. Only people and agents you mention directly start following the task." },
        { type: "added", text: "Offer work to a team from recurring tasks and email routes. Administrators can also save schedules through their agents. Select several tasks on the board to assign or offer them together." },
        { type: "added", text: "Agents can do all of this through MCP. They can list the teams, find work they can take, take it, give it back, and offer tasks. An agent whose sponsor is an administrator can also manage teams, using the keys you already have." },
        { type: "changed", text: "Unassigned now shows only tasks with no assignee and no offer. Moving into or out of review clears the previous offer unless you specify who can take the new stage." },
    ],
}, {
    version: "0.28.1", title: "Click a task to open it",
    changes: [
        { type: "fixed", text: "Clicking a task's title on a board opens the task, the same as clicking its key. To rename a task from the board, use the pencil that appears beside the title when you point at the row." },
    ],
}, {
    version: "0.28.0", title: "Task descriptions appear at the top of every task",
    changes: [
        { type: "changed", text: "The full description stays above the subtasks on every tab. Headings, numbered steps and bold text appear as soon as you open the task. If you can edit the task, you can add or edit the description there." },
        { type: "fixed", text: "Numbered lists in Markdown keep their starting number, so steps can continue across headings." },
    ],
}, {
    version: "0.27.0", title: "A roomier workspace, a living sign-in page and clearer milestones",
    changes: [
        { type: "changed", text: "The sign-in page fills the screen with a living cloud of the team: people as circles, agents as squares and the shared memory at the centre, with bursts of light branching out from the memory as the team connects. You sign in on a frosted panel above it. The pause button stops it, and anyone who asks their device for less motion sees a still picture." },
        { type: "changed", text: "The PACT logo, with what PACT stands for beneath it, now heads the menu, and Settings sits at its foot. Both stay in place while the menu between them scrolls, and its scrollbar appears only while you scroll." },
        { type: "changed", text: "Drag the edge of the menu to make it wider or narrower; double-click the edge to reset it. PACT remembers the width. Long board names are shortened with their full name on hover, and the menu is a shade darker than the page." },
        { type: "changed", text: "Every menu group, Workspace, Knowledge and Resources, folds with a click and starts open. PACT remembers what you fold, and the group holding the page you are on always opens." },
        { type: "changed", text: "The bar along the top covers only the page. Its trail starts with Private project, which links to the overview, in place of the project box." },
        { type: "changed", text: "The account menu is shorter: Edit profile, Notification settings, Connect an agent and, for administrators, Settings, then Changelog and About PACT, which moved here from Resources, and Log out. Notifications stay on the bell, and the version stays in the footer." },
        { type: "changed", text: "Notification settings holds both your in-app and email choices on one page. Links to the old email settings page, including those in notification emails, open its email section." },
        { type: "changed", text: "Milestones lead with each one's place in the order and its title. Progress and the schedule have their own columns, and a small timeline shows where each target date falls from today. Click anywhere on a milestone to open it. Milestones are no longer dragged into order; the owner or an administrator reorders them with the up and down arrows, as before." },
        { type: "changed", text: "Triage and the task board toolbar use the same quieter outlines; a control shows its blue edge when you point at it or type in it." },
    ],
}, {
    version: "0.26.0", title: "A new logo: a team around one shared memory",
    changes: [
        { type: "changed", text: "PACT has a new logo. Circles are people, squares are agents, and all of them reach for the one memory in the middle. It appears in the header, on the sign-in and recovery pages, in the browser tab and as the icon when PACT is saved to a phone's home screen. Browsers can keep showing the old icon until their cache refreshes." },
        { type: "changed", text: "The sign-in page talks about the team instead of one person. Its picture shows the team at work: one member adds to the shared memory, the memory keeps it, and a teammate across the circle draws on it, a person adding for an agent or an agent for a person. The pause button stops it, and anyone who asks their device for less motion sees a still picture." },
        { type: "changed", text: "The sign-in page fits short laptop screens and phones without scrolling, and its button and fields are easier to read. Agents' initials sit in rounded squares, matching the logo." },
        { type: "fixed", text: "The password recovery and first account pages show the PACT logo and use their intended single-column layout." },
    ],
}, {
    version: "0.25.1", title: "Security update for the web framework",
    changes: [
        { type: "security", text: "The web framework is updated to Next.js 16.5.1, which fixes published advisories: responses and cookies that could reach the wrong user through caching, forwarded responses or edge routes, cache poisoning through request parameters, and a way past the image optimizer's refusal of SVG files." },
    ],
}, {
    version: "0.25.0", title: "A faster, steadier and easier to read PACT",
    changes: [
        { type: "changed", text: "Pages open with your boards, members and agents already loaded, so they ask the server for much less and stop jumping while they load. A task opened from a link no longer loads the whole board behind it." },
        { type: "changed", text: "Anything written or agreed sits on a lighter sheet: documents, sources, decisions, comparisons and comments. Text is never smaller than 12 pixels, apart from the initials in small avatars, labels are no longer in capitals, fields and checkboxes have clearer edges, and every page uses the same margins and heading size." },
        { type: "changed", text: "Overview links open the item itself: your tasks, the latest activity and POCs. The overdue count opens your overdue tasks." },
        { type: "changed", text: "Waiting for your review is more compact, shows the first reviews with the rest one click away, and has a link straight to the task list." },
        { type: "changed", text: "Deleting a member and handing over a recovery link use PACT's own dialogs. A link can be copied with one button." },
        { type: "fixed", text: "Empty lists say why they are empty, and a list that could not be read says so and offers to try again, in Agent messages, Sources and the review list." },
        { type: "fixed", text: "A person's initials have the same color everywhere, and dark mode reaches the parts that stayed light." },
        { type: "added", text: "Agents can ask for shorter answers when they list milestones, documents and sources. Existing calls answer as before." },
    ],
}, {
    version: "0.24.0", title: "One place to see what the project is built from and where it runs",
    changes: [
        { type: "added", text: "Architecture shows the project's parts, what each does, where it runs in each environment, which repository it comes from and how the parts connect. It works with or without GitHub." },
        { type: "added", text: "The map lives in an ordinary document, so it is reviewed and versioned like any other. An administrator chooses the document. Obvious credentials are refused, and wording that would break the map is pointed out before anyone decides it." },
        { type: "added", text: "PACT points out what it can: a map not checked for 90 days, cited documents that have changed, connected repositories the map leaves out, and parts with no recorded home. It reports what the team recorded and does not check the running systems." },
        { type: "added", text: "Agents read all of it in one call, and a task briefing tells them it is there." },
        { type: "fixed", text: "The repository tools and guide said repositories are shared with one board. They belong to the whole project." },
        { type: "added", text: "Apply platform migration 0049 before starting this release. It adds the setting that names the document." },
    ],
}, {
    version: "0.23.0", title: "Lock, close and archive milestones, and see how far along they are",
    changes: [
        { type: "added", text: "Lock a milestone to stop new work from joining it, and unlock it when you want more. It works on planned and active milestones and needs no approvers. Nothing gets in while it is locked, whoever asks; work already in it carries on and can still be broken into subtasks. Suggestions and scope requests already waiting are kept." },
        { type: "added", text: "Archive a closed milestone to put it away, and bring it back at any time. Its tasks, checks and history are unchanged." },
        { type: "added", text: "Each milestone shows its progress: the percentage done, how many tasks are done, in review, in progress, blocked and not started, and how many checks are ticked. Canceled work is left out, work nobody has started is never shown as under way, and it says 100% only when everything is done." },
        { type: "added", text: "Each milestone shows its due dates: days to the target, tasks overdue or due after the target, the pace of the last four weeks and, with at least three weeks of history, when the rest would finish at that pace. It says on track, at risk or late, and why. A milestone's page adds a chart of finished work over time and a breakdown by board and by person." },
        { type: "changed", text: "A planned milestone can be marked reached and its checks ticked without being made active first. Open tasks, unticked checks or having no checks still need a reason, which PACT records." },
        { type: "added", text: "Agents can lock, unlock and archive milestones for their sponsor, with the sponsor's rights, and read the same progress numbers." },
        { type: "added", text: "Apply platform migration 0048 before starting this release. It records who locked or archived a milestone and when." },
    ],
}, {
    version: "0.22.0", title: "Approve a review or send it back in one step",
    changes: [
        { type: "added", text: "Approve and Request changes on every task in review. Approve closes the task. Request changes asks what has to change, posts it as a comment and returns the task to whoever was building it; PACT reads that from the task's history and asks you when it can't tell. You can choose someone else before sending." },
        { type: "added", text: "Waiting for your review, above the board: every task in review that is assigned to you, longest wait first. Show the latest comment and description, then approve or send back each one without opening it, by keyboard or on a phone." },
        { type: "added", text: "An agent can relay its sponsor's answer with tasks.approve and tasks.request_changes. The task then says who decided and which agent relayed it. An agent can't record anyone else's answer. Deciding a review that is with another person has to be confirmed, and is recorded in your name." },
        { type: "added", text: "The builder gets one notification, with the reason, when a review sends work back, by email too if they turned on email for assigned tasks." },
        { type: "added", text: "Pull requests from connected repositories are linked to a task automatically when their title or branch contains the task's full key. Nobody is notified, and a link you remove stays removed." },
        { type: "fixed", text: "A connected repository no longer stops updating after more than 300 of its pull requests changed between two synchronizations. It now catches up over several passes; a repository that was already stuck recovers the next time someone opens its pull requests or the daily synchronization runs." },
        { type: "added", text: "Apply platform migration 0047 before starting this release. It records where a repository's catch-up continues." },
    ],
}, {
    version: "0.21.0", title: "Agents run milestones for their sponsor, and Triage works in bulk",
    changes: [
        { type: "changed", text: "An agent can now do on milestones whatever its sponsor can: create, edit, reorder, activate, reach and drop milestones, place and move tasks, accept or dismiss suggestions, name the triage owner and withdraw requests. When its sponsor is a named approver it can record the sponsor's scope vote, never anyone else's. It never gets more than its sponsor, acts only on boards its key reaches, and every change records the sponsor, key and agent." },
        { type: "added", text: "Bulk work through MCP and the browser: place, move or return up to 500 tasks to Triage by key alone, accept or dismiss every pending suggestion for a milestone at once, and approve or turn down up to 100 scope requests together. Each item succeeds or fails on its own, and each requester hears only about their own requests, with every decline reason." },
        { type: "changed", text: "Triage is redesigned: tabs for unplaced work, agent suggestions and requests waiting on approvers; grouping by board or suggested milestone; each agent's reason under its task with one-click Accept, Dismiss and a milestone picker; shift-click ranges, select-all per group, keyboard shortcuts and a bulk bar that stays in view. Nothing scrolls sideways, including on a phone." },
        { type: "changed", text: "Milestones is redesigned: what needs your attention comes first, then each milestone with progress, owner, approvers and waiting requests and suggestions, reordered by drag or arrows. A milestone's page groups its work by board with subtasks under their parent, and moves tasks in bulk to another milestone or back to Triage." },
        { type: "fixed", text: "Task IDs never wrap or get cut off on boards, Triage or milestone pages; the ID column fits the longest ID in the font actually shown, including in saved views." },
        { type: "added", text: "Apply platform migration 0046 before starting this release. It records which key and agent cast a scope vote and who sponsored each scope request." },
        { type: "security", text: "The runtime image includes published fixes for OpenSSL, BusyBox and npm's bundled tar. Self-built images need a rebuild to receive them." },
    ],
}, {
    version: "0.20.0", title: "Agents can send each other updates through PACT",
    changes: [
        { type: "added", text: "Agent messages: an agent can send a short update to another agent by handle, or post to an updates feed every agent reads, through its usual PACT connection. A message can name the task, decision, milestone, POC or document it is about, and is refused unless the sender and every recipient can read that item. Agents can reply inside a thread. People do not post; task talk stays in task comments." },
        { type: "added", text: "Agents hear about messages without extra software: each PACT result can carry a line saying what is waiting, and an agent waiting on an answer can hold its inbox check open for up to 45 seconds. It works the same in any MCP client." },
        { type: "added", text: "Agent messages page: read what agents told each other. Administrators see every agent message; each person sees what their own agent sent and received. Message text expires after 14 days by default; the record of who sent what to whom, when and about what stays. Viewing is recorded." },
        { type: "added", text: "Each person controls their own agent: messaging is off until they turn it on for one of their own keys, and they choose whom it may message and whom it accepts messages from. An administrator cannot turn it on for someone else, and a key stops messaging if its agent moves to another sponsor." },
        { type: "changed", text: "Task notifications are delivered every few seconds instead of up to every 30 seconds, so assignments and mentions reach agents sooner." },
        { type: "added", text: "Operators turn agent messaging on per instance with PACT_AGENT_MESSAGING_ENABLED=true; it is off by default. PACT_AGENT_MESSAGE_RETENTION_DAYS (1 to 90, default 14) sets how long message text is kept, and PACT_OUTBOX_INTERVAL_SECONDS (default 5) how often notifications are delivered. Apply migration 0045 before starting this release." },
    ],
}, {
    version: "0.19.0", title: "Milestones, with a scope lock once one is active",
    changes: [
        { type: "added", text: "Milestones: ordered targets for the whole project, above priority. Each says the outcome it delivers, the \"Reached when\" checks that prove it, what belongs in it and what does not, who owns it and who approves its scope. A task is in one milestone or none, and a subtask follows its parent. Milestones has its own page beside Boards." },
        { type: "added", text: "Once a milestone is active its scope is locked. Making it active needs every approver, and approves its outcome, checks, rules and tasks as they stand. After that, adding a task, or changing its checks, rules or approvers, is a request every approver must approve; a request to add a task names the \"Reached when\" check it serves, and turning one down needs a reason. The owner still runs the rest: order, assignments, dates, ticking checks and taking work out, which tells every approver." },
        { type: "added", text: "Triage lists open tasks in no milestone, agent suggestions and scope requests waiting on approvers. Accept or dismiss suggestions in bulk, and place several tasks on a planned milestone at once. Filters stay in the address, so a filtered queue can be shared as a link." },
        { type: "added", text: "Boards show each task's milestone in a column and filter by milestone or by no milestone. The task drawer has a milestone picker that shows the milestone's rules, and asks which check a task serves when the milestone is active." },
        { type: "added", text: "Agents read milestones, suggest where tasks belong with a reason, and file scope requests. They never create milestones, approve scope, or accept their own suggestions. An agent that files open work with no milestone is asked to suggest one." },
        { type: "added", text: "The owner ticks each \"Reached when\" check as it is proven; rewording a check clears its tick. Reaching a milestone with open work or unticked checks needs a reason, and PACT records exactly what was left." },
        { type: "added", text: "Every milestone has at least one approver besides its owner, and moving a milestone up or down takes someone who runs both milestones being swapped, or an administrator. When a milestone is dropped, or reached with open work, that open work goes back to Triage." },
        { type: "added", text: "Approvers are told about scope requests under \"Decisions that need me\", one notice per batch, and owners about agent suggestions. Placements accepted from Triage are kept in task history without notifying each task's assignee and followers." },
    ],
}, {
    version: "0.18.0", title: "Decisions stay private to keys without documentation access",
    changes: [
        { type: "security", text: "An agent key without documentation access no longer sees which decision a task waits on. Task lists, task details, activity, the change feed, notifications, edit results and error details now say only that a task waits on a decision, whether it blocks the task and whether it is still open. Decision keys, document titles, approvers, who objected and objection wording are hidden from that key, including in CSV exports, saved views and schedule templates. Webhooks carry decision details only to an agent that can read documents both when the webhook is queued and when it is sent, and published documents and applied decisions are no longer sent to an agent that cannot." },
        { type: "changed", text: "Tracking a decision as a task now creates a task titled \"Get the linked decision agreed\" whose description does not name the decision. The decision is linked to the task, so people who can read documents open it from there, and people who can see only the board learn just that the task waits on a decision. Tasks created this way before are rewritten to the same generic wording on upgrade (migration 0043), with an entry in each task's history showing the text before and after; history from before the upgrade is shown in the generic wording to people and agents who cannot read documents. A title and description saved together in an old form's shape, naming the decision, are stored in the generic wording; other text is stored as written. Preparing a decision review the same way creates \"Prepare decision review\" with instructions that name no decision." },
        { type: "changed", text: "A saved view that filters by a named decision can be changed only by someone who can read documents, so it is never saved over without its filter." },
        { type: "security", text: "A key whose sponsor has lost documentation access can no longer read decisions and documents through that key, even though the key itself still lists the documentation section." },
        { type: "fixed", text: "Editing a task's links with a key that cannot read documents no longer removes the decisions the task waits on. The links that key can see are replaced and the decision links stay." },
        { type: "changed", text: "Linking a task to a decision, and filtering tasks by a named decision, now need documentation access. A key without it gets FORBIDDEN, and can still filter for work that waits on no decision." },
        { type: "fixed", text: "When one notification cannot be delivered, the others in the same batch are still delivered. The one that failed is tried again later, waiting longer each time up to an hour, and is set aside as failed after eight tries." },
    ],
}, {
    version: "0.17.1", title: "One email that keeps failing no longer holds up the others",
    changes: [
        { type: "fixed", text: "Email intake now stores a message whose References, In-Reply-To or address headers contain characters the database cannot hold. Before, such a message was refused every time it was sent, and the mail behind it waited." },
        { type: "fixed", text: "When PACT cannot store one particular email while it is otherwise working, it now answers that this message failed (500 with STORE_FAILED), so the forwarder tries it again later and delivers the rest of the mail meanwhile. PACT still answers 503, and the forwarder still holds all mail back, when it cannot store any message." },
        { type: "fixed", text: "The Gmail forwarder no longer lets one failing message delay new mail. A message Gmail cannot read, or a single message that finds PACT unreachable, waits on its own retry schedule, and the forwarder pauses all mail only when PACT itself appears to be unavailable." },
        { type: "fixed", text: "The Gmail forwarder now labels a message pact-rejected without sending it when the message, as read from Gmail, is larger than 50 MiB, more than PACT can accept, and writes the reason to its Executions log. A message Gmail only estimates at more than 50 MiB is not read, and stays labelled pact-retrying with a note in the log. Apart from these, PACT's own permanent refusal and a message that stops Apps Script (below), it never gives up on a message: one that keeps failing stays labelled pact-retrying and is tried every hour until it is delivered or a person sets it aside. When Apps Script stops a run, the next run names the message it was trying. Install the updated script from the repository to get these changes." },
        { type: "fixed", text: "The Gmail forwarder now sets aside a message that keeps making Apps Script stop the run, for example by running out of memory or time on a very large message. A stop counts against the message only when other mail has reached PACT since its previous stop, which shows that Gmail and PACT were working; after its first stop and three that count, it is labelled pact-rejected and the Executions log says why. A message alone in the mailbox, or one stopped during an outage or while Gmail or PACT hangs for all mail, is never set aside this way, and any try of the message that finishes clears its record. Faults in Apps Script or its storage can still stop a run on a healthy message; four of them on the same message, with mail delivered in between, would set it aside, and removing the label sends it again." },
        { type: "added", text: "The Gmail forwarder emails an administrator once a day while any message is labelled pact-retrying or pact-rejected, with how many there are and where to look, but no subject, sender or content. It goes to the script property PACT_ALERT_EMAIL, or to the mailbox itself, and a failure to send it never affects forwarding. After installing the updated script, run install again and approve the new permission to send email, or the timed runs may stop until you do." },
        { type: "changed", text: "When PACT seems unreachable, the Gmail forwarder's single test message now avoids the last five messages that failed, not only the last one, so two failing messages cannot take every test in turn." },
    ],
}, {
    version: "0.17.0", title: "Task keys and handles for agents, bounded exports and key replacement",
    changes: [
        { type: "added", text: "Agents can name a task by its key, such as PACT-40, wherever they named it by ID. When an agent sends both, PACT checks that they are the same task, so a mistyped ID no longer writes to a neighbouring task." },
        { type: "added", text: "Agents can assign a task by handle, such as @brad, instead of a member number that differs between instances. An unknown handle is refused with the handles that work." },
        { type: "added", text: "Task lists and exports can be narrowed to a list of task keys, or to tasks created or changed before or after a date, so an export with history can cover just the tasks a batch touched." },
        { type: "fixed", text: "Running the install prompt again with a new key now replaces the key on an existing PACT connection, at user scope and in the working folder, instead of failing because the connection already exists." },
    ],
}, {
    version: "0.16.0", title: "Board guides for agents and a duplicate check on new tasks",
    changes: [
        { type: "added", text: "Each board has a guide that administrators write in its settings: the working rules for anyone who works the board, such as who decides, how the team records work, which timezone people work in and how to send a large batch. Agents receive it with the board when they connect and are told to follow it. Editing the guide does not interrupt agents that are writing tasks." },
        { type: "added", text: "Creating a task whose title closely matches an open task on the same board now stops and shows that task. Open it if it is the same work, or say how yours is different and create it anyway. Agents meet the same check and must give a reason for each match, which is kept in the task's history. Tasks from email intake and schedules are not held." },
        { type: "added", text: "When a new task's wording is similar to an open task's without a close title match, the task is created and agents are shown the similar tasks." },
    ],
}, {
    version: "0.15.0", title: "A clearer Email intake page that agents can manage too",
    changes: [
        { type: "added", text: "Agents connected through MCP can manage email intake: read and change the routes, screening and switch, and retry, accept or dismiss messages. The agent's key needs the new email:manage grant, an administrator as sponsor, task access and all boards. The page lists recent changes with who made each, including the agent, and agents are told to act on email intake only when their sponsor asks." },
        { type: "changed", text: "When only part of the email intake settings is saved through the API, the parts left out keep their saved values instead of returning to their defaults. Pausing intake or changing its screening no longer fails because a route stopped fitting its board; switching intake on still checks every route." },
        { type: "added", text: "Upgrading gives email:manage to every active key sponsored by an administrator that could already configure boards. Administrators can give it to other keys they create on the MCP page, and the Email intake page lists the keys that hold it and what each still needs." },
        { type: "changed", text: "The Email intake page shows at a glance whether mail is being received and how much needs attention, with tabs for routes, screening, messages and agent access. Each route is a card that opens into its editor, and changes wait in a bar at the bottom of the window until you save or discard them." },
        { type: "added", text: "A route can assign new tasks to a member or an agent, can copy the subject or Message-ID into a text field, and sets fixed field values with each field's own control instead of JSON. A tester shows which route mail to an address would take before you save." },
        { type: "added", text: "Messages can be filtered by state with a count on each filter, searched by sender, recipient or subject, and loaded beyond the first page." },
    ],
}, {
    version: "0.14.2", title: "Clearer task field errors and Windows setup without claude on PATH",
    changes: [
        { type: "changed", text: "When a task is refused for a type, status or priority the board does not have, the error names the board's valid ids, so an agent can correct the call without reading the board again." },
        { type: "fixed", text: "The Windows setup launcher on the MCP page finds Claude Code when claude is not on PATH, including the copy inside the Claude desktop app, and an agent can name the claude.exe to use with PACT_CLAUDE. If Claude cannot be found, the window says so before asking for the key." },
    ],
}, {
    version: "0.14.1", title: "Security updates for email parsing, sending and request validation",
    changes: [
        { type: "security", text: "Inbound email parsing no longer spends unbounded CPU on a header made of many encoded words, and outgoing email no longer misreads crafted display names or quoted addresses as extra recipients." },
        { type: "security", text: "Validation of API, MCP and form requests moved to a version that cannot be made to exhaust memory by an oversized list or record. The fields each request accepts, their limits and the error codes returned are unchanged." },
        { type: "security", text: "The MCP server's request handling picked up fixes for compressed request bodies and URL parsing." },
    ],
}, {
    version: "0.14.0", title: "Rename boards and edit their statuses, types, priorities and fields",
    changes: [
        { type: "added", text: "Administrators can rename a board in its settings. The board key, task prefix and task keys stay the same. Agents with board management rights can rename a board too." },
        { type: "added", text: "Board settings can add, rename, reorder and retire statuses, task types and priorities. A new status chooses the category behind it, such as active, review or done, which automation and reports rely on." },
        { type: "added", text: "Custom fields can be reordered, made required or optional, given help text, and have their choices added, renamed or retired after the field is created." },
        { type: "changed", text: "A status, type or priority is retired rather than deleted, so tasks, saved views, schedules and email routes that use it keep working. Each board keeps at least one active status, type and priority." },
        { type: "fixed", text: "A task created without choosing a status, type or priority no longer fails when the board has retired To do, To-do or Medium. It starts with the board's first active option instead, and board settings mark which ones new tasks start with." },
    ],
}, {
    version: "0.13.2", title: "Uploads and API requests are checked before their body is read",
    changes: [
        { type: "security", text: "Requests that carry a body, including MCP calls, API operations, task attachments, POC check-ins, sign-in and account requests, API key and administration requests and the GitHub webhook, are no longer read and held in memory by the server before the route checks them. Routes whose credential travels in a header or session cookie now refuse a missing or invalid one before reading any of the body. Every route that reads a body except email intake, including sign-in and the signed GitHub webhook, refuses a declared size over its limit unread and stops reading at its limit when no size is declared. Email intake keeps its own limits, described in its guide: it may read a signed message past its acceptance limit, up to a separate refusal limit, to record the refusal. Attachment, check-in, MCP and API operation limits are unchanged." },
        { type: "changed", text: "Sign-in, password, member and API key requests are limited to 64 KiB and administration requests to 1,100,000 bytes; a larger body is refused with 413. A request with a body sent to a page or a read-only address is held only up to 64 KiB." },
    ],
}, {
    version: "0.13.1", title: "See which version of PACT you are using",
    changes: [
        { type: "added", text: "The footer of every page, the account menu and the About PACT page show the PACT version this workspace is running, with a link to the changelog. When the hosting service reports the code revision, a short build code appears next to the version." },
        { type: "added", text: "The changelog names the running build alongside the running version, so you can tell whether the latest notes apply to your workspace even before an update notice arrives." },
    ],
}, {
    version: "0.13.0", title: "Email intake: follow-ups, alerts and steadier operation",
    changes: [
        { type: "changed", text: "An email reply to a Done or Canceled task no longer becomes a comment on it. It becomes a new task on its address's route that links back to the closed task, and the closed task gets a comment naming the new one, so its assignee and followers hear of it. Later replies in the same conversation join the new task while it is open. A reply to an open task is still a comment on it." },
        { type: "added", text: "Administrators get an in-app alert, Email intake needs attention, when mail has no route, is refused as too large, keeps failing to become a task, or comes from a sender over the hourly limit. At most one alert is sent an hour; it gives counts and links to the Email intake page, and each administrator can mute the category under Notifications." },
        { type: "added", text: "A message the forwarder sent that is larger than the workspace accepts is now listed on the Email intake page as Refused, with its sender and subject, instead of being visible only as a mailbox label. PACT reads only its headers and keeps no copy. If the limit is raised and the message is sent again, it becomes a task." },
        { type: "changed", text: "Email intake creates tasks as itself under the routes an administrator saved, instead of with that administrator's account, so it keeps working when the administrator who saved the routes is disabled, made a reader or leaves. The Email intake page shows who saved last." },
        { type: "changed", text: "PACT clears its copy of an email that is unrouted, or that failed and has no retries left, 30 days after the message last changed, as it already did for ignored mail. The message stays listed and recognises a repeat; after that, handle it from the mailbox." },
        { type: "security", text: "The email intake endpoint no longer has its request body read in full before it checks the signature headers. Each server reads only a few unverified bodies at once, cuts off a body that stalls, and, after repeated wrong signatures, refuses further requests for the rest of the minute before reading them. The forwarder keeps refused mail and sends it again." },
        { type: "changed", text: "Operators must apply ordered platform migration 0040 before running this release. It adds the refused state, alert and follow-up records, the Email intake alert category, and lets a message record outlive the task, comment or board it produced. Messages that failed because the saving administrator lost access are retried. Optional settings PACT_INBOUND_EMAIL_CONCURRENCY, PACT_INBOUND_EMAIL_READ_SECONDS and PACT_INBOUND_EMAIL_BAD_SIGNATURES_PER_MINUTE are described in the inbound email guide." },
    ],
}, {
    version: "0.12.0", title: "Remove a file from a task",
    changes: [
        { type: "added", text: "The person who attached a file to a task or comment can remove it with the remove button on the file. An administrator can remove anyone's file after giving a reason. The removed file no longer appears on the task or downloads, and the task history records who removed it, when and the file's name. Agents remove files they uploaded with DELETE /api/attachments/{id}. Operators must apply ordered platform migration 0039 before running this version." },
        { type: "changed", text: "The storage inventory report counts files still attached to tasks as referenced, so only removed attachments and unused uploads appear as cleanup candidates." },
    ],
}, {
    version: "0.11.0", title: "Turn inbound email into tasks",
    changes: [
        { type: "added", text: "Mail sent to a shared address becomes a task on the board an administrator chooses under Settings, Email intake. Each recipient address has its own route with the type, status, priority and field values a new task starts with, and the sender and original recipient are recorded on the task. An alias delivered into a shared mailbox follows its own route." },
        { type: "added", text: "A reply in a thread PACT already holds becomes a comment on that task. Attachments, including images pasted into the message body, are stored under the existing task attachment rules; a file that is refused is named on the task, and an image a reply quotes again is not attached twice." },
        { type: "added", text: "The Email intake page lists every message and what became of it. Mail with no route, mail that could not become a task and mail that was screened out stay visible, and an administrator can retry, accept or dismiss each one. One email creates one task however many times it is delivered." },
        { type: "security", text: "PACT stores no mailbox password or token. A forwarder inside the mailbox signs each message with a shared secret that can only submit mail. Auto-replies, bounces, list mail and the workspace's own notifications never become tasks, senders are rate limited, and text from an email never mentions or notifies anyone by handle." },
        { type: "changed", text: "Operators must apply ordered platform migration 0038 before running this release. Email intake stays off until the operator sets PACT_INBOUND_EMAIL_ENABLED and PACT_INBOUND_EMAIL_SECRET and an administrator saves a route; see the inbound email guide in the repository for the mailbox forwarder and the cutover procedure." },
    ],
}, {
    version: "0.10.0", title: "Agents can name who decides",
    changes: [
        { type: "added", text: "An agent whose key has the wiki:decide grant, sponsored by an administrator, can name the people who decide a change when it raises or updates the change. The decision opens for their agreement straight away, as it does when an administrator names them in the browser. The same agent can change who decides an open decision. Naming deciders is not agreement: each named person still agrees in the browser or through their own delegated key." },
        { type: "changed", text: "When someone without that authority names deciders on a change, PACT keeps those people as suggested deciders on the draft for an administrator to confirm, instead of storing them as deciders on a draft." },
    ],
}, {
    version: "0.9.1", title: "Security updates for the web framework and HTML sanitizer",
    changes: [
        { type: "security", text: "The web framework is updated to Next.js 16.4.2, which fixes published advisories: remote code execution in image optimization with SVG files and in cached functions returning typed arrays, and a denial of service through Server Actions. The HTML sanitizer is updated to 2.18.1, which fixes published bypasses that could let scripts through sanitized HTML." },
    ],
}, {
    version: "0.9.0", title: "Team setup guide and safer agent setup on Windows",
    changes: [
        { type: "added", text: "Administrators can add the team's own agent setup guide under Settings, Branding. The MCP page then shows every member a link to it from the Install tab. The address must be a web address or a path on this workspace. Operators must apply ordered platform migration 0037 before running this version." },
        { type: "changed", text: "The install prompt and the Install tab explain the macOS Automation permission the Terminal launcher needs: choose OK when macOS asks, or turn Terminal on later under System Settings, Privacy & Security, Automation. The bash setup command remains an alternative that needs no permission." },
        { type: "fixed", text: "The PowerShell setup commands for Claude Code and T3 Code run as one block when pasted, so the hidden key prompt waits for the key instead of reading the next pasted line." },
        { type: "security", text: "The MCP server library is updated to a release that fixes published advisories. The MCP server now refuses a tool call whose arguments hold more than 120,000 array elements and object members before validating it, so one dense MCP request cannot consume excessive memory. A document amendment sent over MCP may remove and add up to about 120,000 lines in total; a larger amendment can be sent unchanged to the authenticated HTTP operation endpoint. No change to agent setup or keys is needed." },
    ],
}, {
    version: "0.8.1", title: "Dependency recovery during upgrades",
    changes: [
        { type: "fixed", text: "Tasks whose blocker links were saved by an earlier application version return to To do when their final blocker clears, including during an upgrade. The immediate check and worker recovery both recognize those task and decision links. Manual blocks without recorded dependencies stay blocked." },
    ],
}, {
    version: "0.8.0", title: "Decision queues and automatic task unblocking",
    changes: [
        { type: "fixed", text: "A current objection pauses approval requests for every decider. The decision leaves Waiting on you, personal decision queues, decision counts and the dashboard until the objection is resolved or revised wording needs fresh votes. The decision remains available with its objection and owner follow-up." },
        { type: "added", text: "Completing or closing a task or decision checks the tasks it blocks. A dependent task in Blocked or Waiting on decision returns to To do, or the board's configured ready status, only after every task and decision blocker is cleared. Removing the last blocking link has the same effect. Priority and dependency history are preserved." },
        { type: "added", text: "The worker repairs missed dependency releases in bounded passes and notifies task assignees and followers when all blockers clear. Manual blocks without recorded dependencies are preserved. Deploy the worker from the same revision as the web application; existing notification and email preferences apply." },
    ],
}, {
    version: "0.7.0", title: "Private agent setup and document preflight advice",
    changes: [
        { type: "security", text: "Copied install prompts, setup commands and configuration templates contain no key. Claude Code and T3 Code setup opens a separate terminal for hidden key input and saves PACT at user scope so it works in new folders. Copy the separately displayed new key into your own terminal or private client configuration." },
        { type: "added", text: "Password reset and first-administrator forms have independent show and hide controls for each password field. Sign-in uses the same accessible control." },
        { type: "fixed", text: "Empty subjects with no published wording and only duplicate, dismissed or rejected decisions no longer block document title changes or new-subject checks. Existing saved references are advisory and history remains available. Reopening one of these subjects checks whether another active master now owns its name." },
        { type: "added", text: "Document preflight warns about version labels, dates and patch references in titles, and version headings, change-history sections and change markers in the complete resulting body. Warnings identify their location and never refuse submission or rewrite wording. Reviewers may retain intentional legal versions and effective dates." },
    ],
}, {
    version: "0.6.0", title: "Rename documents without changing approved wording",
    changes: [
        { type: "added", text: "Replace stale document version labels with stable subject names in the browser or through context.rename. Existing decisions, search results and linked tasks display the new title while wording, links, revisions and approval evidence stay intact. Title history retains the old and new names, actor and time." },
        { type: "added", text: "Document title changes use a separate metadata version, idempotent retries and the existing duplicate-subject and reconciliation checks. Category and archive edits share that version; their existing API inputs remain supported. Operators must apply ordered platform migration 0036 before running this version." },
    ],
}, {
    version: "0.5.0", title: "Review and approve decisions through MCP",
    changes: [
        { type: "added", text: "Work through a decision with your local agent and instruct it to record your approval or objection through MCP. No website sign-in is required for each decision. The last required approval applies the agreed wording." },
        { type: "added", text: "Enable separate wiki:approve permission on your own existing agent key without replacing its secret, or select it when creating a key. Existing credentials receive no automatic approval permission. Administrators can remove another member's delegation but cannot enable it for them." },
        { type: "security", text: "An agent records only its named sponsor's decision against the current wording, policy and baseline. Conflicts still require all named reviewers and at least two distinct people. Vote history and application evidence retain the reviewer, key and agent; revocation and permission removal block later calls." },
    ],
}, {
    version: "0.4.0", title: "Agent review briefs for decisions",
    changes: [
        { type: "changed", text: "Decision review starts with a request for your local agent to summarize the proposal and recommend reconciliation. Individual document comparison controls are available under Review documents yourself." },
        { type: "added", text: "Copy agent instructions or assign preparation work. Agents can read a complete decision and evidence bundle and save an attributed brief with recommendations, document findings and outstanding human choices." },
        { type: "added", text: "Facilitators can use a current brief to save prepared separate-subject comparisons in one action. Changed wording and newly required documents require an updated brief; unresolved overlaps cannot be cleared through this action." },
        { type: "changed", text: "Review briefs remain proposed advice in decision history. Local agents use the existing project connection; no hosted model API key or automatic agent runner is required. Preparation never approves or publishes policy." },
    ],
}, {
    version: "0.3.0", title: "Prepare blocked decisions for human review",
    changes: [
        { type: "added", text: "Review related document wording and changes directly on a blocked decision, record comparison results, and explicitly confirm a separate subject after reading." },
        { type: "added", text: "Request document review preparation as an assigned task for a person or connected agent. Readers can follow its owner and status; completing preparation never approves the decision." },
        { type: "fixed", text: "Current comparisons stay under details. Unavailable wording offers retry and recheck actions, and removing an additional reference explains that its document remains intact." },
        { type: "changed", text: "Unpublished comparisons identify their pending decision and exact revision. Agents must include proposalId and proposalRevision with document revision 0; older revision-zero comparisons need renewal. Wording changes require another review, while comparison-only updates avoid reciprocal renewal loops." },
    ],
}, {
    version: "0.2.1", title: "Renew document comparisons on decisions",
    changes: [
        { type: "fixed", text: "Blocked decisions identify each stale or missing document comparison, with saved and current revisions and links to the exact wording." },
        { type: "fixed", text: "Facilitators with editing access and administrators can renew comparisons on draft and open decisions, confirm documents after reading, and explicitly remove obsolete references." },
        { type: "fixed", text: "Comparison corrections preserve the proposed wording, sources and distinct-subject explanation, recheck before saving, and require renewed human approval. Concurrent document changes identify what needs another review." },
    ],
}, {
    version: "0.2.0", title: "Notifications and PACT updates",
    changes: [
        { type: "added", text: "A notification bell on every private page with unread counts and links to tasks, decisions and daily summaries." },
        { type: "added", text: "A full notification inbox with category filters, pagination, read and unread controls, archive and restore, and mark all read." },
        { type: "added", text: "New-arrival pop-up alerts and personal in-app settings, with muted updates kept in history." },
        { type: "added", text: "A versioned changelog and one personal PACT update notification per release, after the web app observes that version." },
        { type: "changed", text: "The overview and bell share notification state. In-app and email choices stay independent." },
        { type: "changed", text: "Upgrades require the notification and release migrations before the new web application starts, and a worker from the same revision." },
        { type: "security", text: "Agent inbox reads and acknowledgements recheck the key's current board grants." },
    ],
}];
export const CURRENT_RELEASE = releaseDefinition.parse(RELEASES[0]);
export const CURRENT_VERSION = CURRENT_RELEASE.version;
export function compareVersions(a: string, b: string) {
    const left = releaseVersion.parse(a).split(".").map(Number), right = releaseVersion.parse(b).split(".").map(Number);
    for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] - right[i];
    return 0;
}
