# Milestones

Milestones are ordered targets for the whole project, above priority. Pick the milestone first; priority orders the
work inside it, and status still says where each task is. Design and later releases are in the
[milestones plan](planning/PACT-Milestones-Plan.md).

## What a milestone holds

- **Key and title.** M1, M2 and so on are numbered when each milestone is created and never change; the list order,
  which the team sets, is the sequence, so M3 can come before M1. Dates are optional.
- **Outcome.** What is true when it is reached, with **"Reached when" checks** that prove it. The owner ticks each
  check once it is proven. Rewording a check clears its tick.
- **Belongs if / Not in it.** Plain rules people and agents use to decide what goes in, with tempting exclusions.
- **Owner.** One person who runs it day to day: order, assignments, dates, ticking checks and saying it is reached.
- **Approvers.** Named people who all approve its starting scope and every change to its scope once it is active.
  At least one must be someone other than the owner, so nobody runs and approves a milestone's scope alone. This is
  checked again when a request is applied, and handing a milestone to another owner voids requests waiting on it.
- **Order.** Moving a milestone up or down swaps it with the next planned or active one, so it takes someone who runs
  both, or an administrator. Reached and dropped milestones are stepped over.
- **Status.** planned, active, reached or dropped. Milestones are never deleted.
- **Locked.** Separate from status: a planned or active milestone can be locked so nothing new joins it (see below).
- **Archived.** A reached or dropped milestone can be put away, and brought back at any time.

A top-level task is in one milestone or none. A subtask follows its parent. Tasks in no milestone wait in
**Triage**.

## Scope once active

- While a milestone is planned, anyone who can edit a task can place it there.
- Making it active is a request every approver must approve. Their approval covers its outcome, checks, rules and
  the tasks in it at that moment; if those change before the last approval, the request goes stale.
- Once active, adding a task is a **scope request** that names the "Reached when" check the task serves. Changing
  its checks, rules or approvers is a request too. Every approver must approve; turning one down needs a reason.
- A write that names an active milestone never fails the task: the task saves with its old placement and the reply
  says what happened. Making an outside task a subtask of a task in an active milestone is refused, because that
  would add it without a request.
- New subtasks under work already in the milestone are breakdown: they are recorded in scope history, not held.
- Only the owner or an administrator takes work out of an active milestone, and every approver is told. Anyone
  else who tries keeps the task where it is and is told why.
- A request goes stale if, before the last approval, its task's title or description is edited (even if the edit is
  undone), it moves to another milestone or parent, its subtasks change, its cited check is reworded or removed, or the
  milestone stops being active. Renaming a milestone or moving its date does not affect requests. Whoever filed a stale
  request and the approvers are told why; approvers are also told when a request is withdrawn. A task in another active milestone leaves that
  one through its owner first.
- An active milestone always has at least one approver. A disabled approver is not waited for; votes from people no
  longer named do not count.
- Nothing can be added to a reached or dropped milestone. When a milestone is dropped, or reached with open work
  recorded as exceptions, that open top-level work goes back to Triage so it can find a new home; finished work keeps
  its place in the milestone's history. An open subtask of a finished parent stays with its parent, in the closed
  milestone; it is named in the exceptions when the milestone is reached.
- A person who cannot take work out of an active milestone also cannot detach a subtask from work in it; the edit is
  refused with the reason.
- A schedule whose task template names a milestone keeps placing new tasks there only while that milestone takes work
  directly: a reached or dropped one refuses them, and an active one holds them for a scope request.

## Locking a milestone

The owner or an administrator can lock a planned or active milestone, with an optional reason, and unlock it at any
time. No approval is needed. It differs from being active: an active milestone takes new work its approvers agree to; a
locked one takes none.

- While it is locked, nothing joins it by any route: placing it, setting it on a task, accepting a suggestion, filing or
  approving a request to add work, or restoring an archived task. This holds for its owner and administrators too; they
  unlock it first. A task write that names it still saves, keeps its old placement and says why.
- Requests and suggestions already waiting are kept. They can be turned down or dismissed while it is locked, and a
  suggestion that was current when it was locked is still current when it is unlocked.
- Work already in it carries on, and new subtasks under it are still allowed, because breaking work down is not new
  scope. Making an existing task a subtask there, or detaching a subtask there into a task of its own, is refused.
  Only its owner or an administrator folds one of its own tasks into another.
- Only the owner or an administrator takes work out of it or archives its top-level tasks.
- Changes to its outcome, checks, rules and dates follow the usual rules for its status.
- The owner and approvers are told when someone else locks or unlocks it. Closing a milestone clears its lock.

## Progress and due dates

The list and each milestone's page show the same numbers, which agents read as `progress` from `milestones.list` and
`milestones.get`. They are worked out when read, from the tasks on boards the reader can see.

- **Percent done** is done tasks out of all its tasks, subtasks included. Canceled work is left out and counted apart.
  It is rounded down, so 100% means everything is done.
- **States** are done, in review, in progress, blocked and not started. The status new tasks start
  in on a board ("To do" by default) is not started, and blocked work is never counted as under way.
- **Due dates.** Overdue is judged by each board's own time zone. Tasks with no due date are counted, because dates that
  are missing cannot warn anyone.
- **Likely finish** takes the last four weeks' pace and assumes nothing is added. It needs at least five tasks finished
  in that time and three weeks of history. With less history PACT says it is too early; with history but little finished
  lately it says too few were finished to tell, and marks the milestone at risk when that pace would miss the target.
  An end more than three years away is said in words instead of as a date, and the target is still judged against it.
- **On track, at risk or late** compares the target date with the likely finish and the tasks' own due dates. Late means
  the target has passed with work open. At risk also covers half or more of the open work being blocked or overdue, and
  a milestone made active three weeks ago with nothing finished or under way, or one due within four weeks with nothing
  finished. Work already under way toward a distant target is not at risk just for being young. With no target date, or
  too little history, it says so instead.
- **Finished tasks** over the last twelve weeks counts the tasks in the milestone now. Work moved out since is not shown.
  Finished tasks with no recorded date count only today.
- **A reader limited to some boards** gets these numbers for those boards, marked partial, and is never told that the
  milestone is complete or on track.

Pressing a count on a milestone's page narrows its task list to that state.

## Closing a milestone

A planned or active milestone is closed by marking it **reached** or by **dropping** it. A milestone is ready when all its work is closed (done or canceled, subtasks included) and every check is ticked
for its current wording. The owner can reach it anyway with a reason; PACT records exactly which tasks and checks
were left. Checks can be ticked while it is planned or active.

When an open milestone's work reaches 100%, each person's first visit to the Milestones page or to its own page fires
confetti, and its row is tinted green. A reader limited to some boards does not see this, because there may be open work
they cannot see. Marking it reached is celebrated again on its own page.

Once all the work is done but checks are not ticked, its owner and administrators see how many are left on the Milestones
page, and can tick them at the top of the milestone's own page. Once nothing is left, its owner and administrators see "ready to mark reached" on the Milestones page and the button at the
top of the milestone's own page. PACT never marks it reached by itself: a person, or an agent for them, does.

A milestone **reached in full**, with nothing recorded as an exception, opens with a card saying what was finished and how
that compares with its target date. Each person's first visit in a browser fires confetti, and "Celebrate again" replays
it; people who ask their system for reduced motion get the card alone. For two weeks, or until it is archived, the Milestones page
points it out to people who have not opened it in that browser. A milestone reached with exceptions says what was left instead.

**Archiving** puts a closed milestone away: the Milestones page and `milestones.list` leave it out unless asked for, and
nothing about it changes. Its owner or an administrator archives it and brings it back. Closed milestones are not reopened.

## Agents

An agent's key acts as its sponsor. With `tasks:write` it can do on milestones exactly what its sponsor can do in
the browser, and never more: every owner, administrator and approver check evaluates the sponsor, and a refusal
says when the sponsor lacks the right. No separate grant is needed.

- Read: `milestones.list` (`summary: true` returns the milestones alone, without counts or progress), `milestones.get` (tasks with their subtasks and each subtask's parent key) and
  `milestones.triage` (unplaced work with its version and subtask count, suggestions and open requests).
- Define and run: `milestones.save` (create, or edit as owner or administrator), `milestones.move`,
  `milestones.check`, `milestones.activate`, `milestones.lock`, `milestones.reach`, `milestones.drop`,
  `milestones.archive` and `milestones.withdraw`.
- Place: `milestones.place` puts tasks on a planned milestone, moves them between planned milestones, or sends them
  back to Triage with `milestoneId` null, in bulk and by task key alone (see Working in bulk). `milestones.resolve` accepts or dismisses
  suggestions in bulk. `milestones.suggest` records where work belongs when nobody has decided yet.
- Ask: `milestones.request`, or `scopeRequest` beside `patch.milestoneId`, to add work to an active milestone.
- Vote: `milestones.vote` records the sponsor's own vote when the sponsor is a named approver. An agent can never
  vote for anyone else; the vote counts as the sponsor's.
- Triage owner: `milestones.configure`, when the sponsor is an administrator.
- Boards: a key acts only on work on boards it reaches. A scope request about a task on another board is not
  found to it. Asking to make a milestone active, voting on an activation or a scope change, reaching and dropping all
  need every board the milestone's work, open requests and pending suggestions are on, because they approve, close,
  stale or name that work. Results, conflict details and replayed calls show only what the key reaches now.
- Withdrawing: a request is its filer's, recorded as the member it was filed for, so a member withdraws what their
  agent filed and an agent what its sponsor filed. Two sponsors' keys sharing one agent identity are not each other's
  filers.

Subtasks follow their parent. Placing, suggesting or requesting the parent brings its subtasks; a refusal about a
subtask names the parent to act on instead.

Every milestone and task history entry an agent writes records `delegated` with the sponsor, the key and the agent,
and a vote an agent recorded keeps its key and agent beside the sponsor's vote. Automation that acts for nobody,
such as email intake, has no milestone rights. Agents act on milestones on their sponsor's instruction or within
the board guide; the agent instructions in the MCP server describe the workflow.

## Working in bulk

Every bulk action is the same operation in the browser and through MCP, and each item succeeds or fails alone with
its own result.

- **Placing and moving.** `milestones.place` takes up to 500 tasks by key or ID; their boards are found. It places
  them on a planned milestone, moves them there from another milestone, or sends them back to Triage
  (`milestoneId` null). It checks what the caller believed: `expectedVersion` pins a task's exact version, and `from`
  says which milestone a task must be in now (null for Triage). With neither, placing expects the task in Triage, so
  work someone placed elsewhere meanwhile is skipped and named rather than taken; sending back to Triage takes a task
  from wherever it is. Only a target that cannot take work at all (active, locked, reached or dropped) refuses the whole call.
- **Suggestions.** `milestones.resolve` accepts or dismisses up to 500 suggestions, named by task, or all the pending
  suggestions for one milestone at once. A suggestion is stale, and skipped, once its task changed or the milestone's
  outcome, rules or checks did; renaming the milestone, moving its date or changing its owner or approvers leaves it
  current. `includeStale: true` accepts stale ones after checking they still fit, and an item's `expectedVersion` pins
  the task as it was read. In Triage the number refused appears beside the buttons with **Accept anyway**.
- **Votes.** `milestones.vote` takes up to 100 requests at once. Each requester hears once per milestone and outcome
  for the batch, about their own requests only, with each turned-down request's reason kept separately (folding
  notices together keeps every reason); a request an agent filed is reported to its sponsor. Scope history lists each
  request.

The browser sends larger selections in parts of at most 100 votes or 500 tasks. If a later part fails, what earlier
parts did stands, the page says so, and only what did not go through stays selected. Triage acts only on rows that are shown: a collapsed group keeps its selection out of reach of the
bar, and row shortcuts act on the focused row. Triage reads every pending suggestion at once, so a group's **Accept all** covers
the whole batch; unplaced work comes 200 at a time until **Select all** reads the rest. In the browser, Triage selects rows with click, shift-click, a group's box or the keyboard and acts from the bar at
the bottom; "Waiting on approvers" approves or turns down the selected requests with one reason; a milestone's page
moves selected tasks to another milestone or back to Triage. A batch locks every board and milestone it touches once,
up front and in the one lock order, so concurrent batches cannot deadlock.

## Notifications

Approvers get scope requests under "Decisions that need me", one notice per batch. Owners get one notice per batch
of agent suggestions, including one their own key filed, and the triage owner one per batch of tasks that fit nothing
or need a question answered. These notices, their emails and the `webUrl` `milestones.suggest` returns open the Triage
queue where the suggestions are accepted.
Placements accepted from Triage are recorded in task history without notifying each task's assignee and followers.
A sponsor is told about their agent's milestone changes wherever they would be told about anyone else's.
