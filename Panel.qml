import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "Model.js" as Model
import "Trending.js" as Trending

Panel {
  id: root
  moduleName: "io.github.onemohsen.gh-trending"
  ipcTarget: "gh-trending"
  manageIpc: false

  readonly property int refreshMinutes: Math.max(15, Number(setting("refreshMinutes", 60)) || 60)
  readonly property bool notifyEnabled: setting("notify", true) === true
  readonly property bool showBadge: setting("showBadge", true) === true
  readonly property bool closeOnOpen: setting("closeOnOpen", false) === true
  readonly property string language: String(setting("language", "")).trim()
  readonly property string spokenLanguage: String(setting("spokenLanguage", "")).trim()

  readonly property color foreground: bar ? bar.foreground : Commons.Color.foreground
  readonly property color urgent: bar ? bar.urgent : Commons.Color.urgent
  readonly property color accent: Commons.Color.accent
  readonly property color dim: Qt.darker(foreground, 1.55)
  readonly property string fontFamily: bar ? bar.fontFamily : Style.font.family

  readonly property int clockTickMs: 30000
  readonly property int listCap: 640

  readonly property string home: Quickshell.env("HOME")
  readonly property string stateDir: (Quickshell.env("XDG_STATE_HOME") || home + "/.local/state") + "/gh-trending"
  readonly property string cacheDir: (Quickshell.env("XDG_CACHE_HOME") || home + "/.cache") + "/gh-trending"

  // One bar per monitor means one instance per monitor. Only the first screen's instance refreshes
  // on its own and sends notifications; the others follow the shared files.
  readonly property bool leader: {
    var win = root.QsWindow.window
    if (!win || !win.screen || Quickshell.screens.length === 0) return true
    return win.screen.name === Quickshell.screens[0].name
  }

  property string range: Model.RANGES.indexOf(String(setting("defaultRange", "daily"))) >= 0
    ? String(setting("defaultRange", "daily")) : "daily"
  property bool unreadOnly: setting("unreadOnly", false) === true
  property var stateData: Trending.emptyState()
  property var cacheData: Trending.emptyCache()
  property bool dirsReady: false
  property bool stateLoaded: false
  property bool cacheLoaded: false
  property int fetching: 0
  property var fetchJob: null
  property string lastError: ""
  property real nowSeconds: now()
  property int cursorIndex: 0
  property bool cursorActive: false

  readonly property bool ready: dirsReady && stateLoaded && cacheLoaded
  readonly property bool refreshing: fetching > 0
  readonly property var snapshot: Trending.buildSnapshot(stateData, cacheData, nowSeconds)
  readonly property var repos: Model.visibleRepos(snapshot, range, unreadOnly)
  readonly property var cursorRepo: repos.length > 0 ? repos[Math.max(0, Math.min(cursorIndex, repos.length - 1))] : null
  readonly property string trendingPageUrl: Trending.trendingUrl(range, language, spokenLanguage)

  function now() {
    return Math.floor(Date.now() / 1000)
  }

  // --- persistence ---------------------------------------------------------

  function saveState(next) {
    stateData = next
    stateFile.setText(JSON.stringify(next, null, 1) + "\n")
  }

  function saveCache(next) {
    cacheData = next
    cacheFile.setText(JSON.stringify(next) + "\n")
  }

  // --- fetching ------------------------------------------------------------

  function refresh(force) {
    if (!ready || refreshing) return
    var ts = now()
    var pending = Trending.RANGES.filter(function (r) {
      return force || !Trending.cacheIsFresh(cacheData[r], Trending.trendingUrl(r, language, spokenLanguage), refreshMinutes, ts)
    })
    if (pending.length === 0) return

    fetchJob = { ts: ts, pending: pending, results: {}, errors: [] }
    fetching = pending.length
    fetchNext()
  }

  // Ranges are fetched one at a time through a single curl process, so at most one bounded
  // response is in memory.
  function fetchNext() {
    var job = fetchJob
    if (job.pending.length === 0) {
      fetchJob = null
      fetching = 0
      finishRefresh(job.results, job.errors, job.ts)
      return
    }
    var range = job.pending[0]
    var url = Trending.trendingUrl(range, language, spokenLanguage)
    if (!Trending.isAllowedUrl(url)) {
      fetchDone(range, url, "refused to fetch a non-GitHub URL", [])
      return
    }
    fetcher.range = range
    fetcher.url = url
    fetcher.command = Trending.fetchCommand(url)
    fetcher.running = true
  }

  function fetchDone(range, url, error, repos) {
    var job = fetchJob
    if (error !== "") job.errors.push(range + ": " + error)
    else job.results[range] = { fetchedAt: job.ts, url: url, repos: repos }
    job.pending = job.pending.slice(1)
    fetching = job.pending.length
    Qt.callLater(fetchNext)
  }

  function finishRefresh(results, errors, ts) {
    var fetchedRanges = Object.keys(results)
    var cache = fetchedRanges.reduce(function (acc, r) { return Trending.withRange(acc, r, results[r]) }, cacheData)
    var fetched = {}
    fetchedRanges.forEach(function (r) { fetched[r] = results[r].repos })

    var firstRun = Object.keys(stateData.repos).length === 0
    var state = Trending.recordTrending(stateData, fetched, ts)
    var announce = Trending.pendingNotifications(state, Trending.uniqueNames(cache))
    if (notifyEnabled && leader) notify(announce, firstRun)

    if (fetchedRanges.length > 0) saveCache(cache)
    saveState(Trending.markNotified(state, announce, ts))
    lastError = errors.join("; ")
    nowSeconds = ts
  }

  function notify(names, firstRun) {
    if (names.length === 0) return
    var text = Trending.notificationText(names, firstRun)
    Quickshell.execDetached([
      "omarchy-notification-send", "--app-name", "GitHub Trending", "-g", Model.GLYPH_GITHUB, "-u", "normal",
      text.headline, text.body, "--exec", "omarchy-shell", "gh-trending", "open"
    ])
  }

  // --- actions -------------------------------------------------------------

  function setRange(name) {
    if (Model.RANGES.indexOf(name) < 0 || name === range) return
    range = name
    cursorIndex = 0
    if (opened) markSeen()
  }

  function markSeen() {
    if (!ready) return
    var names = Trending.uniqueNames(cacheData, [range])
    if (names.length > 0) saveState(Trending.recordSeen(stateData, names, now()))
  }

  function moveCursor(dy) {
    if (!cursorActive) { cursorActive = true; return }
    if (repos.length === 0) return
    cursorIndex = Math.max(0, Math.min(repos.length - 1, cursorIndex + dy))
  }

  function openRepo(repo) {
    if (!ready || !repo || !Trending.isValidRepo(repo.repo)) return
    saveState(Trending.markRead(stateData, repo.repo, now(), true))
    Quickshell.execDetached(["xdg-open", "https://github.com/" + repo.repo])
    if (closeOnOpen) close()
  }

  function toggleRead(repo) {
    if (!ready || !repo) return
    saveState(repo.read
      ? Trending.markUnread(stateData, repo.repo, now())
      : Trending.markRead(stateData, repo.repo, now(), false))
  }

  function markAllRead() {
    if (!ready) return
    saveState(Trending.markAllRead(stateData, Trending.uniqueNames(cacheData, [range]), now()))
  }

  function copyUrl(repo) {
    if (repo) Quickshell.execDetached(["wl-copy", repo.url])
  }

  function openTrendingPage() {
    Quickshell.execDetached(["xdg-open", trendingPageUrl])
  }

  onReadyChanged: if (ready && leader) refresh(false)
  onCursorIndexChanged: repoList.positionViewAtIndex(cursorIndex, ListView.Contain)
  onReposChanged: if (cursorIndex > repos.length - 1) cursorIndex = Math.max(0, repos.length - 1)
  onLanguageChanged: refresh(true)
  onSpokenLanguageChanged: refresh(true)

  onOpenedChanged: if (opened) {
    cursorActive = false
    cursorIndex = 0
    nowSeconds = now()
    repoList.positionViewAtBeginning()
    markSeen()
    Qt.callLater(function () { keyCatcher.forceActiveFocus() })
  }

  Process {
    running: true
    command: ["mkdir", "-p", root.stateDir, root.cacheDir]
    onExited: root.dirsReady = true
  }

  // Watched, so every monitor's instance follows writes made by the others.
  FileView {
    id: stateFile
    path: root.stateDir + "/state.json"
    watchChanges: true
    atomicWrites: true
    printErrors: false
    onLoaded: { root.stateData = Trending.parseState(text()); root.stateLoaded = true }
    onLoadFailed: root.stateLoaded = true
    onFileChanged: reload()
  }

  FileView {
    id: cacheFile
    path: root.cacheDir + "/cache.json"
    watchChanges: true
    atomicWrites: true
    printErrors: false
    onLoaded: { root.cacheData = Trending.parseCache(text()); root.cacheLoaded = true }
    onLoadFailed: root.cacheLoaded = true
    onFileChanged: reload()
  }

  // curl bounds size, time, protocol and redirects; checkFetch re-verifies before anything is parsed.
  Process {
    id: fetcher
    property string range: ""
    property string url: ""
    running: false
    command: []
    stdout: StdioCollector { id: fetchBody; waitForEnd: true }
    stderr: StdioCollector { id: fetchMeta; waitForEnd: true }
    onExited: function (exitCode) {
      var body = fetchBody.text
      var error = Trending.checkFetch(url, exitCode, Trending.parseFetchMeta(fetchMeta.text), body.length)
      var repos = error === "" ? Trending.parseTrending(body) : []
      if (error === "" && repos.length === 0) error = "no repos found (GitHub layout changed?)"
      root.fetchDone(range, url, error, repos)
    }
  }

  Timer {
    interval: root.refreshMinutes * 60000
    running: root.leader
    repeat: true
    onTriggered: root.refresh(false)
  }

  Timer {
    interval: root.clockTickMs
    running: root.opened
    repeat: true
    onTriggered: root.nowSeconds = root.now()
  }

  IpcHandler {
    target: root.ipcTarget
    function open(): void { root.open() }
    function close(): void { root.close() }
    function toggle(): void { root.toggle() }
    function refresh(): string { root.refresh(true); return "ok" }
    function unread(): string { return String(root.snapshot.unreadTotal) }
    function showRange(name: string): void { root.setRange(name); root.open() }
  }

  // --- bar -----------------------------------------------------------------

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: Model.GLYPH_GITHUB
    tooltipText: root.opened ? "" : root.snapshot.newTotal + " new, " + root.snapshot.unreadTotal + " unread trending repos"
    onPressed: function (buttonCode) {
      if (buttonCode === Qt.RightButton) root.refresh(true)
      else if (buttonCode === Qt.MiddleButton) root.openTrendingPage()
      else root.toggle()
    }
  }

  Rectangle {
    visible: root.showBadge && root.snapshot.newTotal > 0
    width: Style.space(6)
    height: width
    radius: width / 2
    color: root.urgent
    anchors.top: button.top
    anchors.right: button.right
    anchors.topMargin: Style.space(5)
    anchors.rightMargin: Style.space(4)
  }

  // --- popup ---------------------------------------------------------------

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    open: root.opened
    focusTarget: keyCatcher
    contentWidth: panel.fittedContentWidth(Style.space(480))
    contentHeight: panel.fittedContentHeight(Style.space(root.listCap), Style.space(root.listCap))

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      onMoveRequested: function (dx, dy) {
        if (dx !== 0) root.setRange(Model.nextRange(root.range, dx))
        else root.moveCursor(dy)
      }
      onActivateRequested: if (root.cursorActive) root.openRepo(root.cursorRepo)
      onDeleteRequested: root.toggleRead(root.cursorRepo)
      onCloseRequested: root.close()
      onTabRequested: function (direction) { root.switchPanel(direction) }
      onTextKey: function (t) {
        if (t === "d" || t === "1") root.setRange("daily")
        else if (t === "w" || t === "2") root.setRange("weekly")
        else if (t === "m" || t === "3") root.setRange("monthly")
        else if (t === "u") { root.unreadOnly = !root.unreadOnly; root.cursorIndex = 0 }
        else if (t === "r") root.refresh(true)
        else if (t === "a") root.markAllRead()
        else if (t === "o") root.openTrendingPage()
        else if (t === "y") root.copyUrl(root.cursorRepo)
        else if (t === "g") { root.cursorActive = true; root.cursorIndex = 0 }
        else if (t === "G") { root.cursorActive = true; root.cursorIndex = Math.max(0, root.repos.length - 1) }
      }

      ColumnLayout {
        anchors.fill: parent
        spacing: Style.space(10)

        PanelHero {
          Layout.fillWidth: true
          title: "GitHub Trending"
          meta: root.refreshing ? "Refreshing…"
            : root.snapshot.unreadTotal + " unread · updated " + Model.ago(root.snapshot.fetchedAt[root.range], root.nowSeconds)
          detail: root.snapshot.newTotal > 0 ? root.snapshot.newTotal + " new" : ""
          foreground: root.foreground
          fontFamily: root.fontFamily
          iconComponent: Component {
            Text {
              textFormat: Text.PlainText
              text: Model.GLYPH_GITHUB
              color: root.foreground
              font.family: root.fontFamily
              font.pixelSize: Style.font.display
            }
          }
        }

        ButtonGroup {
          Layout.fillWidth: true
          focusable: false
          foreground: root.foreground
          fontFamily: root.fontFamily
          value: root.range
          options: Model.RANGES.map(function (r) {
            var count = root.snapshot.unread[r] || 0
            return { value: r, label: Model.rangeLabel(r) + (count > 0 ? "  " + count : "") }
          })
          onChanged: function (value) { root.setRange(value) }
        }

        RowLayout {
          Layout.fillWidth: true
          spacing: Style.space(6)

          Button {
            text: "Unread only"
            bordered: true
            selected: root.unreadOnly
            foreground: root.foreground
            fontFamily: root.fontFamily
            fontSize: Style.font.bodySmall
            onClicked: { root.unreadOnly = !root.unreadOnly; root.cursorIndex = 0 }
          }

          Item { Layout.fillWidth: true }

          PanelActionButton {
            iconText: Model.GLYPH_REFRESH
            tooltipText: "Refresh now (r)"
            foreground: root.foreground
            fontFamily: root.fontFamily
            enabled: !root.refreshing
            onClicked: root.refresh(true)
          }
          PanelActionButton {
            iconText: Model.GLYPH_CHECK_ALL
            tooltipText: "Mark all " + Model.rangeLabel(root.range).toLowerCase() + " read (a)"
            foreground: root.foreground
            fontFamily: root.fontFamily
            onClicked: root.markAllRead()
          }
          PanelActionButton {
            iconText: Model.GLYPH_GLOBE
            tooltipText: "Open on github.com (o)"
            foreground: root.foreground
            fontFamily: root.fontFamily
            onClicked: root.openTrendingPage()
          }
        }

        Text {
          textFormat: Text.PlainText
          visible: root.lastError !== ""
          Layout.fillWidth: true
          text: root.lastError
          color: root.urgent
          font.family: root.fontFamily
          font.pixelSize: Style.font.bodySmall
          wrapMode: Text.WordWrap
          maximumLineCount: 3
          elide: Text.ElideRight
        }

        PanelSeparator {
          Layout.fillWidth: true
          foreground: root.foreground
        }

        Item {
          Layout.fillWidth: true
          Layout.fillHeight: true

          ListView {
            id: repoList
            anchors.fill: parent
            clip: true
            spacing: Style.space(2)
            boundsBehavior: Flickable.StopAtBounds
            model: root.repos
            ScrollBar.vertical: ScrollBar { policy: ScrollBar.AsNeeded }
            delegate: RepoRow {}
          }

          Text {
            textFormat: Text.PlainText
            anchors.centerIn: parent
            width: parent.width
            visible: root.repos.length === 0
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.WordWrap
            text: root.refreshing ? "Fetching GitHub Trending…"
              : root.unreadOnly ? "All caught up. Press u to show read repos."
              : "Nothing here yet. Press r to refresh."
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.body
          }
        }

        Text {
          textFormat: Text.PlainText
          Layout.fillWidth: true
          text: "j/k move · ⏎ open · x read · h/l or d/w/m range · u unread · a all read · r refresh · y copy"
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
          wrapMode: Text.WordWrap
          horizontalAlignment: Text.AlignHCenter
        }
      }
    }
  }

  component RepoRow: CursorSurface {
    id: row
    required property var modelData
    required property int index

    width: ListView.view ? ListView.view.width : 0
    hasCursor: root.cursorActive && root.cursorIndex === index
    foreground: root.foreground
    implicitHeight: rowColumn.implicitHeight + Style.space(14)

    MouseArea {
      anchors.fill: parent
      hoverEnabled: true
      acceptedButtons: Qt.LeftButton | Qt.RightButton | Qt.MiddleButton
      cursorShape: Qt.PointingHandCursor
      onEntered: { root.cursorActive = true; root.cursorIndex = row.index }
      onClicked: function (mouse) {
        if (mouse.button === Qt.RightButton) root.toggleRead(row.modelData)
        else if (mouse.button === Qt.MiddleButton) root.copyUrl(row.modelData)
        else root.openRepo(row.modelData)
      }
    }

    ColumnLayout {
      id: rowColumn
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      anchors.leftMargin: Style.space(10)
      anchors.rightMargin: Style.space(10)
      spacing: Style.space(3)

      RowLayout {
        Layout.fillWidth: true
        spacing: Style.space(6)

        Text {
          textFormat: Text.PlainText
          text: Model.GLYPH_DOT
          color: row.modelData.isNew ? root.urgent : root.accent
          opacity: row.modelData.read ? 0.0 : 1.0
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }

        Text {
          textFormat: Text.PlainText
          text: "#" + row.modelData.rank
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }

        Text {
          textFormat: Text.PlainText
          Layout.fillWidth: true
          text: row.modelData.repo
          color: root.foreground
          opacity: row.modelData.read ? 0.7 : 1.0
          font.family: root.fontFamily
          font.pixelSize: Style.font.body
          font.bold: !row.modelData.read
          elide: Text.ElideRight
        }

        Rectangle {
          visible: row.modelData.isNew
          implicitWidth: newLabel.implicitWidth + Style.space(8)
          implicitHeight: newLabel.implicitHeight + Style.space(2)
          radius: Style.cornerRadius
          color: "transparent"
          border.width: 1
          border.color: root.urgent

          Text {
            id: newLabel
            textFormat: Text.PlainText
            anchors.centerIn: parent
            text: "NEW"
            color: root.urgent
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
            font.bold: true
          }
        }
      }

      Text {
        textFormat: Text.PlainText
        visible: row.modelData.description !== ""
        Layout.fillWidth: true
        text: row.modelData.description
        color: root.foreground
        opacity: 0.75
        font.family: root.fontFamily
        font.pixelSize: Style.font.bodySmall
        wrapMode: Text.WordWrap
        maximumLineCount: 2
        elide: Text.ElideRight
      }

      RowLayout {
        Layout.fillWidth: true
        spacing: Style.space(6)

        Rectangle {
          visible: row.modelData.language !== ""
          implicitWidth: Style.space(8)
          implicitHeight: Style.space(8)
          radius: width / 2
          color: row.modelData.languageColor !== "" ? row.modelData.languageColor : root.dim
        }

        Text {
          textFormat: Text.PlainText
          visible: row.modelData.language !== ""
          text: row.modelData.language
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }

        Text {
          textFormat: Text.PlainText
          Layout.fillWidth: true
          text: Model.statsLine(row.modelData, root.range)
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
          elide: Text.ElideRight
        }
      }

      Text {
        textFormat: Text.PlainText
        Layout.fillWidth: true
        text: Model.countersLine(row.modelData)
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        elide: Text.ElideRight
      }
    }
  }
}
