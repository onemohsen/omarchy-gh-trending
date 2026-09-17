// Tests for Model.js. Run: node --test tests/
import assert from "node:assert/strict"
import { test } from "node:test"
import { loadQmlLibrary } from "./load.mjs"

const Model = loadQmlLibrary("Model.js")

test("compact formats counts", () => {
  assert.equal(Model.compact(999), "999")
  assert.equal(Model.compact(1234), "1.2k")
  assert.equal(Model.compact(33130), "33k")
  assert.equal(Model.compact(2000000), "2m")
})

test("ago formats relative times", () => {
  assert.equal(Model.ago(0, 100), "never")
  assert.equal(Model.ago(100, 130), "just now")
  assert.equal(Model.ago(100, 100 + 300), "5m ago")
  assert.equal(Model.ago(100, 100 + 7200), "2h ago")
  assert.equal(Model.ago(100, 100 + 3 * 86400), "3d ago")
})

test("nextRange clamps at both ends", () => {
  assert.equal(Model.nextRange("daily", -1), "daily")
  assert.equal(Model.nextRange("daily", 1), "weekly")
  assert.equal(Model.nextRange("monthly", 1), "monthly")
})

test("visibleRepos filters unread", () => {
  const snapshot = { ranges: { daily: [{ repo: "a/one", read: false }, { repo: "b/two", read: true }] } }
  assert.equal(Model.visibleRepos(snapshot, "daily", false).length, 2)
  assert.deepEqual(Model.visibleRepos(snapshot, "daily", true).map((r) => r.repo), ["a/one"])
  assert.deepEqual(Model.visibleRepos(null, "daily", true), [])
})

test("stats and counters lines", () => {
  const repo = { stars: 1500, forks: 20, periodStars: 300, seenCount: 2, openCount: 1, trendingDays: 1 }
  assert.match(Model.statsLine(repo, "weekly"), /1\.5k.*20.*\+300 this week/)
  assert.match(Model.countersLine(repo), /seen 2×.*opened 1×.*trending 1 day$/)
})
