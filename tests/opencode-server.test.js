import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { conversation } from "./opencode-server.js"

test("conversation returns a pending question, answers it with the next turn, waits for background subagents and reports failed turns", async t => {
  const messages = [], replies = []
  let form, idle, busy = true, outcome = "succeeded"
  const finish = text => { messages.push({ type: "assistant", content: [{ type: "text", text }] }, { type: "idle", outcome, error: { message: "Request failed: 401" } }); busy = false; idle() }
  const server = createServer(async (request, response) => {
    let body = ""
    for await (const chunk of request) body += chunk
    if (request.method === "POST") {
      replies.push([request.url, JSON.parse(body)])
      form = undefined
      setTimeout(() => {
        messages.push({ type: "assistant", content: [{ type: "tool", name: "subagent", state: { status: "completed", metadata: { status: "running" } } }] })
        finish("Review is running.")
      }, 5)
      setTimeout(() => {
        messages.push({ type: "synthetic", metadata: { source: "subagent", state: "completed" } })
        finish("Implemented and reviewed.")
      }, 60)
      return response.writeHead(204).end()
    }
    response.end(JSON.stringify({ data: form ? [form] : [] }))
  })
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const ctx = { session: {
    command: async () => {
      messages.push({ type: "assistant", content: [{ type: "text", text: "Plan ready." }] })
      form = { id: "frm_1", fields: [{ key: "q0", type: "string", title: "Plan", description: "Approve the plan?", options: [{ label: "Approve" }] }] }
    },
    prompt: async () => { busy = true; outcome = "failed"; setTimeout(() => finish(""), 5) },
    wait: () => busy ? new Promise(resolve => { idle = resolve }) : Promise.resolve(),
    context: async () => messages,
  } }
  const turn = conversation(ctx, "ses_1", { url: `http://127.0.0.1:${server.address().port}`, password: "x" }, 10)
  assert.equal((await turn("issue #42", true)).answer, "Plan ready.\nPlan\nApprove the plan?\nApprove")
  assert.equal((await turn("Test user: I approve.")).answer, "Review is running.\nImplemented and reviewed.\n")
  assert.deepEqual(replies, [["/api/session/ses_1/form/frm_1/reply", { answer: { q0: "Test user: I approve." } }]])
  await assert.rejects(turn("next"), /OpenCode turn failed: .*401/)
})

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) test(`${signal} during a blocking call removes the login database and stops the run`, async t => {
  const scratch = fileURLToPath(new URL("../.tmp/", import.meta.url))
  mkdirSync(scratch, { recursive: true })
  const dataHome = mkdtempSync(join(scratch, "login-cleanup-"))
  t.after(() => rmSync(dataHome, { recursive: true, force: true }))
  mkdirSync(join(dataHome, "opencode"))
  // Same shape as the live scripts: each step yields, then blocks. Only the script gets the signal, so the step ends normally.
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { removeLoginOnExit } from ${JSON.stringify(new URL("./opencode-server.js", import.meta.url).href)}
removeLoginOnExit(${JSON.stringify(dataHome)})
for (const name of ["opencode.db", "opencode.db-wal", "opencode.db-shm"]) writeFileSync(${JSON.stringify(join(dataHome, "opencode"))} + "/" + name, "login")
for (const step of [1, 2]) {
  await new Promise(setImmediate)
  execFileSync(process.execPath, ["-e", "console.log(" + step + "); setTimeout(() => {}, 500)"], { stdio: "inherit" })
}
`], { stdio: ["ignore", "pipe", "inherit"] })
  t.after(() => child.kill("SIGKILL"))
  let output = ""
  child.stdout.on("data", chunk => { output += chunk })
  const closed = once(child, "close")
  await once(child.stdout, "data")
  assert.equal(readdirSync(join(dataHome, "opencode")).length, 3)
  child.kill(signal)
  assert.deepEqual(await closed, [1, null])
  assert.equal(output, "1\n")
  assert.deepEqual(readdirSync(join(dataHome, "opencode")), [])
})

for (const passes of [true, false]) test(`a ${passes ? "passing" : "failing"} test file ${passes ? "deletes" : "keeps"} its sandbox`, async t => {
  const scratch = fileURLToPath(new URL("../.tmp/", import.meta.url))
  mkdirSync(scratch, { recursive: true })
  const sandbox = mkdtempSync(join(scratch, "sandbox-cleanup-"))
  t.after(() => rmSync(sandbox, { recursive: true, force: true }))
  mkdirSync(join(sandbox, "home"))
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
import test from "node:test"
import { removeSandboxOnPass } from ${JSON.stringify(new URL("./opencode-server.js", import.meta.url).href)}
removeSandboxOnPass(${JSON.stringify(sandbox)})
test("first", () => { if (!${passes}) throw new Error("expected failure") })
test("last", () => {})
`], { stdio: "ignore" })
  assert.deepEqual(await once(child, "close"), [passes ? 0 : 1, null])
  assert.equal(existsSync(sandbox), !passes)
})

for (const code of [0, 1]) test(`a live run's caches are deleted and its evidence kept after a ${code ? "failure" : "pass"}`, async t => {
  const scratch = fileURLToPath(new URL("../.tmp/", import.meta.url))
  mkdirSync(scratch, { recursive: true })
  const sandbox = mkdtempSync(join(scratch, "live-cleanup-"))
  t.after(() => rmSync(sandbox, { recursive: true, force: true }))
  mkdirSync(join(sandbox, "cache/nested"), { recursive: true })
  for (const name of ["cache/nested/file", "download.json", "evidence.json"]) writeFileSync(join(sandbox, name), "x")
  // The first path makes rmSync throw; the others must still be deleted and the exit code kept.
  const paths = ["bad\0path", "cache", "download.json", "never-created"].map(name => join(sandbox, name))
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
import { removeOnExit } from ${JSON.stringify(new URL("./opencode-server.js", import.meta.url).href)}
removeOnExit(${JSON.stringify(paths)})
process.exitCode = ${code}
`], { stdio: "ignore" })
  assert.deepEqual(await once(child, "close"), [code, null])
  assert.deepEqual(readdirSync(sandbox), ["evidence.json"])
})
