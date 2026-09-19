# GitHub Trending for Omarchy

A bar widget that shows [github.com/trending](https://github.com/trending) for today, this week and this month.

- Open repos in your browser. Opening one marks it read.
- Three counters per repo: **seen** (days you looked at it in the panel), **opened** (times you opened it), **trending** (days it was on trending).
- A notification when new repos show up that you have not read. Click it to open the panel.
- A red dot on the bar icon while new unread repos are waiting.
- Cached for 60 minutes by default. Refreshes in the background.

## Install

```bash
omarchy plugin add https://github.com/onemohsen/omarchy-gh-trending --enable
```

The icon appears on the right side of the bar. Move it with `omarchy bar move io.github.onemohsen.gh-trending --section left`.

## Remove

```bash
omarchy plugin remove io.github.onemohsen.gh-trending
rm -rf ~/.local/state/gh-trending ~/.cache/gh-trending   # optional: delete read history and cache
```

## Dependencies

None to install. It uses tools that ship with Omarchy: `curl` (fetching), `omarchy-notification-send` (notifications), `xdg-open` (browser), and `wl-copy` (copy URL). It only contacts `https://github.com/trending`.

## Use

| Action | Mouse | Key |
|---|---|---|
| Open or close the panel | left click the icon | — |
| Refresh now | right click the icon | `r` |
| Open trending on github.com | middle click the icon | `o` |
| Move | hover | `j` / `k`, `g` / `G` |
| Open repo (marks read) | click the row | `Enter` / `Space` |
| Toggle read or unread | right click the row | `x` |
| Copy repo URL | middle click the row | `y` |
| Switch range | tabs | `h` / `l`, `d` / `w` / `m`, `1` / `2` / `3` |
| Unread only | button | `u` |
| Mark the whole range read | ✓ button | `a` |

IPC:

```bash
omarchy-shell gh-trending toggle
omarchy-shell gh-trending refresh
omarchy-shell gh-trending unread          # prints the unread count
omarchy-shell gh-trending showRange weekly
```

## Settings

Edit the `io.github.onemohsen.gh-trending` entry in `~/.config/omarchy/shell.json`:

```json
{ "id": "io.github.onemohsen.gh-trending", "defaultRange": "daily", "refreshMinutes": 60,
  "notify": true, "showBadge": true, "unreadOnly": false, "closeOnOpen": false,
  "language": "", "spokenLanguage": "" }
```

`language` uses GitHub's slug (e.g. `rust`). `spokenLanguage` is a code (e.g. `en`).

## Data

- State: `~/.local/state/gh-trending/state.json` (read state, counters)
- Cache: `~/.cache/gh-trending/cache.json`

Repos from the very first fetch count as a baseline. They are unread, but not flagged NEW and not notified.

## How it works

Everything runs inside `omarchy-shell`. There is no Python and no Node at runtime.

- `Trending.js`: pure JS. Parses the trending HTML, tracks read state and counters, builds the list.
- `Model.js`: display helpers (labels, number formatting).
- `Panel.qml`: fetches with `curl`, saves with `FileView`, and draws the bar icon and popup.

### Fetch safety

Each range is fetched one at a time by `curl` with hard limits:

- `--max-filesize 5242880`: the body is capped at 5 MB, enforced while it streams in (curl aborts mid-transfer, exit 63)
- `--max-redirs 0`: redirects are never followed
- `--proto =https`: HTTPS only
- `--max-time 30`: 30 second timeout

Before parsing, `Trending.checkFetch` rejects anything that is not HTTP 200 from the exact requested `https://github.com/trending` URL, or is over 5 MB.

With several monitors, only the bar on the first screen refreshes on its own and sends notifications. The others follow the shared files.

## Tests

```bash
node --test tests/
```
