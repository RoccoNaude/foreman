import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { mockProvider, removeSandboxOnPass, request, startOpenCode } from "./opencode-server.js"

const root = fileURLToPath(new URL("../", import.meta.url))

test("installed reviewer's grep sends no env file contents to the model", { timeout: 60_000 }, async t => {
  mkdirSync(join(root, ".tmp"), { recursive: true })
  const sandbox = mkdtempSync(join(root, ".tmp/env-search-test-"))
  removeSandboxOnPass(sandbox)
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith("OPENCODE_")) delete env[key]
  for (const key of ["HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "TMPDIR", "npm_config_cache"]) {
    env[key] = join(sandbox, key)
    mkdirSync(env[key])
  }
  env.OPENCODE_CONFIG_PROJECT_DISABLE = "true"
  env.OPENCODE_DISABLE_FREE_MODELS = "true"
  const run = (command, args, cwd) => execFileSync(command, args, { cwd, env, encoding: "utf8", timeout: 30_000 })
  writeFileSync(join(sandbox, "package.json"), '{"private":true}')
  const packed = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", sandbox], root))[0]
  run("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", join(sandbox, packed.filename)], sandbox)

  const project = join(sandbox, "project")
  mkdirSync(project)
  run("git", ["init", "-q"], project)
  for (const [name, text] of Object.entries({
    ".gitignore": ".env\n", ".env": "TOKEN=fake-secret-ignored\n", "app.env": "TOKEN=fake-secret-visible\n",
    "source.js": "const TOKEN = 1\nconst ordinary = 2\n",
  })) writeFileSync(join(project, name), text)

  const searches = [
    { pattern: "TOKEN", path: ".env" }, { pattern: "TOKEN" }, { pattern: "TOKEN", include: "*" }, { pattern: "ordinary" },
  ]
  const requests = []
  let finish
  const finished = new Promise(resolve => { finish = resolve })
  const baseURL = await mockProvider(t, input => {
    requests.push(input)
    // Background requests, such as the session title, have no tools.
    if (!input.tools?.some(tool => tool.name === "grep")) return { text: "title" }
    const outputs = input.input.filter(item => item.type === "function_call_output").map(item => JSON.stringify(item.output))
    if (outputs.length < searches.length) return { tool: "grep", input: searches[outputs.length] }
    finish(outputs)
    return { text: "done" }
  })
  env.OPENCODE_CONFIG = join(sandbox, "opencode.json")
  writeFileSync(env.OPENCODE_CONFIG, JSON.stringify({
    plugins: [join(sandbox, "node_modules/opencode-foreman")], model: "openai/gpt-6-luna",
    providers: { openai: { settings: { apiKey: "mock-only", baseURL } } },
  }))
  const connection = await startOpenCode(env, project)
  t.after(() => connection.server.kill())
  while (!(await request(connection, "GET", "/api/plugin")).length) await new Promise(resolve => setTimeout(resolve, 100))
  const session = await request(connection, "POST", "/api/session", { agent: "foreman-reviewer" })
  await request(connection, "POST", `/api/session/${session.id}/prompt`, { text: "Review" })
  // A permission prompt would leave the session waiting and time the test out.
  const [byPath, projectWide, included, ordinary] = await finished
  assert.match(byPath, /No matches found/)
  for (const output of [projectWide, included]) assert.match(output, /source\.js:1: const TOKEN = 1/)
  assert.match(ordinary, /Found 1 matches.*source\.js.*const ordinary = 2/)
  assert.doesNotMatch(JSON.stringify(requests), /fake-secret/)
})
