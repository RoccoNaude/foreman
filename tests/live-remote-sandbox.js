// Throwaway Remote-mode project for the offline self-checks (live-remote*.test.js).
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { gitEnv, setupRemote } from "./live-remote.js"

const root = fileURLToPath(new URL("../", import.meta.url))

export function fixture(mode) {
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
