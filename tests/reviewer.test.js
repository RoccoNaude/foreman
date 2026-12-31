import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import test from "node:test"
import foreman from "../.opencode/plugins/foreman.mjs"

async function reviewer() {
  const agent = { model: { providerID: "cheap", id: "implementer" }, permissions: [] }
  await foreman.setup({ command: { transform: async () => {} }, session: { hook: async () => {} }, tool: { hook: async () => {} }, agent: { transform: async callback => callback({
    update(id, update) {
      assert.equal(id, "foreman-reviewer")
      update(agent)
    },
  }) } })
  return agent
}

test("reviewer replaces inherited model and privileges, and reload is repeatable", async () => {
  const agent = await reviewer()
  assert.deepEqual(agent.model, { providerID: "openai", id: "gpt-6.2-sol", variant: "high" })
  assert.equal(agent.mode, "subagent")
  assert.deepEqual(agent, await reviewer())
  assert.deepEqual(agent.permissions, [
    { action: "*", resource: "*", effect: "deny" },
    ...["read", "glob", "grep"].map(action => ({ action, resource: "*", effect: "allow" })),
    { action: "read", resource: "*.env", effect: "ask" },
    { action: "read", resource: "*.env.*", effect: "ask" },
    { action: "read", resource: "*.env.example", effect: "allow" },
    { action: "skill", resource: "ponytail-review", effect: "allow" },
    { action: "external_directory", resource: "*", effect: "ask" },
    { action: "shell", resource: "*", effect: "ask" },
  ])
})

test("dispatch guard blocks fallback models and variants, not other agents", async () => {
  let guard
  await foreman.setup({
    command: { transform: async () => {} },
    skill: { list: async () => ({ data: [] }) },
    agent: { transform: async () => {} },
    tool: { hook: async () => {} },
    session: { hook: async (kind, callback) => { if (kind === "context") guard = callback } },
  })
  const model = { providerID: "openai", id: "gpt-6.2-sol", variant: "high" }
  const event = { agent: "foreman-reviewer", model, system: [] }
  await guard(event)
  assert.match(event.system[1].text, /unavailable.*manual fallback/)
  await guard({ agent: "build", model: {}, system: [] })
  for (const override of [{ id: "gpt-6-luna" }, { providerID: "proxy" }, { variant: undefined }]) {
    await assert.rejects(() => guard({ agent: "foreman-reviewer", model: { ...model, ...override }, system: [] }),
      /requires openai\/gpt-6.2-sol#high.*Review blocked/)
  }
})

test("grep results lose env file matches for the reviewer only, and unknown shapes fail", async () => {
  let filter
  await foreman.setup({
    command: { transform: async () => {} }, session: { hook: async () => {} }, agent: { transform: async () => {} },
    tool: { hook: async (kind, callback) => { assert.equal(kind, "execute.after"); filter = callback } },
  })
  const run = (paths, changes = {}) => {
    const event = { agent: "foreman-reviewer", tool: "grep", status: "completed", result: {
      output: paths.map(path => ({ entry: { path, type: "file" }, line: 1, text: `text of ${path}\n` })),
      content: [{ type: "text", text: `original ${paths}` }], metadata: { matches: paths.length, truncated: true },
    }, ...changes }
    const before = structuredClone(event.result)
    filter(event)
    return { result: event.result, before }
  }
  const notice = "\n\n(Results are truncated. Use a more specific path or pattern.)"
  const secret = [".env", "app.env", ".ENV", "a/b/.env.local", "../other/.env"]
  assert.deepEqual(run([...secret, "src/a.js"]).result, {
    output: [{ entry: { path: "src/a.js", type: "file" }, line: 1, text: "text of src/a.js\n" }],
    content: [{ type: "text", text: `src/a.js:1: text of src/a.js${notice}` }], metadata: { matches: 1, truncated: undefined },
  })
  assert.deepEqual(run(secret).result.content, [{ type: "text", text: `No matches found${notice}` }])
  for (const { result, before } of [
    run([]), run([".env.example", "environment.js", "src/env.js"]),
    run(secret, { agent: "build" }), run(secret, { tool: "glob" }),
  ]) assert.deepEqual(result, before)
  run([], { status: "error", result: undefined })
  for (const result of [{ content: [] }, { output: [{ path: ".env" }], content: [] }])
    assert.throws(() => run([], { result }), TypeError)
})

test("both reviewers avoid env files and report them, and both workflows pass the report on", () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\s+/g, " ")
  for (const path of [".opencode/plugins/reviewer.md", "claude-code/agents/reviewer.md"]) {
    assert.ok(read(path).includes("Do not read or search env files"), path)
    assert.ok(read(path).includes("write `Env files seen: none`, or each env file whose contents you saw, even by accident, and how; never the values."), path)
  }
  for (const path of [".opencode/plugins/start-task.md", "claude-code/commands/start-task.md"])
    assert.ok(read(path).includes("Always show me the review's `Env files seen` line; if it is missing, say so."), path)
})

test("shipped review policy keeps skill-first, fallback and incomplete-review boundaries", async () => {
  const { system } = await reviewer()
  assert.equal(system, readFileSync(new URL("../.opencode/plugins/reviewer.md", import.meta.url), "utf8")
    .replaceAll("$SHARED", () => fileURLToPath(new URL("../shared", import.meta.url))))
  assert.ok(system.includes(fileURLToPath(new URL("../shared/github-issues.md", import.meta.url))))
  assert.ok(!system.includes("$SHARED"))
  for (const requirement of [
    "Read `.foreman.md`", "Read the task entry", "task ID, branch, main branch, expected load",
    "including staged, uncommitted and untracked", "BEFORE independently inspecting",
    "do not duplicate", "Only if the skill is unavailable", "explicitly disclose",
    "read every changed and untracked file in full", "their callers", "covering\n   tests",
    "failed or denied skill execution is NOT unavailability", "Merge: no, fix failed skill execution first",
    "An empty\n   change is a finding", "checks can write", "All shell commands require approval",
    "Never run", "Protected", "Must fix", "Should fix", "Nice to have", "`file:line`",
    "If review is incomplete", "`Merge: yes`", "`Merge: no, fix <items> first`",
  ]) assert.ok(system.toLowerCase().includes(requirement.toLowerCase()), requirement)
})
