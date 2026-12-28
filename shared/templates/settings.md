# Foreman settings

What this file is: this project's settings for foreman. The
`start-task` command and the reviewer read it before every task.
Everything general (the steps, the model levels, the review) lives in
the foreman plugin; everything about this project lives here.

Copy it from foreman's `shared/templates/settings.md` to `.foreman.md`
at the repository root and commit it. Replace each `<...>`; write `None`
where a section does not apply.

## Files

For GitHub-issue-only work, Tracker and Plan may both be `None`. These
settings and checks are still required; issues are not copied into local files.

- **Tracker:** `docs/planning/code-audit.md` (findings `F01`, ...;
  template `shared/templates/code-audit.md`), or `None`
- **Plan:** `docs/planning/implementation-plan.md` (tasks `5.2`, ...;
  template `shared/templates/implementation-plan.md`; name any
  companion file or editing guide to read before writing to it), or `None`
- **Workflow ADR:** `docs/adr/<NNNN>-ai-assisted-development-workflow.md`,
  or `None`
- **Trial task:** `<task ID>` (the only task a "trial only" model in
  foreman's model table may start), or `None`
- **Notes file:** `<path>` (project status; foreman says what to change
  there but never edits it), or `None`
- **Scratch folder:** `.tmp/`
- **Main branch:** `main`
- **Remote:** `None` (local only, never push), `Push main after merge`
  (ask separately before pushing the main branch) or `Pull request` (ask
  once for pushing the task branch and opening a PR; then ask whether to merge
  the PR now or leave it for you to merge on GitHub; once it is merged,
  ask whether to delete the merged branch locally, also on `origin`, or keep it).
  Missing or unrecognised: `None`.

## Checks

Commands that must all pass before review, run in this order:

- `<test command>`
- `<lint command>`
- `<type check command>`

## Expected load

<e.g. One person, one laptop, one job at a time.>

## Ask first

Actions that need my approval each time, with the reason:

- <e.g. Any call to the production API: only out of hours, lock held
  (ADR NNNN).>

## Never run

Commands and scripts the reviewer must never run:

- <e.g. Anything under `scripts/extract/`.>

## Protected data

- <e.g. `data/raw/`: the only copy of some history. Never delete or
  overwrite; no data written outside the project folder.>

## Level A also covers

Project cases that make a task level A (added to the general list in
foreman's `shared/model-levels.md`), and any close cases that are not.
Do not repeat the general cases.

- <e.g. Writes to `data/raw/`. Code that only reads `data/raw/` is not
  level A for that alone.>

## Impact to state

What the plan step must say when a task touches it:

- <e.g. If the task touches money, dates or aging, state its effect on
  the daily cash-flow forecast.>
