.pragma library

// Data logic for the GitHub Trending plugin: parse github.com/trending, track read state and
// counters, and build the snapshot the panel renders. Pure functions only (no QML types, no IO),
// so tests/trending.test.mjs runs them in node. Every state change returns a new object.

var RANGES = ["daily", "weekly", "monthly"]
var TRENDING_URL = "https://github.com/trending"
var NEW_WINDOW_SECONDS = 24 * 3600
var NOTIFY_LIST_LIMIT = 5
var STATE_VERSION = 1

var ARTICLE_MARKER = '<article class="Box-row">'
var REPO_HREF = /<h2[^>]*>[\s\S]*?href="\/([^"\/]+\/[^"\/]+)"/
var DESCRIPTION = /<p class="col-9[^"]*">([\s\S]*?)<\/p>/
var LANGUAGE = /itemprop="programmingLanguage">([^<]+)</
var LANGUAGE_COLOR = /repo-language-color"\s+style="background-color:\s*(#[0-9A-Fa-f]{3,8})/
var STARS = /\/stargazers"[^>]*>[\s\S]*?<\/svg>\s*([\d,]+)/
var FORKS = /\/forks"[^>]*>[\s\S]*?<\/svg>\s*([\d,]+)/
var PERIOD_STARS = /([\d,]+)\s+stars?\s+(?:today|this week|this month)/
var REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/

var NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " }

// --- parsing -----------------------------------------------------------------

function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, function (whole, code) {
    if (code.charAt(0) === "#") {
      var point = code.charAt(1) === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return isNaN(point) ? whole : String.fromCodePoint(point)
    }
    return NAMED_ENTITIES.hasOwnProperty(code) ? NAMED_ENTITIES[code] : whole
  })
}

function cleanText(text) {
  return decodeEntities(String(text).replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim()
}

function toInt(text) {
  return text ? parseInt(String(text).replace(/,/g, ""), 10) || 0 : 0
}

function capture(pattern, text) {
  var match = pattern.exec(text)
  return match ? match[1] : ""
}

// Returns the repos on a trending page, in rank order.
function parseTrending(page) {
  var chunks = String(page).split(ARTICLE_MARKER).slice(1)
  var repos = []
  chunks.forEach(function (raw) {
    var chunk = raw.split("</article>")[0]
    var name = capture(REPO_HREF, chunk)
    if (name === "") return
    repos.push({
      repo: name,
      url: "https://github.com/" + name,
      description: cleanText(capture(DESCRIPTION, chunk)),
      language: cleanText(capture(LANGUAGE, chunk)),
      languageColor: capture(LANGUAGE_COLOR, chunk),
      stars: toInt(capture(STARS, chunk)),
      forks: toInt(capture(FORKS, chunk)),
      periodStars: toInt(capture(PERIOD_STARS, chunk)),
      rank: repos.length + 1
    })
  })
  return repos
}

function trendingUrl(range, language, spokenLanguage) {
  var url = TRENDING_URL
  if (language) url += "/" + encodeURIComponent(String(language).trim().toLowerCase())
  url += "?since=" + encodeURIComponent(range)
  if (spokenLanguage) url += "&spoken_language_code=" + encodeURIComponent(String(spokenLanguage).trim())
  return url
}

function isValidRepo(name) {
  return REPO_NAME.test(String(name))
}

// --- fetching ----------------------------------------------------------------

// Trending pages are ~700 KB; anything past this is not a trending page.
var MAX_RESPONSE_BYTES = 5 * 1024 * 1024
var FETCH_TIMEOUT_SECONDS = 30
var ALLOWED_URL_PREFIX = "https://github.com/trending"
var FETCH_META_MARKER = "GHTRENDING-META"

// Only exact https://github.com/trending URLs pass, not hosts that merely share the prefix.
function isAllowedUrl(url) {
  var text = String(url)
  if (text.indexOf(ALLOWED_URL_PREFIX) !== 0) return false
  var next = text.charAt(ALLOWED_URL_PREFIX.length)
  return next === "" || next === "/" || next === "?"
}

// curl enforces the byte ceiling while the body streams in (--max-filesize aborts mid-transfer),
// refuses every redirect, and only speaks HTTPS. The metadata line goes to stderr so the body
// on stdout stays untouched.
function fetchCommand(url) {
  return [
    "curl", "--silent", "--show-error",
    "--proto", "=https",
    "--max-redirs", "0",
    "--max-filesize", String(MAX_RESPONSE_BYTES),
    "--max-time", String(FETCH_TIMEOUT_SECONDS),
    "--header", "Accept: text/html",
    "--write-out", "%{stderr}\n" + FETCH_META_MARKER + " %{http_code} %{size_download} %{url_effective}\n",
    "--", url
  ]
}

function parseFetchMeta(stderrText) {
  var lines = String(stderrText || "").split("\n")
  for (var i = lines.length - 1; i >= 0; i--) {
    var parts = lines[i].trim().split(" ")
    if (parts[0] !== FETCH_META_MARKER || parts.length < 4) continue
    return { status: parseInt(parts[1], 10) || 0, bytes: parseInt(parts[2], 10) || 0, url: parts.slice(3).join(" ") }
  }
  return null
}

// Returns "" when the response may be parsed, otherwise the reason it was rejected.
// bodyLength is the received text length, checked again as the final ceiling.
function checkFetch(requestedUrl, exitCode, meta, bodyLength) {
  if (!isAllowedUrl(requestedUrl)) return "refused to fetch a non-GitHub URL"
  if (exitCode === 63) return "response larger than " + (MAX_RESPONSE_BYTES / 1048576) + " MB, aborted"
  if (exitCode === 28) return "timed out after " + FETCH_TIMEOUT_SECONDS + "s"
  if (exitCode !== 0) return "network error (curl exit " + exitCode + ")"
  if (!meta) return "no response metadata"
  if (meta.status >= 300 && meta.status < 400) return "redirect refused (HTTP " + meta.status + ")"
  if (meta.status !== 200) return "HTTP " + meta.status
  if (meta.url !== requestedUrl || !isAllowedUrl(meta.url)) return "unexpected final URL"
  if (meta.bytes > MAX_RESPONSE_BYTES || bodyLength > MAX_RESPONSE_BYTES) return "response too large"
  return ""
}

// --- time --------------------------------------------------------------------

function pad2(n) {
  return n < 10 ? "0" + n : String(n)
}

function dayKey(ts) {
  var d = new Date(ts * 1000)
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate())
}

// --- state -------------------------------------------------------------------

function emptyState() {
  return { version: STATE_VERSION, repos: {} }
}

function parseState(text) {
  try {
    var data = JSON.parse(String(text || ""))
    if (data && typeof data === "object" && data.repos && typeof data.repos === "object") return data
  } catch (e) {
    // Corrupt or missing file: start fresh rather than refusing to load.
  }
  return emptyState()
}

function newEntry(ts) {
  return {
    firstSeen: ts,
    lastTrending: ts,
    trendingDays: [],
    ranges: [],
    seenCount: 0,
    lastSeenDay: "",
    openCount: 0,
    readAt: 0,
    notified: false,
    baseline: false
  }
}

// Returns a copy of state with one entry replaced by update(copyOfEntry); the entry is created if missing.
function withEntry(state, name, ts, update) {
  var repos = Object.assign({}, state.repos)
  var current = repos[name] ? JSON.parse(JSON.stringify(repos[name])) : newEntry(ts)
  repos[name] = update(current)
  return Object.assign({}, state, { repos: repos })
}

function addUnique(list, value) {
  return list.indexOf(value) >= 0 ? list : list.concat([value])
}

// Updates trending counters from freshly fetched ranges ({ daily: [repo...] }).
// Repos found on the very first fetch are the baseline: tracked, but never flagged new.
function recordTrending(state, results, ts) {
  var firstRun = Object.keys(state.repos).length === 0
  var day = dayKey(ts)
  var next = state
  Object.keys(results).forEach(function (range) {
    results[range].forEach(function (repo) {
      next = withEntry(next, repo.repo, ts, function (entry) {
        return Object.assign(entry, {
          baseline: entry.baseline || (firstRun && entry.firstSeen === ts),
          lastTrending: ts,
          trendingDays: addUnique(entry.trendingDays, day),
          ranges: addUnique(entry.ranges, range)
        })
      })
    })
  })
  return next
}

// Counts a sighting at most once per day, so reopening the panel does not inflate it.
function recordSeen(state, names, ts) {
  var day = dayKey(ts)
  return names.reduce(function (acc, name) {
    return withEntry(acc, name, ts, function (entry) {
      if (entry.lastSeenDay === day) return entry
      return Object.assign(entry, { lastSeenDay: day, seenCount: entry.seenCount + 1 })
    })
  }, state)
}

function markRead(state, name, ts, opened) {
  return withEntry(state, name, ts, function (entry) {
    return Object.assign(entry, {
      readAt: ts,
      notified: true,
      openCount: entry.openCount + (opened ? 1 : 0)
    })
  })
}

function markUnread(state, name, ts) {
  return withEntry(state, name, ts, function (entry) {
    return Object.assign(entry, { readAt: 0 })
  })
}

function markAllRead(state, names, ts) {
  return names.reduce(function (acc, name) {
    var entry = acc.repos[name]
    return entry && entry.readAt ? acc : markRead(acc, name, ts, false)
  }, state)
}

// Unread repos from the given list that have not been announced yet.
function pendingNotifications(state, names) {
  return names.filter(function (name) {
    var entry = state.repos[name]
    return !!entry && !entry.readAt && !entry.notified
  })
}

function markNotified(state, names, ts) {
  return names.reduce(function (acc, name) {
    return withEntry(acc, name, ts, function (entry) {
      return Object.assign(entry, { notified: true })
    })
  }, state)
}

// --- cache -------------------------------------------------------------------

function emptyCache() {
  return {
    daily: { fetchedAt: 0, url: "", repos: [] },
    weekly: { fetchedAt: 0, url: "", repos: [] },
    monthly: { fetchedAt: 0, url: "", repos: [] }
  }
}

function parseCache(text) {
  var cache = emptyCache()
  try {
    var data = JSON.parse(String(text || ""))
    RANGES.forEach(function (range) {
      var entry = data ? data[range] : null
      if (entry && Array.isArray(entry.repos)) cache[range] = entry
    })
  } catch (e) {
    // Missing cache just means the next refresh fetches everything.
  }
  return cache
}

function cacheIsFresh(entry, url, maxAgeMinutes, ts) {
  return entry.repos.length > 0 && entry.url === url && ts - entry.fetchedAt < maxAgeMinutes * 60
}

function withRange(cache, range, entry) {
  var next = Object.assign({}, cache)
  next[range] = entry
  return next
}

function uniqueNames(cache, ranges) {
  var seen = {}
  var names = []
  ;(ranges || RANGES).forEach(function (range) {
    cache[range].repos.forEach(function (repo) {
      if (seen[repo.repo]) return
      seen[repo.repo] = true
      names.push(repo.repo)
    })
  })
  return names
}

// --- snapshot ----------------------------------------------------------------

function decorate(repo, state, ts) {
  var entry = state.repos[repo.repo] || {}
  var readAt = entry.readAt || 0
  var firstSeen = entry.firstSeen || ts
  return Object.assign({}, repo, {
    read: readAt > 0,
    isNew: !readAt && !entry.baseline && ts - firstSeen < NEW_WINDOW_SECONDS,
    seenCount: entry.seenCount || 0,
    openCount: entry.openCount || 0,
    trendingDays: entry.trendingDays ? entry.trendingDays.length : 0,
    firstSeen: firstSeen
  })
}

function buildSnapshot(state, cache, ts) {
  var ranges = {}
  var unread = {}
  var fetchedAt = {}
  var unreadNames = {}
  var newNames = {}
  RANGES.forEach(function (range) {
    ranges[range] = cache[range].repos.map(function (repo) { return decorate(repo, state, ts) })
    fetchedAt[range] = cache[range].fetchedAt
    unread[range] = 0
    ranges[range].forEach(function (repo) {
      if (!repo.read) { unread[range]++; unreadNames[repo.repo] = true }
      if (repo.isNew) newNames[repo.repo] = true
    })
  })
  return {
    fetchedAt: fetchedAt,
    ranges: ranges,
    unread: unread,
    unreadTotal: Object.keys(unreadNames).length,
    newTotal: Object.keys(newNames).length,
    trackedTotal: Object.keys(state.repos).length
  }
}

// --- notifications -----------------------------------------------------------

function notificationText(names, firstRun) {
  if (firstRun) {
    return { headline: "Tracking " + names.length + " trending repos", body: "Open the GitHub Trending panel to start reading." }
  }
  var shown = names.slice(0, NOTIFY_LIST_LIMIT)
  var body = shown.join("\n")
  if (names.length > shown.length) body += "\n+" + (names.length - shown.length) + " more"
  return { headline: names.length + " new trending repo" + (names.length === 1 ? "" : "s"), body: body }
}
