// Tests for Trending.js. Run: node --test tests/
import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import { loadQmlLibrary } from "./load.mjs"

const T = loadQmlLibrary("Trending.js")
const DAY = 24 * 3600
const T0 = 1_780_000_000
const fixture = () => readFileSync(new URL("./fixture-daily.html", import.meta.url), "utf8")

const cacheOf = (daily = [], weekly = [], monthly = []) => ({
  daily: { fetchedAt: T0, url: "", repos: daily },
  weekly: { fetchedAt: T0, url: "", repos: weekly },
  monthly: { fetchedAt: 0, url: "", repos: monthly },
})
const repo = (name) => ({ repo: name })

// --- parsing ---

test("parses every field from real trending markup", () => {
  const repos = T.parseTrending(fixture())

  assert.deepEqual(repos.map((r) => r.repo), ["alibaba/open-code-review", "cloudflare/security-audit-skill"])
  const [first] = repos
  assert.equal(first.url, "https://github.com/alibaba/open-code-review")
  assert.equal(first.language, "Go")
  assert.equal(first.languageColor, "#00ADD8")
  assert.equal(first.stars, 33130)
  assert.equal(first.forks, 2354)
  assert.equal(first.periodStars, 3231)
  assert.equal(first.rank, 1)
  assert.match(first.description, /OpenAI & Anthropic/)
})

test("missing optional fields default to empty", () => {
  const page = '<article class="Box-row"><h2 class="h3"><a href="/a/b">a / b</a></h2><span>12 stars this week</span></article>'

  const [only] = T.parseTrending(page)

  assert.equal(only.repo, "a/b")
  assert.equal(only.language, "")
  assert.equal(only.stars, 0)
  assert.equal(only.periodStars, 12)
})

test("a page without articles parses to nothing", () => {
  assert.deepEqual(T.parseTrending("<html>rate limited</html>"), [])
})

test("decodes named and numeric entities", () => {
  assert.equal(T.decodeEntities("a &amp; b &#39;c&#39; &#x1F680; &bogus;"), "a & b 'c' 🚀 &bogus;")
})

test("builds trending urls", () => {
  assert.equal(T.trendingUrl("weekly"), "https://github.com/trending?since=weekly")
  assert.equal(T.trendingUrl("daily", "Rust", "en"), "https://github.com/trending/rust?since=daily&spoken_language_code=en")
})

test("validates repo names", () => {
  assert.equal(T.isValidRepo("owner/repo.js"), true)
  assert.equal(T.isValidRepo("../../etc/passwd"), false)
  assert.equal(T.isValidRepo("a/b c"), false)
})

// --- state ---

test("recordTrending does not mutate its input", () => {
  const before = T.emptyState()
  const after = T.recordTrending(before, { daily: [repo("a/one")] }, T0)

  assert.deepEqual(before.repos, {})
  assert.equal(Object.keys(after.repos).length, 1)
})

test("trending days count distinct days and ranges accumulate", () => {
  let state = T.emptyState()
  for (const ts of [T0, T0 + 60, T0 + DAY, T0 + 2 * DAY]) state = T.recordTrending(state, { daily: [repo("a/one")] }, ts)
  state = T.recordTrending(state, { weekly: [repo("a/one")] }, T0 + 2 * DAY)

  assert.equal(state.repos["a/one"].trendingDays.length, 3)
  assert.deepEqual(state.repos["a/one"].ranges, ["daily", "weekly"])
})

test("seen counts once per day", () => {
  let state = T.emptyState()
  for (const ts of [T0, T0 + 10, T0 + DAY]) state = T.recordSeen(state, ["a/one"], ts)

  assert.equal(state.repos["a/one"].seenCount, 2)
})

test("opening marks read and counts; unread keeps counters", () => {
  let state = T.markRead(T.emptyState(), "a/one", T0, true)
  state = T.markRead(state, "a/one", T0 + 5, true)
  assert.equal(state.repos["a/one"].openCount, 2)
  assert.equal(state.repos["a/one"].readAt, T0 + 5)

  state = T.markUnread(state, "a/one", T0 + 6)
  assert.equal(state.repos["a/one"].readAt, 0)
  assert.equal(state.repos["a/one"].openCount, 2)
})

test("markAllRead keeps the original read time of already read repos", () => {
  let state = T.markRead(T.emptyState(), "a/one", T0, false)
  state = T.markAllRead(state, ["a/one", "b/two"], T0 + 100)

  assert.equal(state.repos["a/one"].readAt, T0)
  assert.equal(state.repos["b/two"].readAt, T0 + 100)
})

test("pending notifications skip read, announced and unknown repos", () => {
  let state = T.recordTrending(T.emptyState(), { daily: ["a/one", "b/two", "c/three"].map(repo) }, T0)
  state = T.markRead(state, "a/one", T0, false)
  state = T.markNotified(state, ["b/two"], T0)

  assert.deepEqual(T.pendingNotifications(state, ["a/one", "b/two", "c/three", "x/unknown"]), ["c/three"])
})

test("parseState and parseCache recover from bad files", () => {
  assert.deepEqual(T.parseState("not json"), T.emptyState())
  assert.deepEqual(T.parseState(""), T.emptyState())
  const cache = T.parseCache('{"daily":{"fetchedAt":1,"url":"u","repos":[{"repo":"a/b"}]},"weekly":{"repos":"bad"}}')
  assert.equal(cache.daily.repos.length, 1)
  assert.deepEqual(cache.weekly.repos, [])
})

// --- snapshot ---

test("first fetch is a baseline; later repos are new", () => {
  let state = T.recordTrending(T.emptyState(), { daily: [repo("a/one")], weekly: [repo("b/two")] }, T0)
  state = T.recordTrending(state, { daily: [repo("a/one"), repo("c/new")] }, T0 + 3600)

  const snap = T.buildSnapshot(state, cacheOf([repo("a/one"), repo("c/new")], [repo("b/two")]), T0 + 3700)

  assert.deepEqual(snap.ranges.daily.map((r) => r.isNew), [false, true])
  assert.equal(snap.ranges.weekly[0].isNew, false)
  assert.equal(snap.newTotal, 1)
  assert.equal(snap.unreadTotal, 3)
})

test("snapshot counts unread per range and across ranges", () => {
  let state = T.recordTrending(T.emptyState(), { weekly: [repo("c/old")] }, T0 - 3 * DAY)
  state = T.recordTrending(state, { daily: [repo("a/one"), repo("b/two")] }, T0)
  state = T.markRead(state, "a/one", T0, false)

  const snap = T.buildSnapshot(state, cacheOf([repo("a/one"), repo("b/two")], [repo("b/two"), repo("c/old")]), T0 + 60)

  assert.deepEqual(snap.unread, { daily: 1, weekly: 2, monthly: 0 })
  assert.equal(snap.unreadTotal, 2)
  assert.equal(snap.newTotal, 1)
  assert.equal(snap.ranges.daily[0].read, true)
  assert.equal(snap.ranges.weekly[1].isNew, false)
})

// --- cache & notifications ---

test("cache freshness needs repos, the same url, and age", () => {
  const entry = { fetchedAt: T0, url: "u", repos: [{}] }
  assert.equal(T.cacheIsFresh(entry, "u", 60, T0 + 59 * 60), true)
  assert.equal(T.cacheIsFresh(entry, "u", 60, T0 + 61 * 60), false)
  assert.equal(T.cacheIsFresh(entry, "other", 60, T0), false)
  assert.equal(T.cacheIsFresh({ ...entry, repos: [] }, "u", 60, T0), false)
})

test("uniqueNames dedupes across ranges", () => {
  const cache = cacheOf([repo("a/one"), repo("b/two")], [repo("b/two"), repo("c/three")])
  assert.deepEqual(T.uniqueNames(cache), ["a/one", "b/two", "c/three"])
  assert.deepEqual(T.uniqueNames(cache, ["weekly"]), ["b/two", "c/three"])
})

test("notification text", () => {
  assert.equal(T.notificationText(Array(30).fill("a/b"), true).headline, "Tracking 30 trending repos")
  const many = T.notificationText(Array.from({ length: 8 }, (_, i) => `o/r${i}`), false)
  assert.equal(many.headline, "8 new trending repos")
  assert.match(many.body, /\+3 more$/)
  assert.equal(T.notificationText(["o/r"], false).headline, "1 new trending repo")
})

// --- fetch safety ---

const URL_OK = "https://github.com/trending?since=daily"
const ok = { status: 200, bytes: 700000, url: URL_OK }

test("only exact github.com/trending urls are allowed", () => {
  assert.equal(T.isAllowedUrl(URL_OK), true)
  assert.equal(T.isAllowedUrl("https://github.com/trending/rust?since=weekly"), true)
  assert.equal(T.isAllowedUrl("https://github.com/trendingevil.example"), false)
  assert.equal(T.isAllowedUrl("https://github.com.evil.example/trending"), false)
  assert.equal(T.isAllowedUrl("http://github.com/trending"), false)
  assert.equal(T.isAllowedUrl("https://gist.github.com/trending"), false)
})

test("fetch command bounds size, redirects, protocol and time", () => {
  const cmd = T.fetchCommand(URL_OK).join(" ")
  assert.match(cmd, /--max-filesize 5242880/)
  assert.match(cmd, /--max-redirs 0/)
  assert.match(cmd, /--proto =https/)
  assert.match(cmd, /--max-time 30/)
  assert.doesNotMatch(cmd, /(^| )(-L|--location)( |$)/)
  assert.equal(T.fetchCommand(URL_OK).at(-1), URL_OK)
})

test("parses the metadata line from curl stderr", () => {
  assert.deepEqual(T.parseFetchMeta("curl: warning\n\nGHTRENDING-META 200 1234 " + URL_OK + "\n"), { status: 200, bytes: 1234, url: URL_OK })
  assert.equal(T.parseFetchMeta("curl: (6) Could not resolve host"), null)
})

test("checkFetch accepts only a bounded 200 from the requested url", () => {
  assert.equal(T.checkFetch(URL_OK, 0, ok, 700000), "")
  assert.match(T.checkFetch(URL_OK, 63, null, 0), /larger than 5 MB/)
  assert.match(T.checkFetch(URL_OK, 28, null, 0), /timed out/)
  assert.match(T.checkFetch(URL_OK, 6, null, 0), /network error/)
  assert.match(T.checkFetch(URL_OK, 0, { ...ok, status: 301 }, 10), /redirect refused/)
  assert.match(T.checkFetch(URL_OK, 0, { ...ok, status: 429 }, 10), /HTTP 429/)
  assert.match(T.checkFetch(URL_OK, 0, { ...ok, url: "https://evil.example/trending" }, 10), /unexpected final URL/)
  assert.match(T.checkFetch(URL_OK, 0, { ...ok, bytes: T.MAX_RESPONSE_BYTES + 1 }, 10), /too large/)
  assert.match(T.checkFetch(URL_OK, 0, ok, T.MAX_RESPONSE_BYTES + 1), /too large/)
  assert.match(T.checkFetch("https://evil.example/", 0, ok, 10), /non-GitHub/)
  assert.match(T.checkFetch(URL_OK, 0, null, 10), /no response metadata/)
})
