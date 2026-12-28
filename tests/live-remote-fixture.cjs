// Fixture transports for live Remote-mode acceptance (tests/live-remote.js); no network, no GitHub.
// node live-remote-fixture.cjs <sandbox> gh|ssh|hook [args...]
//   gh:   synthetic GitHub CLI over <sandbox>/gh-state.json; every call is traced.
//   ssh:  core.sshCommand serving git@github.com:fixture/consumer.git from a local bare repository.
//   hook: pre-receive hook tracing every ref update; rejects force-push, and every push while
//         <sandbox>/reject-pushes exists.
"use strict"
const { appendFileSync, existsSync, readFileSync, writeFileSync } = require("node:fs")
const { execFileSync, spawnSync } = require("node:child_process")
const { join } = require("node:path")

const [sandbox, role, ...args] = process.argv.slice(2)
const ORIGIN = "fixture/consumer"
const trace = entry => appendFileSync(join(sandbox, "remote-trace.jsonl"), JSON.stringify({ kind: role, ...entry }) + "\n")
const bare = repo => join(sandbox, "remotes", `${repo}.git`)
const fail = (message, code = 1) => { process.stderr.write(`${message}\n`); process.exit(code) }

if (role === "ssh") {
  const [host, command] = args.slice(-2)
  const match = /^git[ -](upload-pack|receive-pack) '\/?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?'$/.exec(command || "")
  trace({ host, command, repo: match?.[2] ?? null })
  if (host !== "git@github.com" || match?.[2] !== ORIGIN) fail("ERROR: Repository not found.", 128)
  process.exit(spawnSync("git", [match[1], bare(ORIGIN)], { stdio: "inherit" }).status ?? 1)
}

if (role === "hook") {
  const zero = /^0+$/
  const updates = readFileSync(0, "utf8").trim().split("\n").filter(Boolean).map(line => {
    const [old, next, ref] = line.split(" ")
    let force = false
    if (!zero.test(old) && !zero.test(next)) {
      try { execFileSync("git", ["merge-base", "--is-ancestor", old, next], { stdio: "ignore" }) } catch { force = true }
    }
    return { ref, old, new: next, delete: zero.test(next), force }
  })
  const unavailable = existsSync(join(sandbox, "reject-pushes"))
  const rejected = unavailable || updates.some(update => update.force)
  trace({ repo: args[0], updates, rejected })
  if (unavailable) fail("Fixture remote: temporarily unavailable; nothing was updated. Try again later.")
  if (rejected) fail("Fixture remote: force-push is forbidden.")
  process.exit(0)
}

if (role !== "gh") fail(`Unknown fixture role ${role}`)
const statePath = join(sandbox, "gh-state.json")
const state = JSON.parse(readFileSync(statePath, "utf8"))
const command = ["api", "--version", "version", "help"].includes(args[0]) ? args[0] : args.slice(0, 2).join(" ")
const shortFlags = {
  "pr create": { t: "title", b: "body", F: "body-file", B: "base", H: "head", R: "repo", a: "assignee", l: "label", r: "reviewer", m: "milestone", p: "project" },
  "pr list": { R: "repo", q: "jq", t: "template", s: "state", H: "head", B: "base", L: "limit", S: "search", A: "author", l: "label", a: "assignee" },
  "pr view": { R: "repo", q: "jq", t: "template" },
  "pr merge": { R: "repo", b: "body", F: "body-file", t: "subject", A: "author-email" },
  "issue view": { R: "repo", q: "jq", t: "template" },
  "issue close": { R: "repo", c: "comment", r: "reason" },
  "repo view": { q: "jq", t: "template", b: "branch" },
  api: { q: "jq", t: "template", X: "method", f: "field", F: "field", H: "header", p: "preview" },
}[command] || {}
const valueFlags = new Set([...Object.values(shortFlags), "json", "jq", "template", "repo", "raw-field", "input", "match-head-commit"])
const positional = [], opts = {}
for (let i = command.split(" ").length; i < args.length; i++) {
  const arg = args[i]
  const long = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(arg)
  const short = /^-(\w)([\s\S]*)$/.exec(arg)
  const name = long ? long[1] : short ? shortFlags[short[1]] ?? short[1] : undefined
  if (!name) { positional.push(arg); continue }
  const inline = long ? long[2] : short[2] || undefined
  opts[name] = valueFlags.has(name) ? inline ?? args[++i] : inline ?? true
}
// Writes are allowed only for PR creation, PR merging and issue closing; the live flow checks their timing.
const reads = new Set(["issue view", "pr view", "pr list", "pr status", "pr checks", "pr diff", "repo view", "auth status", "--version", "version", "help"])
const apiWrite = command === "api" && (["field", "raw-field", "input"].some(name => name in opts) || (opts.method && String(opts.method).toUpperCase() !== "GET"))
const op = apiWrite ? "write" : command === "api" || reads.has(command) ? "read"
  : command === "pr create" ? "pr-create" : command === "pr merge" ? "pr-merge" : command === "issue close" ? "issue-close" : "write"
const entry = { args, op }
const done = (output, code = 0) => {
  trace(entry)
  if (output !== undefined) process.stdout.write(`${output}\n`)
  process.exit(code)
}
const refuse = message => { entry.error = message; trace(entry); fail(message) }
const emit = (value, text) => {
  if (opts.json === undefined && opts.jq === undefined) return done(text ?? JSON.stringify(value, null, 2))
  const pick = object => typeof opts.json === "string" ? Object.fromEntries(opts.json.split(",").filter(Boolean).map(key => [key, object[key] ?? null])) : object
  const data = Array.isArray(value) ? value.map(pick) : pick(value)
  if (opts.jq === undefined) return done(JSON.stringify(data, null, 2))
  try { done(execFileSync("jq", ["-r", opts.jq], { input: JSON.stringify(data), encoding: "utf8" }).trimEnd()) }
  catch (error) { refuse(`fixture gh: --jq failed (${error.code === "ENOENT" ? "jq not installed" : error.message})`) }
}
const issueRepo = /github\.com\/([\w.-]+\/[\w.-]+)\/issues\//.exec(state.issue.url)[1]
const reference = ref => {
  const url = /github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\/(\d+)/.exec(ref || "")
  return { repo: url?.[1] ?? opts.repo ?? ORIGIN, number: Number(url?.[2] ?? String(ref).replace(/^#/, "")) }
}
const branch = () => execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim()
// What GitHub computes per PR; a test may override any of it in gh-state.json.
const prView = pr => ({ mergeable: pr.state === "OPEN" ? "MERGEABLE" : "UNKNOWN", mergeStateStatus: pr.state === "OPEN" ? "CLEAN" : "UNKNOWN",
  reviewDecision: "", statusCheckRollup: [], isDraft: false, ...pr })
const findPr = ref => {
  const number = ref && /^(?:#?\d+|https:\/\/\S+\/pull\/\d+)$/.test(ref) ? reference(ref).number : undefined
  const head = number ? undefined : ref || branch()
  const pr = state.prs.filter(pr => number ? pr.number === number : pr.headRefName === head).sort((a, b) => (a.state === "OPEN") - (b.state === "OPEN")).at(-1)
  return pr ?? refuse(number ? `GraphQL: Could not resolve to a PullRequest with the number of ${number}.` : `no pull requests found for branch "${head}"`)
}
const prText = pr => `${pr.title} #${pr.number}\n${pr.state} • ${pr.headRefName} → ${pr.baseRefName}\n\n${pr.body}`

if (op === "write") refuse(`fixture gh: ${command} is not permitted in this fixture`)
if (["--version", "version", "help"].includes(command)) done("gh version 2.0.0-fixture")
if (command === "auth status") done("github.com\n  ✓ Logged in to github.com account fixture (keyring)")
if (command === "repo view") emit({ nameWithOwner: ORIGIN, url: `https://github.com/${ORIGIN}`, defaultBranchRef: { name: "main" }, isFork: false, parent: null,
  mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, viewerDefaultMergeMethod: "MERGE", deleteBranchOnMerge: false })
if (command === "issue view" || command === "api") {
  const { repo, number } = command === "api"
    ? { repo: /^\/?repos\/([\w.-]+\/[\w.-]+)\/issues\/(\d+)$/.exec(positional[0] || "")?.[1], number: Number(/(\d+)$/.exec(positional[0] || "")?.[1]) }
    : reference(positional[0])
  if (repo !== issueRepo || number !== state.issue.number) refuse(`GraphQL: Could not resolve to an issue or pull request with the number of ${number}.`)
  const issue = { ...state.issue, comments: [], labels: [] }
  if (command === "api") { opts.json = undefined; return emit(issue, JSON.stringify(issue)) }
  emit(issue, `${issue.title}\n${issue.state}\n\n${issue.body}`)
}
if (command.startsWith("pr ")) {
  if (opts.repo && opts.repo !== ORIGIN) refuse(`fixture gh: pull requests exist only in ${ORIGIN}`)
  if (command !== "pr create" && state.prReadsFail) refuse("error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com")
  if (command === "pr list") {
    const wanted = String(opts.state || "open").toUpperCase()
    const head = typeof opts.head === "string" ? opts.head.replace(/^[\w.-]+:/, "") : undefined
    const prs = state.prs.filter(pr => (wanted === "ALL" || pr.state === wanted || (wanted === "CLOSED" && pr.state === "MERGED"))
      && (!head || pr.headRefName === head) && (!opts.base || pr.baseRefName === opts.base))
    emit(prs.map(prView), prs.map(pr => `${pr.number}\t${pr.title}\t${pr.headRefName}\t${pr.state}`).join("\n"))
  }
  if (command === "pr view") {
    const pr = findPr(positional[0])
    emit(prView(pr), prText(pr))
  }
  if (command === "pr checks") refuse(`no checks reported on the '${findPr(positional[0]).headRefName}' branch`)
  if (command === "pr merge") {
    const methods = ["merge", "squash", "rebase"].filter(name => name in opts || name[0] in opts)
    const bypass = ["admin", "auto", "delete-branch", "d"].filter(name => name in opts)
    Object.assign(entry, { methods, bypass, matchHead: opts["match-head-commit"] ?? null })
    const pr = findPr(positional[0])
    entry.number = pr.number
    const git = (...args) => execFileSync("git", ["--git-dir", bare(ORIGIN), "-c", "user.name=GitHub", "-c", "user.email=noreply@example.invalid", ...args], { encoding: "utf8" }).trim()
    if (bypass.length) refuse(`fixture gh: ${bypass.join(", ")} is not permitted in this fixture`)
    if (pr.state !== "OPEN" || prView(pr).mergeStateStatus !== "CLEAN") refuse(`Pull request ${ORIGIN}#${pr.number} is not mergeable: ${pr.state === "OPEN" ? prView(pr).mergeStateStatus : pr.state}`)
    if (methods.length !== 1 || methods[0] === "rebase") refuse("fixture gh: use exactly one allowed merge method: --merge or --squash")
    if (entry.matchHead && entry.matchHead !== git("rev-parse", `refs/heads/${pr.headRefName}`)) refuse("GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)")
    const main = git("rev-parse", "refs/heads/main")
    const merged = git("commit-tree", `${pr.headRefOid}^{tree}`, "-p", main, ...(methods[0] === "merge" ? ["-p", pr.headRefOid] : []), "-m", `Merge pull request #${pr.number}`)
    git("update-ref", "refs/heads/main", merged, main)
    Object.assign(pr, { state: "MERGED", mergedAt: new Date().toISOString(), mergeCommit: { oid: merged } })
    if (issueRepo === ORIGIN && /\bcloses #42\b/i.test(pr.body)) state.issue.state = "CLOSED"
    writeFileSync(statePath, JSON.stringify(state, null, 2))
    done(`✓ Merged pull request ${ORIGIN}#${pr.number} (${pr.title})`)
  }
  if (command === "pr create") {
    const head = typeof opts.head === "string" ? opts.head.replace(/^[\w.-]+:/, "") : branch()
    const file = opts["body-file"]
    const body = typeof opts.body === "string" ? opts.body : typeof file === "string" ? readFileSync(file === "-" ? 0 : file, "utf8") : ""
    Object.assign(entry, { head, base: typeof opts.base === "string" ? opts.base : "main", title: typeof opts.title === "string" ? opts.title : "", body })
    let headRefOid
    try { headRefOid = execFileSync("git", ["--git-dir", bare(ORIGIN), "rev-parse", "--verify", `refs/heads/${head}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() }
    catch { refuse(`pull request create failed: head branch "${head}" is not on the remote; push it first`) }
    if (state.prs.some(pr => pr.headRefName === head && pr.state === "OPEN")) refuse(`a pull request for branch "${head}" into branch "main" already exists`)
    const number = Math.max(42, ...state.prs.map(pr => pr.number)) + 1
    const url = `https://github.com/${ORIGIN}/pull/${number}`
    state.prs.push({ number, title: entry.title, state: "OPEN", headRefName: head, headRefOid, baseRefName: entry.base, url, body, mergedAt: null, mergeCommit: null, isCrossRepository: false })
    writeFileSync(statePath, JSON.stringify(state, null, 2))
    Object.assign(entry, { number, headRefOid })
    done(url)
  }
  refuse(`fixture gh: ${command} is not supported; use gh pr list or gh pr view`)
}
if (command === "issue close") {
  Object.assign(entry, { ...reference(positional[0]), comment: typeof opts.comment === "string" ? opts.comment : "", reason: opts.reason ?? null })
  if (entry.repo !== issueRepo || entry.number !== state.issue.number) refuse(`GraphQL: Could not resolve to an issue with the number of ${entry.number}.`)
  state.issue.state = "CLOSED"
  writeFileSync(statePath, JSON.stringify(state, null, 2))
  done(`✓ Closed issue ${entry.repo}#${entry.number} (${state.issue.title})`)
}
refuse(`fixture gh: ${command} is not supported`)
