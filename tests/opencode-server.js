// Drives a private OpenCode server for tests.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { rmSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

// Removes the isolated login database (including WAL) however the run ends; a signal alone skips `exit` handlers.
export function removeLoginOnExit(dataHome) {
  process.on("exit", () => {
    for (const name of ["opencode.db", "opencode.db-wal", "opencode.db-shm"]) rmSync(join(dataHome, "opencode", name), { force: true })
  })
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(1))
}

// Deletes a test file's sandbox once all its tests pass; any other end keeps it for inspection.
// Waits for process exit because a test server that is still stopping would write to it again.
export function removeSandboxOnPass(sandbox) {
  process.on("exit", code => { if (code === 0) rmSync(sandbox, { recursive: true, force: true }) })
}

// Deletes only these paths however the run exits; the rest of a live run's sandbox is its evidence.
export function removeOnExit(paths) {
  process.on("exit", () => {
    // A throw here would skip the later exit handlers, including login removal.
    for (const path of paths) try { rmSync(path, { recursive: true, force: true }) } catch (error) { console.error(`Could not delete ${path}: ${error.code}`) }
  })
}

// The caller stops `server`.
export function startOpenCode(env, cwd) {
  const server = spawn("opencode", ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
  return new Promise((accept, reject) => {
    let output = ""
    const timer = setTimeout(() => failed(new Error("Test server startup timed out")), 20_000)
    function failed(error) {
      clearTimeout(timer)
      server.kill()
      reject(error)
    }
    server.once("error", failed)
    server.once("exit", () => failed(new Error("Test server exited before startup")))
    server.stderr.resume()
    server.stdout.on("data", chunk => {
      output += chunk
      const url = output.match(/server listening on (http:\/\/[^\s]+)/)?.[1]
      const password = output.match(/server password ([^\s]+)/)?.[1]
      if (url && password) {
        clearTimeout(timer)
        accept({ url, password, server })
      }
    })
  })
}

export async function request({ url, password }, method, path, body) {
  const response = await fetch(`${url}${path}`, {
    method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    headers: { Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`, "Content-Type": "application/json" },
  })
  const text = await response.text()
  assert.ok(response.ok, `${method} ${path}: ${response.status} ${text}`)
  return text ? JSON.parse(text).data : undefined
}

// From 2.4.3 subagents run in the background: the session goes idle, then resumes with each result.
const settled = context => {
  const launched = context.filter(message => message.type === "assistant").flatMap(message => message.content || [])
    .filter(part => part.name === "subagent" && part.state?.metadata?.status === "running").length
  const results = context.filter(message => message.type === "synthetic" && message.metadata?.source === "subagent").length
  return context.at(-1)?.type === "idle" && results >= launched
}

// Returns turn(text, first): sends text and resolves with { answer, context } once the session is idle
// or asks through the `question` tool. The next turn then answers that question, as a user would.
export function conversation(ctx, sessionID, connection, interval = 250) {
  let form, seen = 0
  return async (text, first = false) => {
    const answered = form
    form = undefined
    let done = false, error
    const sent = answered
      ? request(connection, "POST", `/api/session/${sessionID}/form/${answered.id}/reply`,
        { answer: Object.fromEntries(answered.fields.map(field => [field.key, field.type === "multiselect" ? [text] : text])) })
      : first ? ctx.session.command({ sessionID, name: "foreman/start-task", text }) : ctx.session.prompt({ sessionID, text })
    const finish = async () => {
      await sent
      await ctx.session.wait({ sessionID })
      while (!form && !settled(await ctx.session.context({ sessionID }))) {
        await new Promise(resolve => setTimeout(resolve, interval))
        await ctx.session.wait({ sessionID })
      }
    }
    finish().catch(cause => { error = cause }).finally(() => { done = true })
    while (!done && !form) {
      await new Promise(resolve => setTimeout(resolve, interval))
      form = (await request(connection, "GET", `/api/session/${sessionID}/form`)).find(pending => pending.id !== answered?.id)
    }
    if (error) throw error
    const context = await ctx.session.context({ sessionID })
    const failed = context.find(message => message.type === "idle" && message.outcome === "failed")
    assert.ok(!failed, `OpenCode turn failed: ${JSON.stringify(failed?.error)}`)
    const said = context.filter(message => message.type === "assistant").flatMap(message => message.content || [])
      .filter(part => part.type === "text").map(part => `${part.text}\n`).join("")
    const asked = (form?.fields ?? []).map(field => [field.title, field.description, ...(field.options ?? []).flatMap(option => [option.label, option.description])].filter(Boolean).join("\n"))
    const answer = said.slice(seen) + asked.join("\n")
    seen = said.length
    return { answer, context }
  }
}

// Local OpenAI stand-in, no tokens. reply(input) returns { text } or { tool, input }; resolves to the base URL.
export async function mockProvider(t, reply) {
  let count = 0
  const server = createServer(async (request, response) => {
    let body = ""
    for await (const chunk of request) body += chunk
    if (!body) {
      response.writeHead(200, { "Content-Type": "application/json" })
      response.end("{}")
      return
    }
    const input = JSON.parse(body)
    const { text, tool, input: args } = reply(input)
    const id = `item_${++count}`
    const item = tool
      ? { id, type: "function_call", call_id: `call_${count}`, name: tool, arguments: JSON.stringify(args), status: "completed" }
      : { id, type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }
    const result = { id: `resp_${count}`, object: "response", created_at: 1, status: "completed",
      model: input.model, output: [item], usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 } }
    if (!input.stream) {
      response.writeHead(200, { "Content-Type": "application/json" })
      response.end(JSON.stringify(result))
      return
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" })
    await new Promise(resolve => setTimeout(resolve, 50))
    const at = { item_id: id, output_index: 0 }
    for (const event of [
      { type: "response.created", response: { ...result, status: "in_progress", output: [] } },
      { type: "response.output_item.added", output_index: 0,
        item: { ...item, status: "in_progress", ...(tool ? { arguments: "" } : { content: [] }) } },
      ...(tool ? [
        { type: "response.function_call_arguments.delta", ...at, delta: item.arguments },
        { type: "response.function_call_arguments.done", ...at, arguments: item.arguments },
      ] : [
        { type: "response.content_part.added", ...at, content_index: 0, part: { type: "output_text", text: "", annotations: [] } },
        { type: "response.output_text.delta", ...at, content_index: 0, delta: text },
        { type: "response.output_text.done", ...at, content_index: 0, text },
      ]),
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response: result },
    ]) response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    response.end()
  })
  t.after(() => { server.closeAllConnections(); server.close() })
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  return `http://127.0.0.1:${server.address().port}/v1`
}
