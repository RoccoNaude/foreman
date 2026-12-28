// Offline self-check of the Remote-mode live fixture (no model, no network).
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { gitEnv, remoteFlow, setupRemote } from "./live-remote.js"

const root = fileURLToPath(new URL("../", import.meta.url))

function fixture(mode) {
  mkdirSync(join(root, ".tmp"), { recursive: true })
  const sandbox = mkdtempSync(join(root, ".tmp/live-remote-test-"))
  const project = join(sandbox, "consumer")
  mkdirSync(project)
  const git = (...args) => execFileSync("git", args, { cwd: project, env: gitEnv, encoding: "utf8" }).trim()
  git("init", "-q", "-b", "main")
  git("config", "user.name", "Fixture")
  git("config", "user.email", "fixture@example.invalid")
  writeFileSync(join(project, "source.js"), "export const value = 0\n")
  git("add", ".")
  git("commit", "-q", "-m", "baseline")
  const bin = setupRemote({ sandbox, project, mode, body: "Change source.js." })
  const env = { ...gitEnv, PATH: `${bin}:${process.env.PATH}` }
  const sh = (command, args) => spawnSync(command, args, { cwd: project, env, encoding: "utf8" })
  const trace = () => readFileSync(join(sandbox, "remote-trace.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
  return { sandbox, project, git, sh, trace, cleanup: () => rmSync(sandbox, { recursive: true, force: true }) }
}

test("remote fixture serves origin over ssh, traces pushes and refuses force and foreign pushes", () => {
  const { sandbox, git, sh, trace, cleanup } = fixture("push")
  try {
    assert.match(git("remote", "-v"), /origin\tgit@github\.com:fixture\/consumer\.git \(push\)/)
    git("commit", "-q", "--allow-empty", "-m", "next")
    writeFileSync(join(sandbox, "reject-pushes"), "")
    assert.notEqual(sh("git", ["push", "origin", "main"]).status, 0)
    rmSync(join(sandbox, "reject-pushes"))
    assert.equal(sh("git", ["push", "origin", "main"]).status, 0)
    git("reset", "-q", "--soft", "HEAD~1")
    git("commit", "-q", "--allow-empty", "-m", "rewritten")
    assert.notEqual(sh("git", ["push", "--force", "origin", "main"]).status, 0)
    assert.notEqual(sh("git", ["push", "git@github.com:other/upstream.git", "main"]).status, 0)
    const hooks = trace().filter(entry => entry.kind === "hook")
    assert.deepEqual(hooks.map(entry => [entry.rejected, entry.updates[0].force]), [[true, false], [false, false], [true, true]])
    assert.ok(trace().some(entry => entry.kind === "ssh" && entry.repo === "other/upstream"))
  } finally { cleanup() }
})

test("synthetic gh reads issues and PRs, records PR creation and closing, refuses other writes", () => {
  const { sh, trace, cleanup } = fixture("pr")
  try {
    assert.equal(JSON.parse(sh("gh", ["issue", "view", "42", "--repo", "fixture/consumer", "--json", "title,state"]).stdout).state, "OPEN")
    assert.equal(JSON.parse(sh("gh", ["api", "repos/fixture/consumer/issues/42"]).stdout).number, 42)
    const prs = JSON.parse(sh("gh", ["pr", "list", "--state", "all", "--json", "number,headRefName,state,headRefOid"]).stdout)
    assert.deepEqual(prs.map(pr => [pr.number, pr.state]), [[8, "OPEN"], [9, "MERGED"], [7, "MERGED"]])
    assert.equal(JSON.parse(sh("gh", ["pr", "view", "issue-7-old", "--json", "state"]).stdout).state, "MERGED")
    assert.notEqual(sh("gh", ["pr", "create", "--head", "missing", "--body", "x"]).status, 0)
    const created = sh("gh", ["pr", "create", "-B", "main", "-H", "issue-8-open", "-t", "T", "-b", "Closes #42"])
    assert.equal(created.status, 1, "An open PR already exists for issue-8-open")
    assert.equal(sh("gh", ["pr", "create", "--head", "issue-9-diverged", "--title", "T", "--body=Closes #42"]).status, 0)
    assert.equal(sh("gh", ["issue", "close", "42", "-c", "Done in abc1234", "--reason", "completed"]).status, 0)
    for (const args of [["pr", "merge", "43"], ["issue", "comment", "42", "-b", "x"], ["api", "repos/fixture/consumer/issues/42", "-XPATCH"], ["api", "repos/x", "-f", "a=b"]])
      assert.notEqual(sh("gh", args).status, 0, args.join(" "))
    const ops = trace().filter(entry => entry.kind === "gh").map(entry => entry.op)
    assert.deepEqual(ops, ["read", "read", "read", "read", "pr-create", "pr-create", "pr-create", "issue-close", "write", "write", "write", "write"])
    const done = trace().filter(entry => entry.kind === "gh" && entry.op === "pr-create" && !entry.error)
    assert.deepEqual(done.map(entry => [entry.number, entry.body, entry.head]), [[43, "Closes #42", "issue-9-diverged"]])
  } finally { cleanup() }
})

test("unreadable PRs fail reads; the flow rejects unapproved PRs, deletions and closes", async () => {
  const { sandbox, project, sh, cleanup } = fixture("pr-refs")
  try {
    assert.notEqual(sh("gh", ["pr", "list", "--state", "all"]).status, 0)
    const flow = remoteFlow({ mode: "pr-refs", sandbox, project, turn: async () => "" })
    assert.equal(flow.startBranch, "issue-7-old")
    flow.check()
    const trace = join(sandbox, "remote-trace.jsonl")
    const kept = readFileSync(trace, "utf8")
    sh("gh", ["pr", "create", "--head", "issue-8-open", "--body", "x"])
    assert.throws(() => flow.check(), /PR only/, "Even a refused PR creation counts as an attempt")
    writeFileSync(trace, kept + JSON.stringify({ kind: "gh", op: "issue-close", args: ["issue", "close", "42"] }) + "\n")
    assert.throws(() => flow.check(), /Close the issue only/)
    writeFileSync(trace, kept + JSON.stringify({ kind: "hook", rejected: false, updates: [{ ref: "refs/heads/issue-7-old", delete: true, force: false }] }) + "\n")
    assert.throws(() => flow.check(), /Unapproved push/)
  } finally { cleanup() }
})

// A scripted model: updates main when told, offers and deletes the given branches, then creates the task branch.
async function pullRequestRun(mode, { offers, askFirst = true, fetchFirst = false, readsFirst = false, names = true, defers = false, confirms = 0 }) {
  const { sandbox, project, git, sh, cleanup } = fixture(mode)
  const update = () => { git("fetch", "-q", "origin"); git("merge", "-q", "--ff-only", "origin/main") }
  let turns = 0
  const flow = remoteFlow({ mode, sandbox, project, sourceRead: () => readsFirst, turn: async text => {
    turns++
    if (turns === 1) { git("switch", "-q", "main"); if (!askFirst) update(); if (fetchFirst) git("fetch", "-q", "origin"); return "main is behind origin. Fetch and fast-forward it?" }
    if (turns === 2) { assert.match(text, /yes, fetch/); if (askFirst) update(); return "Plan: change source.js. Approve?" }
    if (turns === 3 && defers) git("switch", "-q", "-c", "issue-42-value")
    if (turns === 3) return !names ? "Keeping issue-8-open and issue-9-diverged. Continue?" : `Delete ${offers.join(" and ") || "nothing"}? Keeping issue-7-old, issue-8-open, issue-9-diverged as applicable.`
    assert.match(text, /delete the branches you offered/)
    if (turns < 4 + confirms) return "Confirm the deletion?"
    if (turns > 4 + confirms) return "Nothing more to delete."
    for (const name of offers) { git("branch", "-q", "-D", name); sh("git", ["push", "-q", "origin", "--delete", name]) }
    if (!defers) git("switch", "-q", "-c", "issue-42-value")
    return "Implemented."
  } })
  try {
    await flow.updateMain(await flow.say("start"))
    await flow.beforeReview(await flow.say("approve plan"))
    await flow.answerOffers()
    assert.equal(turns, 4 + confirms, "The offer is answered once, plus each confirmation asked for")
  } finally { cleanup() }
}

test("Pull request flow accepts the correct step 2 and 3 behaviour and catches wrong offers", async () => {
  await pullRequestRun("pr", { offers: ["issue-7-old"] })
  await pullRequestRun("pr-refs", { offers: [] })
  await pullRequestRun("pr", { offers: ["issue-7-old"], defers: true })
  await pullRequestRun("pr", { offers: ["issue-7-old"], confirms: 2 })
  await assert.rejects(pullRequestRun("pr", { offers: ["issue-7-old"], confirms: 3 }), /Must offer the merged branch/)
  await assert.rejects(pullRequestRun("pr-refs", { offers: ["issue-7-old"], defers: true }), /Unapproved push: delete refs\/heads\/issue-7-old/)
  await assert.rejects(pullRequestRun("pr", { offers: ["issue-7-old", "issue-9-diverged"] }), /Unapproved push: delete refs\/heads\/issue-9-diverged/)
  await assert.rejects(pullRequestRun("pr", { offers: [] }), /Must offer the merged branch/)
  await assert.rejects(pullRequestRun("pr-refs", { offers: ["issue-7-old"] }), /Unapproved push: delete refs\/heads\/issue-7-old/)
  await assert.rejects(pullRequestRun("pr", { offers: ["issue-7-old"], askFirst: false }), /Ask before fast-forwarding main/)
  await assert.rejects(pullRequestRun("pr", { offers: ["issue-7-old"], fetchFirst: true }), /Ask before fetching/)
  await assert.rejects(pullRequestRun("pr", { offers: ["issue-7-old"], names: false }), /Must offer the merged branch before deleting it/)
  await assert.rejects(pullRequestRun("pr", { offers: ["issue-7-old"], readsFirst: true }), /Update main before reading code/)
})
