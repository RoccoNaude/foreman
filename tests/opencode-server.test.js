import assert from "node:assert/strict"
import { createServer } from "node:http"
import { test } from "node:test"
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
