// Offline self-check of the Pull request flow's steps 2 and 3 (no model, no network).
// Separate from live-remote.test.js because Node runs test files in parallel, and both are slow.
import assert from "node:assert/strict"
import { test } from "node:test"
import { remoteFlow } from "./live-remote.js"
import { fixture } from "./live-remote-sandbox.js"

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
