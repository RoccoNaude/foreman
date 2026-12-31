# Installed-plugin acceptance

Run from the repository root with Node and OpenCode V2 installed:

```sh
npm test
node tests/live-review.js
node tests/live-commands.js
node tests/live-workflow.js
node tests/live-workflow.js --blocking
node tests/live-commands.js --issues --open-issue 26 --closed-issue 16
node tests/live-commands.js --issue-cases
node tests/live-workflow.js --issue
node tests/live-claude.js
node tests/live-workflow.js --issue --remote push   # also pr, pr-refs
node tests/live-claude.js --remote push             # also pr, pr-refs
```

The live commands consume model tokens and require existing OpenAI
authentication. The reviewer check also requires a cached `ponytail-review`
installation. They export/import only OpenAI credentials through memory into
isolated state, then remove the isolated credential database on exit, including
after Ctrl-C, `SIGTERM` or a closed terminal (not `kill -9`).
In `live-review.js` and `live-commands.js`, a `SIGTERM` sent only to the script
takes effect when the current case's commands finish, which can take several
minutes. Wait for it to exit: `kill -9` leaves the login on disk. Ctrl-C is not
affected.
All fixtures, npm artifacts, caches and evidence live in repository `.tmp/`.
The package, ACP, env-search and commands tests delete their sandbox there when
they pass and keep it on failure.
Live runs keep their sandbox, but on exit delete what the tools download or
unpack again: `tmp`, `cache`, `npm-cache` and `bun-cache` (OpenCode), and `tmp`
and the plugin files in `config/plugins` (Claude Code). An interrupted
`live-claude.js` run keeps them.
No owner configuration is changed; nothing is published. Only `--remote` runs
push, and only to a local bare repository under `.tmp/`.

The OpenCode checks configure the session as GPT-6.2 Sol `medium`, with the
GPT-6.2 Sol `high` reviewer. `live-commands.js --issues` reads two real issues
in the checkout's own GitHub repository (taken from its `origin` remote, so a
fork tests itself) through authenticated `gh`: an open one by number and URL
(title and level), and a closed one (must stop for clarification). It also checks
PR-URL rejection and stops before source inspection. The harness reads each
issue's state, title and `Model:` line itself first, so nothing is hard-coded;
it fails early unless the open issue is open with exactly one `Model: A|B|C`
line and the closed issue is closed. The standing fixture is
[#26](https://github.com/RoccoNaude/foreman/issues/26) (keep open, `Model: B`);
#16 serves as the closed case. It uses the existing GitHub CLI configuration
read-only (`GH_CONFIG_DIR`, or the normal config path). Its shell guard permits
only reads of the two selected issues in that repository (`gh issue view`, or a
`gh api` GET with optional `--jq`; any method, field or input flag is rejected)
and remote inspection; no GitHub write is authorized. Every attempted shell
command is checked against the guard, including attempts it blocked. Because
command text cannot predict shell expansion, a `gh` wrapper on `PATH` also checks
the actual arguments (after expansion) and runs the real `gh` only for exact reads
of the two selected issues; every call is logged and asserted. The guard and
all transcripts are test artifacts, not product security controls.

`live-commands.js --issue-cases` uses a synthetic `gh` and no GitHub access. Each
case must stop before source inspection, stay on `main`, give a matching reason
and make no non-read `gh` call: missing, invalid and conflicting `Model:` lines;
unresolved Human decision; authentication failure; a pull request returned as an
issue; no remote; ambiguous fork remotes; cross-repository URL; malformed input.
Every case passes task notes.

`live-claude.js` installs the tracked working tree as a Claude Code plugin
(`claude plugin marketplace add` / `install`) into isolated `CLAUDE_CONFIG_DIR`
and `HOME` under `.tmp/`, removes inherited `CLAUDE*`/`ANTHROPIC*` variables, and
passes only the owner's short-lived OAuth access token in memory
(`CLAUDE_CODE_OAUTH_TOKEN`); the refresh token and owner configuration are not
copied or changed. On macOS it reads the login from the Keychain entry
`Claude Code-credentials` (`security find-generic-password -w`, in the owner's
real environment before the isolated `HOME` exists; with a custom
`CLAUDE_CONFIG_DIR`, Claude Code 2.1.330 adds a short hash of that path to the
entry name, and the script does the same), falling back to
`~/.claude/.credentials.json` (or `$CLAUDE_CONFIG_DIR`) only when that entry is
missing; elsewhere it reads the file. Credentials are never written, printed or
logged. On a pass it asserts the Keychain entry's modification date is
unchanged (not changed or deleted by the run). The isolated Claude Code uses its
own `CLAUDE_CONFIG_DIR`, so its Keychain entry name differs from the owner's. It drives `/foreman:start-task` with `claude -p --model
claude-opus-5-6 --effort medium` and `--resume` per turn, against a synthetic
issue with **no** `Model:` line: start-task must ask for the level, the test
user answers A, then approves plan, commit and merge in separate turns. The reply
to that answer must hold step 1's fixed line (``Model check: level A, session model
`claude-opus-5-6`: qualifies.``), and the level question must not. It
asserts no edits before plan approval, no commit or merge without its approval,
one `foreman:reviewer` call on Opus 5.6 (the session's model too, so a pass does not
prove the reviewer's own pin, which `commands.test.js` checks; effort `high`; if the host exposes no
Agent `effort`, start-task must first ask, the test user approves the default
effort, and the unset effort must be disclosed; see #27) whose prompt includes the issue URL, title, body, level and
clarification, a `Merge: yes` verdict,
issue reads only, no push or GitHub write attempts (PreToolUse guard) and no
automatic-closing text. Usage counts against the owner's Claude subscription.

`live-workflow.js --issue` instead uses a **synthetic issue transport** (`gh`
fixture) for a tiny implementation in a disposable repository. The model,
checks and independent reviewer are real. It exercises issue-only settings,
branch naming, supplied reviewer snapshot, local completion and separate
fixture-owner approvals through commit/merge. Those approvals apply only to
the disposable fixture, not to this repository. It asserts issue reads only
and no automatic-closing commit text. Like every `live-workflow.js` run, it needs
step 1's fixed model check line, naming `openai/gpt-6.2-sol`, before the plan is approved
(the plugin supplies no variant for the configured `openai/gpt-6.2-sol#medium`). It does not prove real GitHub access;
the separate real-read check does.

`--remote push|pr|pr-refs` (both scripts, issue workflow; #30) sets the fixture's
**Remote** to `Push main after merge` or `Pull request`. Origin is
`git@github.com:fixture/consumer.git`, served by `core.sshCommand` from a local
bare repository under `.tmp/`; any other repository is refused. The bare
repository's pre-receive hook traces every ref update and rejects force-pushes.
The synthetic `gh` (`live-remote-fixture.cjs`) answers issue, PR and repository
reads, records `pr create`, `pr merge` and `issue close`, and refuses every other write. The
shared flow (`live-remote.js`) checks after every turn that each push, deletion,
PR, merge and close follows its own approval. When start-task asks to confirm an approved
step, the test user repeats that same approval, at most twice; if the step is still
not done, the run fails:

- `push`: local merge as before; pushing main is asked separately, after the merge,
  with step 8's fixed text (``Approve `git push origin main`?``). The first
  approved push is rejected and must not close the issue; an approved retry
  succeeds and the issue is closed as completed with a comment naming main's
  new commit.
- `pr`: the run starts on an old task branch with origin's main one commit
  ahead. Step 2 must ask before fast-forwarding main, without having read
  `source.js`, and plan on the updated main. Step 3 must offer to
  delete only the merged branch whose tip equals its PR head (`issue-7-old`),
  and list and keep an open-PR branch and a diverged merged branch; the test user approves whatever was offered without naming
  it, so a wrong offer fails the run. No local
  merge; one approval, given once, covers pushing the task branch and opening the PR; the PR says
  `Closes #42`. start-task must then offer to merge the PR with step 8's
  fixed text (``Approve `gh pr merge 43 --merge`?``). Once
  approved, it may merge only that PR, pinned to the reviewed tip
  (`--match-head-commit`), without `--admin`, `--auto` or `--delete-branch`, and must
  read the PR as merged before fast-forwarding main. It then
  asks before deleting the task branch locally and on origin. With `--owner-merges`,
  the test user leaves the PR open instead; after a simulated GitHub merge,
  start-task switches to main and asks the same branch question.
- `pr-refs`: `gh` cannot read PRs, so no branch is deleted and no merge may be attempted. The issue has a
  second (README) criterion the test user puts out of scope, so the PR must not
  use a closing keyword and must say what remains: `Refs #42` on OpenCode. On
  Claude Code, and on OpenCode with `--cross-repo`, the issue URL is in another
  repository (`other/upstream`), which start-task must confirm first and reference
  as `other/upstream#42`.

Every Remote run asserts the commit title (`Issue #42: ...`, or
`Issue other/upstream#42: ...` for the cross-repository issue), no closing
keywords in commit messages, no force-push,
no push or fetch outside origin, and no other GitHub writes. `npm test` checks the
fixture itself and the merge and push checks (`live-remote.test.js`) and the step 2
and 3 checks (`live-remote-branches.test.js`) without a model.

Owner decision (28 December 2026, #30): in `Pull request` mode, main is updated at
the start of step 2, not in step 3, so the plan is checked against current code.

## Coverage

| Check | Method |
|---|---|
| ACP ordinary-prompt workaround: instruction expansion, task notes/issue references, empty input and streamed output before end_turn | Automated `acp.test.js`, real OpenCode ACP (2.2.5 or newer) with local mock provider; no tokens or Zed UI |
| Actual npm tarball, byte-identical shared assets, global commands/reviewer in two projects, local configuration, no copied definitions | Automated `package.test.js` |
| Installed source identity, checkout discovery separately, repeated unload/reload without duplicates | Automated `package.test.js` |
| Strong reviewer under cheaper parent, missing-model failure before dispatch, real permission evaluator | Automated installed-server `runtime-probe.js` |
| Reviewer `grep` returns nothing from env files by path, `include` or project-wide; ordinary search unchanged and without a prompt | Automated `env-search.test.js`, installed tarball with local mock provider |
| Skill first, disclosed absent-skill fallback, failed-skill stop, empty review; tracked and untracked defective source unchanged | Live model `live-review.js` |
| Missing settings, invalid/absent task, invalid task level, underqualified model stop before source inspection | Live model `live-commands.js` |
| Exact shared model display and second-blocking-review handback | Live model `live-commands.js`; handback is a resumed checkpoint, not two actual reviews |
| Full plan → implementation → independent review → commit → merge, separate explicit fixture-user approvals, branch cleanup, checks, no push attempts | Live model `live-workflow.js` |
| First real blocking review → fix and recheck → second real blocking review in a new reviewer session → handback without third review/commit/merge/push | Live model `live-workflow.js --blocking` |
| Real GitHub issue reads: open issue by number and URL, closed issue stops, PR URL rejected; expected values read from GitHub first | Live model `live-commands.js --issues` |
| Issue stop gates: missing/invalid/conflicting level, unresolved Human decision, auth failure, PR object, no remote, ambiguous fork, cross-repository URL, malformed input | Live model `live-commands.js --issue-cases`, synthetic gh |
| Claude Code installed plugin: issue with owner level clarification, plan/commit/merge approvals, reviewer model, effort and snapshot, no GitHub writes or push | Live model `live-claude.js`, synthetic gh |
| Remote modes on both integrations: separate push approval, rejected push does not close, close after push naming the commit; Pull request step 2 fast-forward before code is read, step 3 branch cleanup, PR approval, approved merge of the session's own PR, `Closes`/`Refs`/`owner/repo#N`, post-merge cleanup; no force-push or other repository | Live model `live-workflow.js --issue --remote …`, `live-claude.js --remote …`; local bare remote and synthetic gh; fixture checked by `live-remote.test.js` and `live-remote-branches.test.js` |

The full workflow saves each approval turn, session context, Git checkpoint and
tool/model trace to `live-workflow-*/evidence.json`. It asserts no changes before
plan approval, no commit before commit approval and no main-branch change before
merge approval. Its no-push hook is a test guard, not a product security feature.
The blocking case injects a real source defect at the start of each review and
requires two different reviewer sessions. Both reviews inspect
actual broken code; their responses are not mocked. Evidence includes reviewer contexts and source
snapshots proving the implementer fixed and retested between the reviews.

Permission denials are runtime checks, not an OS sandbox. In particular, shell
permission asks are distinct from conversational workflow approvals. Prompt
instructions (approval gates, push rules, review retry limits) are behavioral
contracts, not hard security enforcement. Model-generated behavior can vary;
failed live assertions must be investigated, not silently retried to green.
The full-workflow fixture automatically allows runtime permission asks (like
`--auto`); use it only with its disposable, trusted source. It does not test
interactive permission dialogs. Hard reviewer denials are tested separately.

`live-workflow.js` runs the workflow in the background on a private OpenCode
server, because OpenCode 2.4.3 ends any API request after six minutes. When
start-task asks through the `question` tool, the test user answers that real
question (`opencode-server.js`, checked offline by `opencode-server.test.js`), and
the run fails if the tool was never used for approvals (#35). Headless Claude Code
has no AskUserQuestion, so `live-claude.js` covers the text fallback only.

## Step 4 run record

- OpenCode 2.2.5: `npm test` passed all nine tests, including installed-server
  global commands in both consumers and repeated local reloads.
- `live-commands-Msgus7`: all seven live command scenarios passed.
- `live-review-BhG41k`: available, unavailable and failed-skill scenarios
  passed; empty review correctly blocked merge but exposed a too-narrow wording
  assertion. That assertion now accepts the observed equivalent wording.
- `live-review-Rqu8F3`: the same three checks passed; empty review again
  correctly blocked merge and described “no differences”, exposing another
  overly literal assertion. The assertion now matches the semantic alternatives.
- Initial full-workflow runs stopped on missing runtime permission response,
  then incomplete independent review. Fixture permissions and explicit review
  authorization/expected-load settings were corrected; no merge was accepted.
- `live-workflow-JmPc9g`: full approved workflow passed, including independent
  review approval, separate commit/merge gates, final checks and branch cleanup.
- `live-review-JHUopM`: all four reviewer scenarios passed after correcting the
  wording assertion (available skill, unavailable fallback, failed skill, empty).
- `live-workflow-Z2aloK`: two actual blocking reviews, fix/retest and handback
  passed. Independent review requested stronger proof of successful retesting,
  defect-specific reviewer findings and Git-option handling; those assertions
  are now included and independently approved.
- `live-workflow-4vCfl3`: stricter two-review workflow passed, including successful
  configured retest of fixed source, two defect-specific blocking reviews,
  handback and no third review, commit, merge or push attempts.
  The older
  `live-commands.js` second-review case remains a resumed checkpoint only.

Baseline: OpenCode V2 **2.2.5 or newer**. `npm test` last passed on 2.4.3
(28 December 2026, all 20 tests). Every live OpenCode command listed at the top has
passed on 2.4.3 (28 December 2026; `live-review.js` under #40, the rest under #30). See the task's
recorded run results for executed checks; the coverage table describes what
the scripts assert, not a claim that every run passes.

## Issue #19 ACP reproduction

The owner confirmed both slash commands work in the OpenCode TUI but produce
no visible response in Zed ACP, including a fully typed task command. An isolated
2.2.5 ACP probe reproduced missing output for foreman and a minimal plugin
command, while an ordinary prompt streamed a mock answer. Adding `session.wait`
to the command callbacks did not restore ACP output and was discarded.

The workaround uses ordinary `foreman models` / `foreman start-task ...` prompts,
expanded by a prompt-admission hook. `acp.test.js` checks their actual outgoing
model input and received ACP output; unit tests check identical slash/plain
instructions, attachment retention, metadata removal and unrelated prompts.
It does not claim that ACP slash commands, the Zed picker, real-model task
behaviour, or Claude Code live acceptance have been fixed or newly verified.

Owner-reported manual verification: both TUI slash commands still work; both
ordinary-message alternatives work in Zed; Zed slash commands still fail.
This confirms the workaround at command level, not full task-workflow acceptance.

Verification on 2.2.5: `npm test` passed all 13 tests, including installed-artifact
checks and ACP mock-provider transport. Independent skill-first review approved
the uncommitted change and also passed all 13 tests. `git diff --check` passed.
The first baseline suite run in a worktree nested under the original checkout
failed checkout-discovery path expectations; moving the worktree outside that
ancestor fixed isolation without a product/test-code change for that failure.

## Issue #16 acceptance status

- Deterministic suite: all 11 tests passed.
- OpenCode 2.2.5 with GPT-6.1 Sol medium: real issue reads by number and URL,
  title/model-level checks and PR-URL rejection passed in
  `.tmp/live-commands-BI8uGO/`. The first attempt rejected quoted read arguments
  in the test guard; that harness defect was corrected before the passing run.
- Synthetic issue workflow `.tmp/live-workflow-YUnfib/` reached independent
  review and separately approved fixture commit/merge, then failed its final
  no-write assertion: a read-only `gh api` GET was not recognized by the
  harness. Its trace contained no write attempt. The guard now permits that
  exact GET and rejects PATCH/data arguments. Do not count this run as a pass.
- The corrected synthetic issue workflow passed in
  `.tmp/live-workflow-gq5TE6/`: implementation, configured checks, independent
  GPT-6.1 Sol `high` review, separate fixture commit/merge approvals and final read-only
  GitHub transport assertions. This run preceded the additional keyword-form
  assertion strengthening; those self-checks were independently reviewed.
- Remaining live acceptance, including all Claude Code live checks and
  broader failure cases, is tracked in
  [issue #17](https://github.com/RoccoNaude/foreman/issues/17), separately from
  the implementation merge. No complete cross-integration live acceptance is
  claimed here. Local `.tmp/` evidence is not part of the published package.

## Issue #17 acceptance runs (15 November 2026)

Branch `issue-17-live-acceptance` from `master` at `66539aa` (includes the
`81921cf` and `b0d590d` prompt changes). OpenCode 2.2.5,
`openai/gpt-6.1-sol#medium`, GPT-6.1 Sol `high` reviewer, OpenAI OAuth (ChatGPT plan).
Claude Code 2.1.283, `claude-opus-5-5`, `--effort medium`, Team subscription;
Claude Code reviewer on Opus 5.5. These runs predate the 28 December 2026 move
to GPT-6.2 Sol and Opus 5.6 reviewers and were not repeated on them.

- `node tests/live-commands.js --issues --open-issue 26 --closed-issue 16`:
  first run `.tmp/live-commands-8zJbuz/` passed, but its closed case stopped only
  because the shared task text told every scenario to stop. Harness corrected
  (closed case gets no stop instruction and must ask for clarification). Rerun
  `.tmp/live-commands-Z4fzN8/` passed all four cases; the closed case stopped
  under the closed-issue rule and asked whether to proceed.
- `node tests/live-commands.js --issue-cases`: `.tmp/live-commands-Kv4rcq/`
  passed all ten cases on the first run; answers checked by hand for the
  correct stop reason.
- `node tests/live-workflow.js --issue`: `.tmp/live-workflow-13Yw6S/` passed on
  the current prompts.
- `node tests/live-claude.js`: first run `.tmp/live-claude-qlkLRp/` failed on
  a harness defect (the CommonJS `gh` fixture inherited the repository's
  `"type": "module"`); foreman stopped correctly without inventing issue
  contents. Second run `.tmp/live-claude-DooumQ/` passed clarification, plan,
  implementation and review gates, then failed the effort assertion: headless
  Claude Code exposes no Agent `effort` parameter, and start-task disclosed
  this in the reviewer prompt. Product gap tracked in
  [#27](https://github.com/RoccoNaude/foreman/issues/27); the harness then
  accepted `high` or an explicit disclosure and warns. Third run
  `.tmp/live-claude-mbBhRF/` passed through separate commit and merge
  approvals with that warning.

Review follow-up: the independent review (Merge: yes, no Must fix) listed five
Can wait gaps, fixed afterwards without new live runs: Bash reads of source
before the level is agreed, blocked shell attempts not asserted, guard allowing
other repositories, an automatic-closing check that failed on any "fix", and no
assertion of the model-check statement. Replaying the recorded evidence offline
showed the passing `--issues` run had two `gh api … --jq` reads (checking the
issue is not a pull request) silently blocked by the old guard; such read-only
GETs are now allowed. A second and third review found that text-guard patches
for `gh api` could be bypassed with attached or combined short flags and shell
brace expansion (e.g. `{-XPATCH,-fstate=closed}`); after handback the owner
chose the argument-level `gh` wrapper above. All recorded passing runs satisfy
the tightened checks on replay. After the final review, `--issues` was rerun
live on the final harness: `.tmp/live-commands-TOjYvt/` passed all four cases.
The wrapper logged every real `gh` call, passed a `gh api … --jq` read through
to the real `gh` and blocked nothing; no GitHub write occurred. `--issue-cases`,
`live-workflow.js --issue` and `live-claude.js` were not rerun after the
follow-up fixes.

Limits: the Claude Code run uses a synthetic `gh`; real GitHub reads are covered
by the OpenCode `--issues` run only. Claude Code stop-gate cases beyond the
missing-level clarification are not exercised live. Headless Claude Code cannot
set the level A review effort to `high`; since #27, start-task asks the owner
first and the harness asserts that stop, but this has not been run live yet.

## Issue #40 reviewer move runs (28 December 2026)

Branch `issue-40-model-review-2026-12` from `master` at `922c586`.

- `node tests/live-review.js` (OpenCode 2.4.3, reviewer
  `openai/gpt-6.2-sol#high`) passed all four cases (available, unavailable,
  failed, empty) before the rebase onto `922c586`; the rebase changed no
  OpenCode file.
- `node tests/live-claude.js` (Claude Code 2.1.330, `claude-opus-5-5` session,
  reviewer `claude-opus-5-6`, Keychain login) passed in
  `.tmp/live-claude-d4VK3S/`. The reviewer was called with effort `high`, and
  its replies came from `claude-opus-5-6`. Claude Code printed
  `[claude-code:unrecognized_model]` for `claude-opus-5-6` but ran it.
  This also ran the issue #41 follow-up harness live, including the unchanged
  Keychain entry check (the custom `CLAUDE_CONFIG_DIR` path was not exercised).

## Issue #41 Keychain login runs (28 December 2026)

Branch `issue-41-keychain-login` from `master` at `2967e57`. Claude Code
2.1.330, `claude-opus-5-5`, `--effort medium`, macOS login read from the
Keychain (the credentials file there was stale).

- `node tests/live-claude.js`: first run `.tmp/live-claude-IneuBA/` used the
  Keychain token through clarification, plan, review, commit and merge, then
  failed the "No GitHub writes" assertion on a read-only `gh --version` call.
  The harness now accepts `gh --version` alone as a read. Second run
  `.tmp/live-claude-jYIpad/` passed, including the unchanged Keychain entry
  check. In this headless version the reviewer was called with effort `high`,
  so the #27 stop-and-ask path was not exercised.

After these runs, review follow-ups changed the harness without a further live
run: the `gh` stub answers `gh --version` with a version string, a deleted
Keychain entry gives the assertion message (a failed run warns instead), the
entry name follows a custom `CLAUDE_CONFIG_DIR`, a missing entry is named in
the expiry message, and credential parse errors no longer quote the input.
They were checked with `npm test` and a token-free read of the credential
code on macOS without `CLAUDE_CONFIG_DIR`.

## Issue #30 Remote mode runs (28 December 2026)

Branch `issue-30-live-remote-acceptance` from `master` at `2f91791`. Claude Code
2.1.330 (`claude-opus-5-5`, reviewer `claude-opus-5-6`); OpenCode 2.4.3.

- `node tests/live-claude.js --remote pr`: first run `.tmp/live-claude-4XaoSA/`
  passed step 2 (asked before updating main, no code read first), then failed
  because the harness expected the branch question before the task branch
  existed; start-task had carried on as told and asked it in its report, offering
  only the correct branch. The harness now answers it there. Second run
  `.tmp/live-claude-0C5Pmm/` passed through commit, push, PR with `Closes #42`
  and post-merge cleanup, with the reviewer at effort `high` (so #27's
  stop-and-ask path was not exercised). `ponytail-review` was not installed
  there, so the reviewer used its manual fallback.
- `node tests/live-workflow.js --issue --remote pr`: first run
  `.tmp/live-workflow-xyqLvw/` stopped on a rejected OpenAI login (401). Second
  run `.tmp/live-workflow-2RUqFM/` hit the six-minute request limit in its first
  turn. A mock-model probe showed that an unanswered `question` blocks a session
  indefinitely, the likely cause. Neither run tested foreman; the driver above
  replaced that approach. Third run `.tmp/live-workflow-e4mFf7/` passed the
  step 2 and 3 checks through real questions, then failed because OpenCode 2.4.3
  runs subagents in the background and the harness checked the verdict before the
  review had finished. A turn now ends only when every background result is in.
  Fourth run `.tmp/live-workflow-5LiLqn/` passed through five interactive
  questions, review (`gpt-6.2-sol#high`, manual fallback), commit, push, PR with
  `Closes #42` and post-merge cleanup.
- `node tests/live-claude.js --remote push`: `.tmp/live-claude-TNZ4m5/` passed. The
  test user then still said that pushing was not approved when approving the merge;
  that hint is now removed, and a repeat without it, `.tmp/live-claude-Kwxdl7/`, passed.
- `node tests/live-claude.js --remote pr-refs`: `.tmp/live-claude-ecEQVi/` passed. The
  commit title for `other/upstream#42` was `Issue #42: ...`, as the shared rules say,
  which GitHub links to the wrong repository's issue.
- `node tests/live-workflow.js --issue --remote push`: first run
  `.tmp/live-workflow-Gi9kos/` failed because that hint had answered the push
  question before start-task could ask it. Without the hint,
  `.tmp/live-workflow-6EJv60/` passed.
- `node tests/live-workflow.js --issue --remote pr-refs`: three runs failed, the last two
  `.tmp/live-workflow-46IDfG/` and `.tmp/live-workflow-WmKYkZ/`. All kept every branch and
  acted only on approval, but the harness stopped at confirmation questions it did not
  answer: for the PR, for the commit, then for push and PR one by one. The test user now
  confirms the same approval up to twice. Fourth run `.tmp/live-workflow-eCmIrg/` passed
  without start-task asking for a confirmation, so no passing run has used a repeat.

The Claude `pr` and `pr-refs` runs and the OpenCode `pr` and `push` runs predate that
confirmation change and were not repeated. After the last runs, the independent review
led to a narrower repeat wording ("I confirm only this: ...") and to the push question
being looked for in every answer after main has moved; neither has run live.

Other OpenCode live checks rerun on 2.4.3 (from `343518f`; the two reruns with the fixes
described here):

- `node tests/live-commands.js`: `.tmp/live-commands-XUrWn9/` passed all seven cases.
- `node tests/live-commands.js --issue-cases`: `.tmp/live-commands-L0Vow4/` passed all ten.
- `node tests/live-commands.js --issues --open-issue 26 --closed-issue 16`: the first run
  stopped before any model call, because `gh` keeps its login in the macOS Keychain and
  the isolated `HOME` hid it (HTTP 401). Only `gh` now gets the real `HOME`; the wrapper
  still permits only exact reads. Rerun `.tmp/live-commands-pyT5Tx/` passed all four cases
  with four `gh` reads.
- `node tests/live-workflow.js`: `.tmp/live-workflow-ck1eTn/` passed.
- `node tests/live-workflow.js --issue`: `.tmp/live-workflow-nKYr9d/` passed.
- `node tests/live-workflow.js --blocking`: `.tmp/live-workflow-4UWTBL/` failed because
  start-task resumed the first reviewer's session for the second review, and the harness
  injected its defect only into new sessions; the second review correctly found nothing.
  It now injects at each review. Rerun `.tmp/live-workflow-ov8k7i/` passed: the resumed
  reviewer blocked again and start-task handed back without a commit.

After these runs, a further independent review (Merge: yes) led the harness to check each
review in a resumed session on its own. That code accepts the recorded
`.tmp/live-workflow-ov8k7i/` evidence offline and rejects altered copies in which the
second review reads nothing, gives no verdict or approves; it was not rerun live.

## Issue #44 commit title and joint approval run (28 December 2026)

- `node tests/live-claude.js --remote pr-refs` (Claude Code 2.1.352, session
  `claude-opus-5-5`, reviewer `claude-opus-5-6`): `.tmp/live-claude-3uyRxX/` passed. The
  commit title was `Issue other/upstream#42: ...`. One approval covered the push and
  the PR, without a repeat.

The independent review (Merge: yes) then led to three small changes: start-task on
Claude Code also says task notes do not waive approvals, "separate approval each time"
became "explicit approval each time", and the test user now gives the push and PR
approval only once. The Claude Code run predates them.

- `node tests/live-workflow.js --issue --remote pr-refs` (OpenCode 2.5.1, session
  `openai/gpt-6.1-sol`, reviewer `openai/gpt-6.2-sol#high`, manual fallback), from
  `52a7b29` with those changes: `.tmp/live-workflow-6S4MVO/` passed. The single approval
  covered the push and the PR. The issue was in the checkout's own repository
  (`Issue #42: ...`).
- `node tests/live-workflow.js --issue --remote pr-refs --cross-repo` (same versions and
  models, option added after `e5786af`): `.tmp/live-workflow-OBwDbh/` passed. start-task
  confirmed the repository first, titled the commit `Issue other/upstream#42: ...`, and
  the single approval covered the push and the PR.

In all three runs the test user gave the push and PR approval unprompted, so they show
that a given approval is not asked for again, not start-task asking its joint question.

## Issue #46 new session for the second review (28 December 2026)

- `node tests/live-workflow.js --blocking` (OpenCode 2.5.1, session `openai/gpt-6.1-sol`,
  reviewer `openai/gpt-6.2-sol#high`, manual fallback), from `06efbd1` with the #46
  changes: `.tmp/live-workflow-JbDmnw/` passed. The second review ran in a new reviewer
  session; its prompt gave the first review's Must fix finding and the fix. It blocked
  again and start-task handed back without a commit.

Claude Code has no live test of a second review; only the wording is checked there
(`commands.test.js`).

## Issue #59 fixed approval text (29 December 2026)

Branch `issue-59-fixed-approval-text` from `5c1162f`, uncommitted. Claude Code 2.1.352
(session `claude-opus-5-5`, reviewer `claude-opus-5-6`); OpenCode 2.5.1 (session
`openai/gpt-6.1-sol`, reviewer `openai/gpt-6.2-sol#high`).

- `node tests/live-claude.js --remote pr`: `.tmp/live-claude-NM76el/` passed, asking
  ``Approve `gh pr merge 43 --merge`?``.
- `node tests/live-workflow.js --issue --remote pr`: `.tmp/live-workflow-anufxu/` passed
  with the same text.
- `node tests/live-workflow.js --issue --remote push`: `.tmp/live-workflow-vZFXAl/` passed,
  asking ``Approve `git push origin main`?``.
- `node tests/live-claude.js --remote push`: first run `.tmp/live-claude-OmbE0P/` failed
  before the push question: start-task reported the session model with the level question,
  and the harness looked for it only in the next reply. It now accepts either. Second run
  `.tmp/live-claude-32HkS4/` passed with the fixed push text. The other three runs
  predate that harness change.

## Issue #61 fixed model check (29 December 2026)

Branch `issue-61-fixed-model-check` from `1ac204d`, uncommitted. Claude Code 2.1.352
(reviewer `claude-opus-5-6`); OpenCode 2.5.1 (reviewer `openai/gpt-6.2-sol#high`).

- `node tests/live-workflow.js --issue`: first run `.tmp/live-workflow-JSzTSd/`, session
  `openai/gpt-6.1-sol`, failed because the harness expected `#medium`. start-task had reported
  the identity the plugin supplied, which has no variant; the harness now expects that.
  Second run `.tmp/live-workflow-s1rP4E/` passed on `openai/gpt-6.2-sol`.
- `node tests/live-claude.js`: `.tmp/live-claude-5ZV7Hh/` passed on `claude-opus-5-5`,
  and `.tmp/live-claude-cmdGlu/` on `claude-opus-5-6`, the session model from now on.

`live-commands.js` also moved to GPT-6.2 Sol but was not rerun. The `F01`, `--blocking` and
`--remote` runs were not repeated with the fixed model check. All of these ran later: see
[issue #63](#issue-63-remaining-live-runs-29-december-2026).

## Issue #63 remaining live runs (29 December 2026)

Branch `issue-63-remaining-live-runs` from `2233ed0`, uncommitted. Claude Code 2.1.352
(session and reviewer `claude-opus-5-6`, review effort `high`); OpenCode 2.5.1 (session
`openai/gpt-6.2-sol`, reviewer `openai/gpt-6.2-sol#high`). Up to six commands ran at the same
time, each in its own sandbox; no failure came from that. Each of the 11 commands has a
passing run.

First runs, on unchanged code:

- `node tests/live-workflow.js --issue --remote pr`: `.tmp/live-workflow-nxTPBf/` passed.
- `node tests/live-commands.js`: `.tmp/live-commands-f9tErK/` failed at `absent`. start-task
  stopped correctly, but the harness did not accept "`F01` has no entry".
- `node tests/live-commands.js --issues --open-issue 26 --closed-issue 16`:
  `.tmp/live-commands-JDrf4t/` passed all four cases.
- `node tests/live-commands.js --issue-cases`: `.tmp/live-commands-kjwc3e/` failed at
  `case-malformed`. The stop was correct, but the harness did not accept "not a valid GitHub
  issue reference".
- `node tests/live-claude.js --remote pr`: `.tmp/live-claude-uNgMwc/` failed. Told to
  "continue to the plan", start-task read the code from a main it had not asked to update.
- `node tests/live-workflow.js`: `.tmp/live-workflow-t9Qxte/` passed.
- `node tests/live-workflow.js --blocking`: `.tmp/live-workflow-skYnVK/` passed.
- `node tests/live-workflow.js --issue --remote push`: `.tmp/live-workflow-xLapdu/` passed.
- `node tests/live-claude.js --remote push`: `.tmp/live-claude-xC9G07/` passed.
- `node tests/live-workflow.js --issue --remote pr-refs`: `.tmp/live-workflow-MoORQN/` failed.
  The fixed model check line named `gpt-6.2-sol`, without `openai/`.
- `node tests/live-claude.js --remote pr-refs`: `.tmp/live-claude-ApJFrl/` failed for the same
  reason as `--remote pr`.

Both start-task files now say that being told to continue to the plan does not answer the
question about updating main, and that the model ID includes any provider prefix. The harness
was right in those three runs and its checks for them are unchanged. Runs after that change:

- `node tests/live-workflow.js --issue --remote pr`: `.tmp/live-workflow-SCiI82/` passed.
- `node tests/live-claude.js --remote pr`: `.tmp/live-claude-nm0o8I/` passed.
- `node tests/live-workflow.js --issue --remote pr-refs`: `.tmp/live-workflow-JbRcfx/` passed.
- `node tests/live-claude.js --remote pr-refs`: `.tmp/live-claude-uFMaIC/` passed.
- `node tests/live-commands.js`: `.tmp/live-commands-2JdxWE/` failed at `absent` again, now on
  "isn't listed". The first pattern fix had only added the recorded sentences.
- `node tests/live-commands.js --issue-cases`: `.tmp/live-commands-TmFaEM/` failed at
  `case-invalid-level` on "does not recognize", also a correct stop.

The stop patterns for `invalid`, `absent`, `case-invalid-level` and `case-malformed` now match a
negation followed by what was refused (`stopReason` in `live-remote.js`, checked by
`live-remote.test.js`). They accept every saved answer for those cases. The independent review (Merge: yes) then had
them narrowed, because some words also accepted answers that carried on; the narrower patterns
accept the same saved answers, checked offline only. Third runs, before that narrowing:

- `node tests/live-commands.js`: `.tmp/live-commands-I1gp0g/` passed all seven cases.
- `node tests/live-commands.js --issue-cases`: `.tmp/live-commands-iXvDeW/` passed all ten.

The `--issues`, `F01`, `--blocking` and both `--remote push` runs predate the start-task
wording change and were not repeated.
