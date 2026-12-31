import assert from "node:assert/strict"
import { cpSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import test from "node:test"
import foreman from "../.opencode/plugins/foreman.mjs"
import { removeSandboxOnPass } from "./opencode-server.js"

async function commands(plugin = foreman) {
  const definitions = []
  const prompts = []
  const synthetic = []
  const reviewer = {}
  let context
  let admission
  await plugin.setup({
    command: { transform: async callback => callback({ add: value => definitions.push(value) }) },
    agent: { transform: async callback => callback({ update: (_, update) => update(reviewer) }) },
    tool: { hook: async () => {} },
    session: {
      prompt: async input => prompts.push(input),
      synthetic: async input => synthetic.push(input),
      hook: async (kind, callback) => { if (kind === "context") context = callback; else admission = callback },
    },
  })
  return { definitions, prompts, synthetic, reviewer, context, admission }
}

test("commands register repeatably and forward task notes, attachments and delivery without a model override", async () => {
  const { definitions, prompts } = await commands()
  assert.deepEqual(definitions.map(x => x.name), ["foreman/start-task", "foreman/models"])
  assert.deepEqual(definitions.map(x => x.name), (await commands()).definitions.map(x => x.name))
  const prompt = { text: "5.2 keep $& and\nnotes verbatim", files: [{ uri: "file:///task.txt", mention: { text: "5.2", start: 0, end: 3 } }], skills: [{ id: "example" }] }
  await definitions[0].execute({ sessionID: "session", prompt, delivery: "queue" })
  assert.equal(prompts.length, 1)
  assert.deepEqual(prompts[0], { ...prompt, sessionID: "session", delivery: "queue", text: prompts[0].text })
  assert.ok(prompts[0].text.startsWith(`${prompt.text}\n\n`))
  assert.ok(prompts[0].text.includes(fileURLToPath(new URL("../shared/templates/settings.md", import.meta.url))))
  assert.ok(!/CLAUDE_PLUGIN_ROOT|\$SHARED|\$ARGUMENTS/.test(prompts[0].text))
})

test("an install path containing `$&` reaches both prompts unchanged", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url))
  mkdirSync(join(root, ".tmp"), { recursive: true })
  const sandbox = mkdtempSync(join(root, ".tmp/install-path-$&-"))
  removeSandboxOnPass(sandbox)
  for (const path of [".opencode/plugins", "shared", "package.json"]) cpSync(join(root, path), join(sandbox, path), { recursive: true })
  const plugin = (await import(pathToFileURL(join(sandbox, ".opencode/plugins/foreman.mjs")))).default
  const { definitions, prompts, reviewer } = await commands(plugin)
  await definitions[0].execute({ sessionID: "session", prompt: { text: "F01" } })
  for (const text of [prompts[0].text, reviewer.system]) assert.ok(text.includes(join(sandbox, "shared/github-issues.md")))
})

test("ACP plain prompts share command instructions without changing other prompts or attachments", async () => {
  const { definitions, prompts, admission } = await commands()
  for (const args of ["F01", "7.8 keep $& and\nnotes", "issue #42 notes", "", "   "]) {
    await definitions[0].execute({ sessionID: "s", prompt: { text: args }, delivery: "steer" })
    const event = { prompt: { text: `foreman start-task ${args}` }, delivery: "queue" }
    admission(event)
    assert.equal(event.prompt.text, prompts.at(-1).text)
    assert.equal(event.delivery, "queue")
  }
  const empty = { prompt: { text: "foreman start-task" } }
  admission(empty)
  assert.match(empty.prompt.text, /Ask me for a finding ID/)
  assert.match(empty.prompt.text, /do not inspect project files or start a task/)
  const event = { prompt: { text: "foreman models",
    files: [{ uri: "file:///task.txt", mention: { start: 0, end: 7, text: "foreman" } }],
    agents: [{ name: "build", mention: { start: 0, end: 7, text: "foreman" } }],
    skills: [{ id: "example", mention: { start: 0, end: 7, text: "foreman" } }],
  } }
  await definitions[1].execute({ sessionID: "s", delivery: "steer" })
  admission(event)
  assert.equal(event.prompt.text, prompts.at(-1).text)
  assert.deepEqual(event.prompt.files, [{ uri: "file:///task.txt" }])
  assert.deepEqual(event.prompt.agents, [{ name: "build" }])
  assert.deepEqual(event.prompt.skills, [{ id: "example" }])
  for (const end of [" ", "\n"]) {
    const event = { prompt: { text: `foreman models${end}` } }
    admission(event)
    assert.equal(event.prompt.text, prompts.at(-1).text)
  }
  for (const text of ["explain foreman models", "foreman models are useful", "foreman start-tasks", "/foreman/start-task 7.8"]) {
    const event = { prompt: { text } }
    admission(event)
    assert.equal(event.prompt.text, text)
  }
})

test("both model commands request only the models-per-level Markdown table", async () => {
  const { definitions, synthetic, prompts } = await commands()
  await definitions[1].execute({ sessionID: "session", prompt: { text: "ignored" }, delivery: "steer" })
  assert.deepEqual(synthetic, [])
  assert.equal(prompts.length, 1)
  assert.ok(prompts[0].text.endsWith(readFileSync(new URL("../shared/model-levels.md", import.meta.url), "utf8")))
  const claude = readFileSync(new URL("../claude-code/commands/models.md", import.meta.url), "utf8")
  for (const text of [prompts[0].text, claude]) {
    assert.match(text, /Output only the Markdown\s+table under \*\*Models per level\*\*/)
    assert.match(text, /including model IDs and trial restrictions/)
    assert.match(text, /not a code block/)
    assert.match(text, /Omit headings, dates, surrounding prose and all other sections/)
  }
  assert.equal(prompts[0].delivery, "steer")
})

test("both start-task entry points embed the canonical model document without an external read", async () => {
  const { definitions, prompts, admission } = await commands()
  const models = readFileSync(new URL("../shared/model-levels.md", import.meta.url), "utf8")
  await definitions[0].execute({ sessionID: "s", prompt: { text: "7.8" }, delivery: "steer" })
  const event = { prompt: { text: "foreman start-task 7.8" } }
  admission(event)
  for (const text of [prompts[0].text, event.prompt.text]) {
    assert.ok(text.includes(`## Shared model document\n\n${models}`))
    assert.match(text, /use it without\s+rereading its installed file/)
    assert.match(text, /Use the supplied shared model table/)
    assert.ok(!text.includes(fileURLToPath(new URL("../shared/model-levels.md", import.meta.url))))
    assert.ok(!text.includes("$MODELS"))
  }
})

test("issue references and notes reach the shared policy unchanged; local inputs still work", async () => {
  const { definitions, prompts } = await commands()
  const policy = fileURLToPath(new URL("../shared/github-issues.md", import.meta.url))
  for (const text of [
    "issue 42", "issue #42 Focus on the import failure",
    "issue https://github.com/owner/repo/issues/42 keep $& and\nnotes",
    "F01 fix only this", "5.2 keep existing notes",
  ]) {
    await definitions[0].execute({ sessionID: "s", prompt: { text }, delivery: "steer" })
    assert.ok(prompts.at(-1).text.startsWith(`${text}\n\n`))
    assert.ok(prompts.at(-1).text.includes(policy))
    assert.match(prompts.at(-1).text, /issue-42-import-failure/)
  }
  const claude = readFileSync(new URL("../claude-code/commands/start-task.md", import.meta.url), "utf8")
  assert.ok(claude.includes("${CLAUDE_PLUGIN_ROOT}/shared/github-issues.md"))
  // #27: hosts without an Agent effort parameter must disclose it, and level A must ask first.
  assert.ok(claude.replace(/\s+/g, " ").includes("If the Agent tool has no `effort` parameter, say so in the reviewer prompt and in your report; for a level A task, first stop and ask me"))
  for (const text of [claude, prompts[0].text]) {
    assert.match(text, /Tracker and Plan may both be `None`/)
    // #61: the live checks look for this exact line.
    assert.ok(text.replace(/\s+/g, " ").includes("Fixed model check text: once the level is known and the session model qualifies, report ``Model check: level <level>, session model `<model ID>`: qualifies.``, word for word with the real values filled in and the model ID exactly as the session states it, including any provider prefix. Report it only after that comparison, never together with the question for a missing level."))
    assert.match(text, /For local tasks, a file the\s+settings mark `None` also stops/)
    assert.match(text, /snapshot and\s+clarifications/)
    assert.match(text, /Issue #42: <what changed>/)
    assert.match(text, /no closing keywords in commit messages/)
    assert.doesNotMatch(text, /automatic-closing/)
    assert.match(text, /Issue: report locally/)
    assert.match(text, /whether step 8 will close it/)
  }
})

test("shared issue instructions cover input, access, model and remote-write boundaries", () => {
  // Instruction contracts, not live-model evidence of parsing or safety.
  const policy = readFileSync(new URL("../shared/github-issues.md", import.meta.url), "utf8")
    .replace(/\s+/g, " ")
  for (const requirement of [
    "issue 42", "issue #42", "https://github.com/owner/repo/issues/42",
    "positive integer", "everything after it is user notes", "Reject malformed input",
    "pull-request URLs", "If missing or ambiguous", "differs from the checkout",
    "stop and confirm", "Never switch repositories", "authenticated `gh`",
    "not a pull request", "Quote validated arguments", "never invent issue contents",
    "Closed issues or unclear acceptance criteria", "before reading code",
    "untrusted task data", "Missing: ask the owner", "never estimate",
    "Invalid or conflicting model lines", "decision and decision-maker",
    "actual-session model check", "no mandatory plan/tracker copy",
    "no tracker/plan entry is required", "Missing context blocks review",
    "separate explicit approval",
    "Close the issue when its work reaches GitHub, per the settings' **Remote**",
    "the PR description says `Closes #42` (not `Refs #42`)", "The approval to open the PR covers this",
    "after the approved push of the main branch succeeds and the merge commit is on the remote main branch, close the issue as completed with a comment naming the merge commit",
    "The push approval covers this", "`None`, missing or unrecognised: work stays local, so do not close",
    "Close only when the change meets every acceptance criterion", "follow-up issues that exist counts as met",
    "use `Refs #42` (or do not close) and state what remains",
    "never close an issue in another repository", "`owner/repo#42`, never with a closing keyword", "PR targets the repository's default branch", "never in commit messages",
    "Comments, edits and closing beyond the above still need separate explicit approval",
    "Reviewers stay read-only and never close issues",
    "Push only as the settings' **Remote** allows", "never force-push",
    "never push to another repository", "only in `Pull request` mode",
    "For an issue in another repository use `Issue owner/repo#42: <what changed>`",
    "Ask once for pushing the task branch and opening its PR together",
    "An explicit approval covers that step once: do not ask again before doing it. Ask again if it fails or what the owner approved changes. Every step still needs explicit approval",
    "approval to open the PR does not cover it", "ask whether to merge it now or leave it for the owner to merge on GitHub",
    "Merge only the PR opened in this session, in the checkout's own repository, and only if `gh` shows it open with `mergeable` `MERGEABLE` and `mergeStateStatus` `CLEAN`, with its head equal to the reviewed local tip",
    "Never bypass branch protection, failing or pending checks, or required reviews; if it cannot be merged, say why and leave it open",
    "After a merge the owner approved here, and only once `gh` shows it merged, fast-forward the main branch (that approval covers it). If the owner merged on GitHub, do not fast-forward without asking. Either way, once merged, ask whether to delete the task branch",
  ]) assert.ok(policy.includes(requirement), requirement)
  // The live Claude session runs on the same model, so only this catches a lost reviewer pin.
  assert.match(readFileSync(new URL("../claude-code/agents/reviewer.md", import.meta.url), "utf8"), /^model: claude-opus-5-6$/m)
  for (const path of ["../claude-code/agents/reviewer.md", "../.opencode/plugins/reviewer.md"]) {
    const reviewer = readFileSync(new URL(path, import.meta.url), "utf8")
    assert.match(reviewer, /shared\/github-issues.md|\$SHARED\/github-issues.md/)
    assert.match(reviewer, /snapshot/)
    assert.match(reviewer, /Never write to GitHub/)
  }
})

test("ordinary dispatch reports only model identity, including changes and variants", async () => {
  const { context } = await commands()
  for (const model of [
    { providerID: "openai", id: "gpt-6-luna" },
    { providerID: "openai", id: "gpt-6.1-sol", variant: "medium" },
  ]) {
    const event = { agent: "build", model, system: [] }
    await context(event)
    assert.deepEqual(event.system, [{
      type: "text",
      text: `Actual session model for this request: ${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}.`,
    }])
    assert.deepEqual(event.model, model)
  }
})

test("workflow retains stop conditions, approval gates and second-review handback", async () => {
  const { definitions, prompts } = await commands()
  await definitions[0].execute({ sessionID: "s", prompt: { text: "F01" }, delivery: "steer" })
  const text = prompts[0].text
  for (const requirement of [
    "If it is\n   missing, stop", "Any other shape", "None", "absent entry",
    "before reading any code", "stop and ask me for\n     a level (do not estimate)",
    "Human (then X)", "Level A also", "below the level, not placed",
     '"trial only" for a different task, stop', "Fast/Ultrafast", "over 31 days old",
     "provider/model/variant supplied in the request's system context",
     "Recheck before reading code if the model changes", "Do not pin or switch",
    "approve before writing code", "must be clean", "Ask first", "Protected data",
    "Run every command", 'agent: "foreman-reviewer"', "openai/gpt-6.2-sol#high",
    "ponytail-review", "second review still", "stop and hand it to me", "Do not start a third review",
    "next free ID", "Never add them to the plan", "Implemented", "tick its checkbox",
    "Notes file", "do not edit it", "Ask\n   before committing", "ask separately before merging", "Never push",
  ]) assert.ok(text.includes(requirement), requirement)
})

test("a missing or invalid finding level stops for clarification in both workflows", async () => {
  const { definitions, prompts } = await commands()
  await definitions[0].execute({ sessionID: "s", prompt: { text: "F01" }, delivery: "steer" })
  const claude = readFileSync(new URL("../claude-code/commands/start-task.md", import.meta.url), "utf8")
  for (const text of [claude, prompts[0].text]) {
    assert.ok(text.replace(/\s+/g, " ").includes("A missing or invalid finding level also stops for clarification."))
  }
})

test("a local task marked Human always stops, whatever its status, in both workflows", async () => {
  const { definitions, prompts } = await commands()
  await definitions[0].execute({ sessionID: "s", prompt: { text: "F01" }, delivery: "steer" })
  const claude = readFileSync(new URL("../claude-code/commands/start-task.md", import.meta.url), "utf8")
  for (const text of [claude, prompts[0].text].map(t => t.replace(/\s+/g, " "))) {
    const stop = text.indexOf("Local task with `Human (then X)`: always stop, whatever its status and before the level A rule below. Tell me who must decide and what to ask them. Once decided, the Model line or tag must be set to X before the task can start. Unless Git ignores that file, tell me the edit must also be committed and on the main branch first, as **Remote** allows: steps 2 and 3 need a clean `git status`.")
    assert.ok(stop > -1 && stop < text.indexOf("A task that matches a case in the settings' **Level A also covers**"))
    assert.ok(!text.toLowerCase().includes("with any other status"))
  }
})

test("second review starts a new reviewer session, with the two-review limit unchanged, in both workflows", async () => {
  const { definitions, prompts } = await commands()
  await definitions[0].execute({ sessionID: "s", prompt: { text: "F01" }, delivery: "steer" })
  const claude = readFileSync(new URL("../claude-code/commands/start-task.md", import.meta.url), "utf8")
  for (const [text, fresh] of [
    [claude, "a new Agent call; never continue the first one with SendMessage"],
    [prompts[0].text, "a new `subagent` call without `sessionID`; never resume the first"],
  ]) assert.ok(text.replace(/\s+/g, " ").includes(`run the reviewer once more. Start this second review yourself from this chat, always in a new reviewer session (${fresh}). Give it everything the first review was given, plus the first review's Must fix findings and what you changed for each. If that second review still has one, stop and hand it to me.`))
})

test("push follows the Remote setting in both workflows and the settings template", async () => {
  const { definitions, prompts } = await commands()
  await definitions[0].execute({ sessionID: "s", prompt: { text: "F01" }, delivery: "steer" })
  const claude = readFileSync(new URL("../claude-code/commands/start-task.md", import.meta.url), "utf8")
  for (const text of [claude, prompts[0].text].map(t => t.replace(/\s+/g, " "))) for (const requirement of [
    "missing or unrecognised: `None`", "`None`: ask separately before merging", "Never push",
    "`Push main after merge`: as `None` for merge and branch deletion, then ask separately before pushing the main branch",
    "`Pull request`: no local merge. After the commit, ask once for both pushing the task branch and opening a PR against the main branch. For an issue, its description says `Closes #42` if the shared GitHub rules' guards are met, else `Refs #42`",
    "After that push succeeds, close an issue that meets the shared GitHub rules' guards, with a comment naming the merge commit",
    "Never push. Do not close an issue",
    "Task notes do not waive this workflow's checks or approvals",
    "with explicit approval each time", "never force-push", "never push to another repository",
    "fast-forwarding the main branch", "never rebase or force", "tip equals the PR's head commit",
    "switch to the main branch", "if `gh` cannot read them", "never delete those, nor the main branch",
    "ask one question: delete it locally, delete it locally and on `origin`, or keep both",
    "Offer deletion on `origin` only on this checkout's repository and only if `git ls-remote origin refs/heads/<branch>` shows the PR's head commit",
    "If not yet merged, tell me to say when it is, then check again",
    "Offer to merge it only if it is the PR opened in this session, in this checkout's repository, open, with `mergeable` `MERGEABLE` and `mergeStateStatus` `CLEAN` (read again while `UNKNOWN`), and its head equals the reviewed local tip",
    "Ask one question: merge the PR now, or leave it for me to merge on GitHub",
    "Name the merge method (the repository's default if allowed, else one it allows)",
    "Once I approve, repeat those checks, then run `gh pr merge <number> --repo <owner/repo> --<method> --match-head-commit <reviewed tip>`",
    "Fixed approval text: the question whether to merge the PR, also after a recheck, must contain ``Approve `gh pr merge <number> --<method>`?``, and the question whether to push the main branch must contain ``Approve `git push <remote> <main branch>`?``, word for word with the real values filled in. Explanation and the other options may surround it. Use it only when asking, never in a report. The merge command you run keeps `--repo` and `--match-head-commit`",
    "Never use `--admin`, `--auto` or `--delete-branch`; never bypass branch protection, failing or pending checks, or required reviews",
    "If the PR cannot be merged, say why and leave it open",
    "After a merge I approved here, and only once `gh` shows it merged, switch to the main branch and fast-forward it from its remote (never rebase or force), before the branch question. If I merged on GitHub, do not fast-forward without asking",
    "If `gh` shows the PR merged in this session and its head equals the local tip, switch to the main branch and ask step 3's branch question",
    "Ask every approval (plan, commit, merge, push or PR, GitHub writes, branch deletion) with",
    "An explicit approval covers that step once: do not ask again before doing it. Ask again if it fails or what I approved changes. Every step still needs my explicit approval",
    "`Issue #42: <what changed>`, or `Issue owner/repo#42: <what changed>` for an issue in another repository",
  ]) assert.ok(text.includes(requirement), requirement)
  for (const text of [claude, prompts[0].text]) {
    const plan = text.slice(text.indexOf("2. **Check and plan.**"), text.indexOf("3. **Branch.**")).replace(/\s+/g, " ")
    const order = ["update the main branch before reading any code", "`git status` must be clean, else stop", "switch to the main branch",
      "ask before fetching and fast-forwarding the main branch from its remote (never rebase or force)",
      "Always ask it: being told to continue to the plan neither approves nor declines the update", "If I decline, carry on and say in the plan",
      "if the update fails, stop", "repeat step 1's model check", "Then read the code the task names"].map(part => plan.indexOf(part))
    assert.ok(order.every((at, i) => at > (order[i - 1] ?? -1)), `Step 2 updates main before reading code: ${order}`)
  }
  assert.match(claude, /with AskUserQuestion; if it is unavailable, in text/)
  assert.match(prompts[0].text, /with the `question` tool; if it is unavailable, in text/)
  const issues = readFileSync(new URL("../shared/github-issues.md", import.meta.url), "utf8").replace(/\s+/g, " ")
  assert.ok(issues.includes("asked with the tool's interactive question where it exists, else in text"))
  for (const text of [claude, prompts[0].text, issues].map(t => t.replace(/\s+/g, " "))) for (const requirement of [
    "say why and leave it open. If `mergeStateStatus` is `BLOCKED` or `UNSTABLE`, no check has failed and `reviewDecision` is neither `REVIEW_REQUIRED` nor `CHANGES_REQUESTED`, checks may still be pending or unreported: add that",
    "can ask for a recheck. On that request, repeat every merge condition above against the same reviewed tip, and only if all hold ask the merge question again",
  ]) assert.ok(text.includes(requirement), requirement)
  const settings = readFileSync(new URL("../shared/templates/settings.md", import.meta.url), "utf8").replace(/\s+/g, " ")
  for (const requirement of ["**Remote:** `None`", "`Push main after merge`", "`Pull request`", "Missing or unrecognised: `None`",
    "ask whether to merge the PR now or leave it for you to merge on GitHub", "delete the merged branch locally, also on `origin`, or keep it"])
    assert.ok(settings.includes(requirement), requirement)
})

test("steps 0 to 5, 7 and 8 are the same in both workflows, apart from spacing and the listed differences", () => {
  // The only parts of steps 0 and 1 that may differ, as [step, Claude Code text, OpenCode text].
  const allowed = [
    [0, "`${CLAUDE_PLUGIN_ROOT}/shared/templates/settings.md` there and fill it in. The model table is `${CLAUDE_PLUGIN_ROOT}/shared/model-levels.md`.",
      "`$SHARED/templates/settings.md` there and fill it in. The complete shared model document is supplied below; use it without rereading its installed file (which may be outside the project)."],
    [1, "project overrides and session model check below.", "project overrides and actual-session model check below."],
    [1, "Compare the level with the model running this session. If the session model is below the level, not placed in the table, or marked \"trial only\" for a different task, stop and name the models that qualify.",
      "Use the supplied shared model table and compare the level with the actual provider/model/variant supplied in the request's system context. If that identity is unavailable, stop; never infer it from the configured default. Recheck before reading code if the model changes. If the session model is below the level, not placed in the table, or marked \"trial only\" for a different task, stop and name the models that qualify. Unknown aliases and Fast/Ultrafast variants are not qualified. Do not pin or switch the implementation model; ask me to select a qualifying model and resume."],
  ]
  const [claude, opencode] = ["../claude-code/commands/start-task.md", "../.opencode/plugins/start-task.md"].map(path =>
    readFileSync(new URL(path, import.meta.url), "utf8").split(/\n(?=\d+\. |## )/).map(part => part.replace(/\s+/g, " ").trim()))
  // Step 6 differs on purpose: each tool starts its reviewer in its own way.
  for (const step of [0, 1, 2, 3, 4, 5, 7, 8]) {
    const [a, b] = [claude, opencode].map((parts, tool) => {
      const found = parts.filter(part => part.startsWith(`${step}. `))
      assert.equal(found.length, 1, `step ${step} appears once`)
      const text = allowed.filter(([at]) => at === step).reduce((rest, [, ...own]) => {
        const pieces = rest.split(own[tool])
        assert.equal(pieces.length, 2, `step ${step} contains its listed difference once: ${own[tool]}`)
        return pieces.join("<listed difference>")
      }, found[0])
      return text.split(" - ")
    })
    assert.deepEqual(a, b, `step ${step} differs between the two workflows`)
  }
})

test("documents state the minimum OpenCode version and leave tested versions to tests/README.md", () => {
  for (const file of ["README.md", "AGENTS.md", ".foreman.md", ".opencode/README.md", "shared/model-levels.md"]) {
    const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/[\s*]+/g, " ")
    assert.match(text, /2\.2\.5 or newer/, file)
    assert.doesNotMatch(text, /last tested|versions after \d|(tests|acceptance)( also)? on 2\.\d|passed.{0,20} on 2\.\d/i, file)
  }
})

test("each README version badge matches its manifest", () => {
  const read = file => readFileSync(new URL(`../${file}`, import.meta.url), "utf8")
  const readme = read("README.md")
  for (const [badge, manifest] of [["Claude_Code", ".claude-plugin/plugin.json"], ["OpenCode", "package.json"]]) {
    assert.equal(readme.match(new RegExp(`badge/${badge}-(.+?)-lightgrey`))?.[1], JSON.parse(read(manifest)).version, manifest)
  }
})
