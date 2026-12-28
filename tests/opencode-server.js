// Drives a private OpenCode server for tests.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"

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
