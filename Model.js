.pragma library

// Pure helpers for Panel.qml. No QML types here, so tests/model.test.mjs can run them in node.

var RANGES = ["daily", "weekly", "monthly"]

var GLYPH_GITHUB = ""
var GLYPH_STAR = ""
var GLYPH_FORK = ""
var GLYPH_EYE = ""
var GLYPH_OPEN = ""
var GLYPH_FIRE = ""
var GLYPH_REFRESH = ""
var GLYPH_CHECK_ALL = "\uf00c"
var GLYPH_GLOBE = ""
var GLYPH_DOT = "●"

function rangeLabel(range) {
  if (range === "weekly") return "This week"
  if (range === "monthly") return "This month"
  return "Today"
}

function periodSuffix(range) {
  if (range === "weekly") return "this week"
  if (range === "monthly") return "this month"
  return "today"
}

function nextRange(range, step) {
  var at = RANGES.indexOf(range)
  if (at < 0) at = 0
  return RANGES[Math.max(0, Math.min(RANGES.length - 1, at + step))]
}

function compact(n) {
  var value = Number(n) || 0
  if (value >= 1000000) return (value / 1000000).toFixed(value >= 10000000 ? 0 : 1).replace(/\.0$/, "") + "m"
  if (value >= 1000) return (value / 1000).toFixed(value >= 10000 ? 0 : 1).replace(/\.0$/, "") + "k"
  return String(value)
}

function ago(ts, nowSeconds) {
  if (!ts) return "never"
  var delta = Math.max(0, nowSeconds - ts)
  if (delta < 60) return "just now"
  if (delta < 3600) return Math.floor(delta / 60) + "m ago"
  if (delta < 86400) return Math.floor(delta / 3600) + "h ago"
  return Math.floor(delta / 86400) + "d ago"
}

function visibleRepos(snapshot, range, unreadOnly) {
  var repos = snapshot && snapshot.ranges && snapshot.ranges[range] ? snapshot.ranges[range] : []
  if (!unreadOnly) return repos
  return repos.filter(function (r) { return !r.read })
}

function statsLine(repo, range) {
  var parts = []
  if (repo.stars) parts.push(GLYPH_STAR + " " + compact(repo.stars))
  if (repo.forks) parts.push(GLYPH_FORK + " " + compact(repo.forks))
  if (repo.periodStars) parts.push("+" + compact(repo.periodStars) + " " + periodSuffix(range))
  return parts.join("   ")
}

function countersLine(repo) {
  var days = repo.trendingDays || 0
  return [
    GLYPH_EYE + " seen " + (repo.seenCount || 0) + "×",
    GLYPH_OPEN + " opened " + (repo.openCount || 0) + "×",
    GLYPH_FIRE + " trending " + days + (days === 1 ? " day" : " days")
  ].join("   ")
}
