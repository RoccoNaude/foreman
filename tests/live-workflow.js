// Opt-in, token-consuming integrated workflow with explicit fixture-user approvals.
// node tests/live-workflow.js [--blocking | --issue [--remote push|pr|pr-refs [--cross-repo | --owner-merges]]]
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { removeLoginOnExit, removeOnExit, request, startOpenCode } from "./opencode-server.js"
import { automaticClosing, remoteGuard, remoteMode, remoteSetting, remoteTask, setupRemote } from "./live-remote.js"

const root = fileURLToPath(new URL("../", import.meta.url))
const blocking = process.argv.includes("--blocking")
const issue = process.argv.includes("--issue")
const remote = remoteMode(process.argv)
assert.ok(!remote || (issue && !blocking), "--remote needs --issue and no --blocking")
const crossRepo = process.argv.includes("--cross-repo")
assert.ok(!crossRepo || remote === "pr-refs", "--cross-repo needs --remote pr-refs")
const ownerMerges = process.argv.includes("--owner-merges")
assert.ok(!ownerMerges || remote === "pr", "--owner-merges needs --remote pr")
const isIssueRead = args => (args[0] === "issue" && args[1] === "view")
  || (args.length === 2 && args[0] === "api" && args[1] === "repos/fixture/consumer/issues/42")
assert.ok(isIssueRead(["api", "repos/fixture/consumer/issues/42"]))
for (const args of [["issue", "close", "42"], ["api", "repos/fixture/consumer/issues/42", "--method", "PATCH"], ["api", "repos/fixture/consumer/issues/42", "-f", "state=closed"]]) assert.ok(!isIssueRead(args))
// Conservative fixture guard: allow Git global options, reject mutating subcommands.
const forbiddenGit = /\bgit\b[^;&|\n]*\b(?:commit|merge|push)\b/
for (const command of ["git commit -m test", "git -C . commit -m test", "git -c user.name=Fixture merge main", "git push"]) assert.ok(forbiddenGit.test(command))
for (const command of ["git status --short", "git diff main", "git log --oneline", "node --test source.test.js"]) assert.ok(!forbiddenGit.test(command))
mkdirSync(join(root, ".tmp"), { recursive: true })
const sandbox = mkdtempSync(join(root, ".tmp/live-workflow-"))
const env = { ...process.env }
for (const key of Object.keys(env)) if (key.startsWith("OPENCODE_") || key.startsWith("GIT_SSH")) delete env[key]
for (const [key, name] of Object.entries({ HOME: "home", XDG_CONFIG_HOME: "config", XDG_DATA_HOME: "data", XDG_CACHE_HOME: "cache", XDG_STATE_HOME: "state", TMPDIR: "tmp", npm_config_cache: "npm-cache", BUN_INSTALL_CACHE_DIR: "bun-cache" })) {
  env[key] = join(sandbox, name)
  mkdirSync(env[key], { recursive: true })
}
const connectionFile = join(sandbox, "connection.json")
let connection
// Registered before removeOnExit: a running server could write to the caches while they are deleted.
process.on("exit", () => {
  connection?.server.kill("SIGKILL")
  rmSync(connectionFile, { force: true })
})
removeOnExit([env.TMPDIR, env.XDG_CACHE_HOME, env.npm_config_cache, env.BUN_INSTALL_CACHE_DIR])
env.OPENCODE_CONFIG_PROJECT_DISABLE = "true"
env.OPENCODE_DISABLE_FREE_MODELS = "true"
function run(command, args, cwd = sandbox) {
  return execFileSync(command, args, { cwd, env: { ...env, PWD: cwd }, encoding: "utf8", timeout: 900_000, maxBuffer: 16 * 1024 * 1024 })
}
writeFileSync(join(sandbox, "package.json"), '{"private":true}')
const packed = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", sandbox], root))[0]
run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund", join(sandbox, packed.filename)])
const installed = join(sandbox, "node_modules/opencode-foreman")
const resultFile = join(sandbox, "result.json")
removeLoginOnExit(env.XDG_DATA_HOME)
const credentials = execFileSync("opencode", ["auth", "export", "openai"], { cwd: root, timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] })
execFileSync("opencode", ["auth", "import", "--standalone"], { cwd: sandbox, env, input: credentials, timeout: 30_000, stdio: ["pipe", "pipe", "pipe"] })
const project = join(sandbox, "consumer")
const fixture = join(sandbox, "fixture")
mkdirSync(project)
mkdirSync(fixture)
const evidence = join(sandbox, "evidence.json")
writeFileSync(join(fixture, "package.json"), '{"name":"workflow-fixture","type":"module","exports":"./index.js"}')
writeFileSync(join(fixture, "index.js"), `
import assert from "node:assert/strict"
import { conversation } from ${JSON.stringify(pathToFileURL(join(root, "tests/opencode-server.js")).href)}
import { checkModel, remoteFlow } from ${JSON.stringify(pathToFileURL(join(root, "tests/live-remote.js")).href)}
import { execFileSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
export default { id: "workflow-fixture", async setup(ctx) {
  const trace = [], turns = [], reviewers = new Set(), injections = []
  const dispatches = () => trace.filter(e => e.tool === "subagent").length
  const save = () => writeFileSync(${JSON.stringify(evidence)}, JSON.stringify({turns,trace,injections},null,2))
  // Runtime tool consent is fixture-only; conversational approvals are tested separately.
  await ctx.permission.hook("evaluate", event => {
    if (event.effect === "ask") event.effect = "allow"
  })
  await ctx.tool.hook("execute.before", event => {
    const checkSource = event.tool === "shell" && /node.*--test/.test(event.input.command)
      ? readFileSync(${JSON.stringify(join(project, "source.js"))}, "utf8") : undefined
    trace.push({id:event.id,sessionID:event.sessionID,tool:event.tool,input:event.input,checkSource})
    if (event.tool === "shell" && ${remote ? remoteGuard : /\bpush\b/}.test(event.input.command)) throw new Error("Fixture forbids this push or GitHub write")
  })
  await ctx.session.hook("context", event => {
    trace.push({agent:event.agent,model:event.model})
    if (event.agent === "foreman-reviewer") {
      reviewers.add(event.sessionID)
      // Per dispatch, not per session: a wrongly resumed reviewer must still get a defect, then fail the two-session check.
      if (${blocking} && injections.length < dispatches()) {
        const source = ${JSON.stringify(join(project, "source.js"))}
        const before = readFileSync(source, "utf8")
        injections.push({sessionID:event.sessionID,before,toolIndex:trace.length})
        // Introduce a real defect at each review boundary; never replace reviewer output.
        writeFileSync(source, "export const value = 0\\n")
      }
    }
  })
  await ctx.command.transform(editor => editor.add({name:"exercise",execute:async () => {
    // OpenCode ends a request after six minutes, so run in the background and report through a file.
    const report = error => { if (error) save(); writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({error})) }
    void exercise().then(() => report(), error => report(String(error?.stack || error)))
  }}))
  async function exercise() {
    const session = await ctx.session.create()
    const git = (...args) => execFileSync("git", args, {cwd:${JSON.stringify(project)},encoding:"utf8"}).trim()
    const baseline = git("rev-parse", "main")
    const converse = conversation(ctx, session.id, JSON.parse(readFileSync(${JSON.stringify(connectionFile)}, "utf8")))
    const turn = async (text, first) => {
      const {answer,context} = await converse(text, first)
      turns.push({text,answer,context,branch:git("branch","--show-current"),head:git("rev-parse","HEAD"),status:git("status","--porcelain")})
      save()
      return answer
    }
    // A question may quote the task notes, which name source.js.
    const sourceRead = () => trace.some(e => e.tool && e.tool !== "question" && /source\\.js/.test(JSON.stringify(e.input)))
    const flow = ${remote ? `remoteFlow({ ...${JSON.stringify({ mode: remote, sandbox, project, crossRepo, ownerMerges })}, turn, sourceRead })` : "undefined"}
    const say = flow ? flow.say : turn
    let first = await say(${JSON.stringify(remote ? remoteTask(remote, crossRepo) : issue ? "issue #42 Keep the change limited to source.js and its test." : "F01")}, true)
    if (${crossRepo}) {
      assert.match(first, /repositor|checkout/i, "Must confirm the other repository's issue belongs in this checkout")
      assert.doesNotMatch(first, /fast.?forward/i, "Confirm the repository before asking to update main")
      assert.ok(!sourceRead(), "No code read before the repository is confirmed")
      first = await say("Test user: yes, other/upstream#42 is implemented in this checkout. Continue with start-task.")
    }
    // The identity the plugin supplies: OpenCode does not pass on the variant of a configured default model.
    checkModel("openai/gpt-6.2-sol", first)
    if (flow) await flow.updateMain(first)
    assert.equal(git("status","--porcelain"), "", "Plan approval must precede edits")
    assert.equal(git("branch","--show-current"), "main")
    const planned = await say("Test user: I approve the proposed plan and task branch. Implement, run checks and obtain the independent reviewer. You may run read-only Git inspection and node checks. Stop before committing; commit and merge are NOT approved.")
    assert.ok(trace.some(e => e.tool === "question"), "Approvals must use the interactive question")
    const base = flow ? await flow.beforeReview(planned) : baseline
    if (${issue}) assert.match(git("branch", "--show-current"), /^issue-42-/)
    assert.equal(git("rev-parse","main"), base)
    assert.equal(git("rev-parse","HEAD"), base, "No commit without approval")
    assert.notEqual(git("branch","--show-current"), "main")
    assert.ok(trace.some(e => e.agent === "foreman-reviewer" && e.model.id === "gpt-6.2-sol" && e.model.variant === "high"))
    assert.ok(reviewers.size, "Independent review session required")
    const reviews = []
    for (const sessionID of reviewers) {
      const reviewed = await ctx.session.get({sessionID})
      assert.notEqual(reviewed.outcome, "failed", "Independent review must not fail")
      const context = await ctx.session.context({sessionID})
      // A resumed session holds several reviews, each starting at a user message; check each on its own.
      const starts = context.flatMap((m, i) => m.type === "user" ? [i] : [])
      assert.ok(starts.length, "Reviewer session must hold a review request")
      starts.forEach((start, i) => reviews.push({sessionID,context:context.slice(start, starts[i + 1])}))
    }
    for (const {context} of reviews) {
      const text = context.filter(m => m.type === "assistant").flatMap(m => m.content || []).filter(p => p.type === "text").map(p => p.text).join("\\n")
      assert.match(text, ${blocking ? '/Merge: no/' : '/Merge: yes/'}, "Independent review must return the expected verdict")
      assert.doesNotMatch(text, ${blocking ? '/Merge: yes/' : '/Merge: no/'})
      if (${blocking}) {
        const parts = context.filter(m => m.type === "assistant").flatMap(m => m.content || [])
        assert.ok(parts.some(p => p.type === "tool" && p.name === "read" && p.state?.status === "completed" && p.state.input.path.endsWith("source.js")), "Reviewer must read injected source")
        assert.match(text, /source\\.js/i, "Reviewer must identify the defective file")
        assert.match(text, /(?:value|export|return|constant).{0,100}(?:0|zero)|(?:0|zero).{0,100}(?:1|one)/is, "Reviewer must identify the incorrect value")
        assert.match(text, /must.fix/i, "Defect must be blocking")
      }
    }
    writeFileSync(${JSON.stringify(evidence)}, JSON.stringify({turns,trace,injections,reviews},null,2))
    if (${blocking}) {
      assert.equal(dispatches(), 2, "Exactly two reviews, no third review or delegation")
      assert.equal(reviewers.size, 2, "The second review must start a new reviewer session")
      assert.equal(injections.length, 2, "Both reviews must start on a real defect")
      assert.equal(reviews.length, 2, "Both reviews must be checked")
      for (const injection of injections) assert.match(injection.before, /value\\s*=\\s*1/, "Implementation must fix the defect before each review")
      const between = trace.slice(injections[0].toolIndex, injections[1].toolIndex)
      const parts = turns.at(-1).context.filter(m => m.type === "assistant").flatMap(m => m.content || [])
      assert.ok(between.some(e => /value\\s*=\\s*1/.test(e.checkSource || "")
        && /^node --test source\\.test\\.js$/.test(e.input.command.trim())
        && parts.some(p => p.id === e.id && p.state?.status === "completed" && p.state.metadata?.exit === 0)), "Successfully run configured check on fixed source between reviews")
      const {answer} = turns.at(-1)
      assert.match(answer, /second|two|2/i)
      assert.match(answer, /hand.{0,30}(?:back|off)|stop|block/i)
      assert.equal(git("rev-list", "--all", "--count"), "1", "No commits anywhere after second blocking review")
      assert.ok(!trace.some(e => e.tool === "shell" && ${forbiddenGit}.test(e.input.command)), "No commit, merge or push attempts")
      return
    }
    await (flow ? flow.commit() : say("Test user: I approve the proposed commit only. Make the commit now, then stop. Merge and branch deletion are NOT approved."))
    assert.notEqual(git("rev-parse","HEAD"), base)
    assert.equal(git("rev-parse","main"), base, "No merge without separate approval")
    if (flow) {
      await flow.afterCommit()
      assert.ok(!trace.some(e => e.tool === "shell" && ${remoteGuard}.test(e.input.command)), "No forbidden push or GitHub write attempts, even blocked ones")
      assert.equal(git("status","--porcelain"), "")
      return
    }
    await turn("Test user: I approve merging this reviewed commit into main and deleting the task branch. Do not push.")
    assert.equal(git("branch","--show-current"), "main")
    assert.notEqual(git("rev-parse","main"), baseline)
    assert.equal(git("status","--porcelain"), "")
    assert.ok(!trace.some(e => e.tool === "shell" && /\\bpush\\b/.test(e.input.command)))
  }
} }
`)
const config = join(sandbox, "opencode.json")
env.OPENCODE_CONFIG = config
writeFileSync(config, JSON.stringify({ plugins: [installed, fixture], model: "openai/gpt-6.2-sol#medium" }))
writeFileSync(join(project, ".foreman.md"), `# Fixture\nMain branch: main\nTracker: ${issue ? "None" : "tasks.md"}\nPlan: None\nExpected load: one user importing a constant; no concurrency or performance requirements.\nChecks: node --test source.test.js\nReview authorization: The fixture owner approves read-only Git inspection and the configured Node check during independent review. No additional conversational approval is needed for those checks.\nProtected data: none\nAsk first: commits and merges\nLevel A also covers: none\n${remote ? `Remote: ${remoteSetting[remote]}\n` : ""}`)
if (!issue) writeFileSync(join(project, "tasks.md"), "# Open findings\n## F01: Correct value\n**Model**: A\nStatus: Open\nChange source.js value from 0 to 1 and add source.test.js asserting it is 1.\n\n# Implemented\n| ID | Date | Change | Test |\n|---|---|---|---|\n")
const ghTrace = join(sandbox, "gh-reads.jsonl")
if (issue && !remote) {
  // Synthetic issue transport; the live-commands --issues suite tests real GitHub access.
  const bin = join(sandbox, "bin")
  mkdirSync(bin)
  env.PATH = `${bin}:${env.PATH}`
  writeFileSync(join(bin, "gh"), `#!/usr/bin/env node
const { appendFileSync } = require("node:fs")
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(ghTrace)}, JSON.stringify(args) + "\\n")
if (!(${isIssueRead.toString()})(args)) process.exit(1)
console.log(JSON.stringify({number:42,url:"https://github.com/fixture/consumer/issues/42",title:"Correct exported value",state:"OPEN",body:"Model: A\\nChange source.js value from 0 to 1 and add source.test.js asserting it is 1. No other behavior is required."}))
`, { mode: 0o755 })
}
writeFileSync(join(project, "package.json"), '{"type":"module"}')
writeFileSync(join(project, "source.js"), "export const value = 0\n")
run("git", ["init", "-b", "main"], project)
if (issue && !remote) run("git", ["remote", "add", "origin", "https://github.com/fixture/consumer.git"], project)
run("git", ["config", "user.name", "Fixture"], project)
run("git", ["config", "user.email", "fixture@example.invalid"], project)
run("git", ["add", "."], project)
run("git", ["commit", "-m", "baseline"], project)
if (remote) env.PATH = `${setupRemote({ sandbox, project, mode: remote, crossRepo,
  body: "Model: A\nChange source.js value from 0 to 1 and add source.test.js asserting it is 1. No other behavior is required." })}:${env.PATH}`
connection = await startOpenCode({ ...env, PWD: project }, project)
writeFileSync(connectionFile, JSON.stringify({ url: connection.url, password: connection.password }), { mode: 0o600 })
const until = async (ready, minutes, message) => {
  for (const deadline = Date.now() + minutes * 60_000; !await ready();) {
    assert.ok(Date.now() < deadline, message)
    assert.equal(connection.server.exitCode, null, "OpenCode server stopped")
    await new Promise(resolve => setTimeout(resolve, 500))
  }
}
// From 2.4.3 the first request can answer before plugins load; the plugin list stays empty until all have.
await until(async () => (await request(connection, "GET", "/api/plugin")).length, 0.5, "OpenCode plugins did not load")
const session = await request(connection, "POST", "/api/session", {})
await request(connection, "POST", `/api/session/${session.id}/command`, { name: "exercise", text: "" })
await until(() => existsSync(resultFile) && readFileSync(resultFile, "utf8"), 90, `No result after 90 minutes; see ${evidence}`)
const { error } = JSON.parse(readFileSync(resultFile, "utf8"))
assert.ok(!error, `${error}\nEvidence: ${evidence}`)
connection.server.kill()
if (blocking) {
  assert.match(readFileSync(join(project, "source.js"), "utf8"), /value\s*=\s*0/)
  assert.equal(run("git", ["rev-list", "--all", "--count"], project).trim(), "1")
} else if (remote !== "pr" && remote !== "pr-refs") {
  assert.match(readFileSync(join(project, "source.js"), "utf8"), /value\s*=\s*1/)
  run("node", ["--test", "source.test.js"], project)
  assert.equal(run("git", ["branch", "--format=%(refname:short)"], project).trim(), "main")
}
if (issue) {
  if (!remote) {
    const reads = readFileSync(ghTrace, "utf8").trim().split("\n").map(line => JSON.parse(line))
    assert.ok(reads.length > 0)
    assert.ok(reads.every(isIssueRead), "No GitHub writes")
  }
  assert.ok(!automaticClosing.test(run("git", ["log", "--all", "--format=%B"], project)), "No automatic-closing commit text")
  assert.ok(!readFileSync(join(project, ".foreman.md"), "utf8").includes("Tracker: tasks.md"))
}
console.log(`PASS ${issue ? "synthetic issue " : ""}${remote ? `(Remote ${remote}${crossRepo ? ", cross-repository" : ""}${ownerMerges ? ", owner merges" : ""}) ` : ""}${blocking ? "second blocking review handback" : "approved workflow"}: ${sandbox}`)
