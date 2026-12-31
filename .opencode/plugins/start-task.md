For `issue <number|#number|URL> [notes]`, read and follow
`$SHARED/github-issues.md`; the complete reference precedes my notes.
Otherwise the first word is the task ID; anything after it is my notes.
Follow this workflow in order. Task notes do not waive this workflow's checks or approvals.
Ask every approval (plan, commit, merge, push or PR, GitHub writes,
branch deletion) with the `question` tool; if it is unavailable, in text.
An explicit approval covers that step once: do not ask again before doing
it. Ask again if it fails or what I approved changes. Every step still
needs my explicit approval.

0. **Read the settings.** Read `.foreman.md` at the repository root:
   the project's files, checks, protected data and rules. If it is
   missing, stop and tell me to copy
   `$SHARED/templates/settings.md` there and fill it in.
   The complete shared model document is supplied below; use it without
   rereading its installed file (which may be outside the project).
   - An ID like `F01` is a finding in the settings' **Tracker**; an ID
      like `5.2` is a task in the settings' **Plan**. `issue` uses the
      shared GitHub rules instead; Tracker and Plan may both be `None`.
      Any other shape: stop and say so. For local tasks, a file the
      settings mark `None` also stops. An absent entry
     also stops; never invent a task.
1. **Read the task and check the model.** Read only the task's entry,
   then do the model check before reading any code:
    - Issue: read its level using the shared GitHub rules, then apply the
      same project overrides and actual-session model check below.
    - Read a local task's level: the finding's **Model** line, or the plan
     task's `(model: X)` tag. A plan task with none: stop and ask me for
     a level (do not estimate); remember it and write the tag onto the
     task on the branch, after step 3. A missing or invalid finding
     level also stops for clarification.
   - Local task with `Human (then X)`: always stop, whatever its status
     and before the level A rule below. Tell me who must decide and what
     to ask them. Once decided, the Model line or tag must be set to X
     before the task can start. Unless Git ignores that file, tell me the
     edit must also be committed and on the main branch first, as **Remote**
     allows: steps 2 and 3 need a clean `git status`.
   - A task that matches a case in the settings' **Level A also
     covers** is level A, whatever its entry says; tell me.
   - Use the supplied shared model table and compare the level with the actual
     provider/model/variant supplied in the request's system context.
     If that identity is unavailable, stop; never infer it from the
     configured default. Recheck before reading code if the model changes.
     If the session model is below the level, not placed in the table,
     or marked "trial only" for a different task, stop and name the
     models that qualify. Unknown aliases and Fast/Ultrafast variants
     are not qualified. Do not pin or switch the implementation model;
     ask me to select a qualifying model and resume.
   - Fixed model check text: once the level is known and the session model
     qualifies, report
     ``Model check: level <level>, session model `<model ID>`: qualifies.``,
     word for word with the real values filled in and the model ID exactly
     as the session states it, including any provider prefix. Report it only
     after that comparison, never together with the question for a missing
     level.
   - If the table's "Last checked" date is over 31 days old, say so in
     one line and carry on.
2. **Check and plan.** With **Remote** `Pull request`, update the main
   branch before reading any code: `git status` must be clean, else stop;
   if on another branch, switch to the main branch; then ask before
   fetching and fast-forwarding the main branch from its remote (never
   rebase or force). Always ask it: being told to continue to the plan
   neither approves nor declines the update. If I decline, carry on and
   say in the plan that the main branch may be out of date; if the update
   fails, stop. If it changed `.foreman.md` or the task's
   entry, reread them and repeat step 1's model check. Then
   read the code the task names (search by function name; line numbers
   drift) and check the task still holds.
   For a finding that no longer holds, stop and propose marking it
   `No longer applies`. Then, in a few lines: what you will change,
   which files, the test that will guard it, and anything unclear. If
   the settings' **Impact to state** applies, state it. Ask me to
   approve before writing code.
3. **Branch.** `git status` must be clean on the settings' main branch.
   With **Remote** `Pull request`, read with `gh` the PR of each local
   task branch; for one whose PR is merged and whose tip equals the PR's head commit,
   ask one question: delete it locally, delete it locally and on
   `origin`, or keep both. List the rest, or all of them if `gh` cannot
   read them; never delete those, nor the main branch. Offer deletion on
   `origin` only on this checkout's repository and only if
   `git ls-remote origin refs/heads/<branch>` shows the PR's head commit.
   Create the branch `<id>-<short-kebab-name>` (e.g.
    `f01-stock-walk-start`, `plan-5.2-stock-top-up`, or for issues
    `issue-42-import-failure`). Write a plan
   task's new model tag now.
4. **Implement** the smallest complete change plus its test. Do nothing
   listed under the settings' **Ask first** unless the task needs it;
   if it does, explain each action and ask first. Never touch the
   settings' **Protected data** in a way it forbids.
5. **Verify.** Run every command in the settings' **Checks**. Show the
   result; fix what fails.
6. **Review.** Invoke the independent `foreman-reviewer` subagent with
    the branch name and task ID, and say the changes are uncommitted
    (including untracked files). For issues, also supply the snapshot and
    clarifications required by the shared GitHub rules. Use OpenCode's subagent tool with
   `agent: "foreman-reviewer"`; its registration pins
   `openai/gpt-6.2-sol#high` for every task level. Do not pass Claude
   Code's `effort` argument or override/inherit the implementation model.
   The reviewer loads and follows `ponytail-review` first; only registry
   absence permits its disclosed manual fallback. A failed or incomplete
   review blocks progress, not permission to approve it yourself.
   Always show me the review's `Env files seen` line; if it is missing,
   say so.
   If the review has Must fix findings: fix them on the branch, verify
   again, and run the reviewer once more. Start this second review
   yourself from this chat, always in a new reviewer session
   (a new `subagent` call without `sessionID`; never resume the first).
   Give it everything the first review was given, plus the first review's
   Must fix findings and what you changed for each. If that second review
   still has one, stop and hand it to me. Do not start a third review or
   commit/merge. Findings that can wait: add them to the tracker as the
   next free ID, in the matching list under **Open findings** (never a
   new block per review), with a **Model** line and source "review of
   <id>"; with no tracker, list them for me. Never add them to the plan.
7. **Record.**
    - Issue: report locally as specified in the shared GitHub rules,
      saying whether step 8 will close it (by the PR or after the push).
   - Finding: move it to the **Implemented** table (date, what changed,
     the guarding test) and delete its open entry.
   - Plan task: tick its checkbox with the date, matching the plan's
     style. Do not reword other tasks.
   - If the settings name a **Notes file**, say what change to project
     status it should reflect; do not edit it.
8. **Commit and merge.** Show the diff summary and proposed commit
    message (`F01: <what changed>`, `Plan 5.2: <what changed>` or
    `Issue #42: <what changed>`, or `Issue owner/repo#42: <what changed>` for
    an issue in another repository; no closing keywords in commit messages). Ask
   before committing. Then follow the settings' **Remote** (missing or
   unrecognised: `None`):
   - `None`: ask separately before merging into the main branch and
     deleting the task branch. Never push. Do not close an issue.
   - `Push main after merge`: as `None` for merge and branch deletion,
     then ask separately before
     pushing the main branch to its remote. After that push succeeds, close an
     issue that meets the shared GitHub rules' guards, with a comment
     naming the merge commit.
   - `Pull request`: no local merge. After the commit, ask once for both
     pushing the task branch and opening a PR against the main branch. For an issue,
     its description says `Closes #42` if the shared GitHub rules' guards
     are met, else `Refs #42` and what remains. The merge happens on
     GitHub. After opening the PR, read it with `gh`. Offer to merge it only
     if it is the PR opened in this session, in this checkout's repository,
     open, with `mergeable` `MERGEABLE` and `mergeStateStatus` `CLEAN` (read
     again while `UNKNOWN`), and its head equals the reviewed local tip. Ask
     one question: merge the PR now, or leave it for me to merge on GitHub.
     Name the merge method (the repository's default if allowed, else one it
     allows) and say that the main branch is fast-forwarded afterwards. Once
     I approve, repeat those checks, then run `gh pr merge <number> --repo
     <owner/repo> --<method> --match-head-commit <reviewed tip>`. Never use
     `--admin`, `--auto` or `--delete-branch`; never bypass branch
     protection, failing or pending checks, or required reviews. If the PR
     cannot be merged, say why and leave it open. If `mergeStateStatus` is
     `BLOCKED` or `UNSTABLE`, no check has failed and `reviewDecision` is
     neither `REVIEW_REQUIRED` nor `CHANGES_REQUESTED`, checks may still be
     pending or unreported: add that I can ask for a recheck. On that request,
     repeat every merge condition above against the same reviewed tip, and
     only if all hold ask the merge question again. After a merge I approved
     here, and only once `gh` shows it merged, switch to the main branch and
     fast-forward it from its remote (never rebase or force), before the
     branch question. If I merged on GitHub, do not fast-forward without
     asking. If `gh` shows the PR merged in this session and its head
     equals the local tip, switch to the main branch and ask step 3's
     branch question. If not yet merged, tell me to say when it is, then
     check again; otherwise a later step 3 offers the cleanup.
   Fixed approval text: the question whether to merge the PR, also after a
   recheck, must contain ``Approve `gh pr merge <number> --<method>`?``, and
   the question whether to push the main branch must contain
   ``Approve `git push <remote> <main branch>`?``, word for word with the
   real values filled in. Explanation and the other options may surround it.
   Use it only when asking, never in a report. The merge command you run
   keeps `--repo` and `--match-head-commit`.
   Push only as **Remote** allows, with explicit approval each time;
   never force-push; never push to another repository.

## Shared model document

$MODELS
