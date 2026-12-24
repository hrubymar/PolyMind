<div align="center">

# 🧠 PolyMind

### *Many minds, one workspace.*

**Nine AIs side by side in one window — desktop and mobile** — Grok, Muse, Cursor,
Claude, ChatGPT, Kimi K3, DeepSeek, Gemini and Copilot, plus GitHub and
Azure DevOps panels when you need them.

[![Latest release](https://img.shields.io/github/v/release/hrubymar/PolyMind?style=for-the-badge&color=7c3aed)](https://github.com/hrubymar/PolyMind/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/hrubymar/PolyMind/total?style=for-the-badge&color=2563eb)](https://github.com/hrubymar/PolyMind/releases)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20Android-0ea5e9?style=for-the-badge)](#-download)
[![Website](https://img.shields.io/badge/website-hrubymar.github.io%2FPolyMind-111827?style=for-the-badge)](https://hrubymar.github.io/PolyMind/)

[**🌐 Website**](https://hrubymar.github.io/PolyMind/) ·
[**⬇️ Download**](https://github.com/hrubymar/PolyMind/releases/latest) ·
[**📦 All releases**](https://github.com/hrubymar/PolyMind/releases) ·
[**☕ Buy me a coffee**](https://ko-fi.com/hrubymar)

</div>

---

PolyMind is an Electron app for Windows and Linux, with an Android
app built from the same code (Capacitor). An iOS app exists in the
same codebase, but its CI build currently fails, so **no iOS IPA is
attached to any release yet** — iOS is not installable for now (see
[Android and iOS](#-android-and-ios)). Every service runs in its own
panel with a persistent session, so you sign in once — just like in a
browser — and stay signed in across restarts. No API keys, no extra
subscriptions: it wraps the official websites you already use.

## ⬇️ Download

Grab the latest installer from
[**GitHub Releases**](https://github.com/hrubymar/PolyMind/releases/latest):

| Platform | Package |
| --- | --- |
| 🪟 Windows | `PolyMind.Setup.<version>.exe` (NSIS installer) |
| 🐧 Linux | `PolyMind-<version>.AppImage` or `polymind_<version>_amd64.deb` |
| 🤖 Android | `PolyMind-<version>-android.apk` (sideload) |
| 🍎 iOS | not available yet — no IPA in releases (the iOS build currently fails) |

Older versions live on the
[releases page](https://github.com/hrubymar/PolyMind/releases).
Once installed, PolyMind checks GitHub Releases on startup and every
4 hours and offers updates in a banner at the top. On Windows and
Linux one click downloads and installs the new version (the Linux
.deb asks for your administrator password; the AppImage replaces
itself). On Android one click downloads the APK and hands it to the
system installer, where you confirm the installation — the first
time you also have to allow PolyMind to install unknown apps in the
system settings. There is no iOS update path yet, because there is
no IPA to install.

## ✨ Highlights

### 🎛️ One window, every AI
- Pill toggles in the toolbar show or hide panels — all nine AIs at once
  if you like, plus GitHub and Azure DevOps (Ctrl+1…9, in your chosen order)
- Columns, rows or grid layouts with draggable, remembered dividers
- Double-click a pill to open a panel full-screen; each panel remembers
  its last page and has back / forward / reload / home controls (F5 reloads),
  plus a reset button that destroys a stuck panel and recreates it from its
  home page without losing the sign-in
- Hover a pill to see usage limits and reset times for that AI
  (Claude, ChatGPT/Codex, Cursor, Grok and more)
- A status dot on each pill shows whether that AI is **generating**
  (amber, pulsing), **done** (green, with the response time next to it),
  **waiting for sign-in** (blue) or in an **error** state (red). When
  every AI you sent to has finished, a desktop notification pops up
  with their response times

### 📣 Broadcast, follow up, relay
The gradient **PolyMind pill** (first in the toolbar, Ctrl+0) opens a
special column with the composer and send history. Pick your AIs, write
once, send everywhere:

- **New conversation** — the prompt starts a fresh thread in every
  selected AI (in Muse, a new side chat) and is submitted for you
- **Continue** — follow up in the current threads instead; a draft typed
  in a panel is kept and your prompt is appended after it
- **Relay** — the selected AIs take turns in pill order:
  - *Critique & fix:* the first AI answers, the next critiques it, the
    first one fixes it; rounds = how many critics rotate through
  - *Debate:* two AIs argue opposite positions for a set number of rounds
  - Answers are captured from the panels automatically, progress can be
    stopped any time, and every turn lands in the history

- **Arbiter** — the prompt goes to the selected AIs in parallel,
  PolyMind waits for all their answers, and an **arbiter AI** you pick
  from the combo box compares and evaluates them: strengths and
  weaknesses per answer, a ranking, a winner, and a final synthesized
  answer. The arbiter can be any enabled AI, including one of the selected ones. **Show results** opens
  the prompt, a table of every answer with its response time, and the
  arbiter's summary table; the relay has the same button, showing the
  whole conversation turn by turn in one table

Screenshots of the arbiter and relay results pages are on the
[PolyMind website](https://hrubymar.github.io/PolyMind/#ukazky).

### 🕘 Connected history
The last 100 sends are kept as **connected conversations**: follow-ups to
the same set of AIs are grouped under the original entry (collapsed by
default, expand with one click), including every relay turn. Search the
history, reuse a prompt, or reopen the whole set of conversations with
one click and keep going from there.

### 🔀 Continue in another AI
Every AI panel has a **Continue** button at the bottom. Hover it, pick
another AI, and the whole conversation from the open screen is handed
over as a new conversation with a "take over, summarize where we left
off, suggest the next step" instruction. Very long conversations are
trimmed to their beginning and end.

### ⚙️ Settings subwindow
- **General** — interface language (auto-detected, English by default,
  16 languages including Czech and RTL), screen split
- **AI** — button order and visibility, pill behaviour (side-by-side
  panels or tabs)
- **Development** — GitHub / Azure DevOps order and behaviour (panel or
  full-screen switch); Dev buttons never mix with AI buttons, and the
  separator hides when no Dev panel is visible
- **Updates** — current version and a manual update check

### 🩺 Diagnostics
PolyMind writes a diagnostic log (`polymind.log` in the app data folder;
path and open/reveal buttons are in Settings → General → Diagnostics).
On mobile the same section opens the log in an in-app viewer with
search, copy and share, and exports it to Downloads (Android) or
Files (iOS, once the iOS build works). The **Diagnostic summary** button there builds a compact,
copyable timeline from the log — sends and captured answers per AI,
the turn where a relay got stuck, and answers captured as heading
only — with no prompt or answer texts, so you can send that instead
of the whole log. Nothing is sent automatically.
It records app start, send results for broadcast / relay / Continue,
captured relay answers and panel errors, rotating at 2 MB — handy when
something misbehaves and you want to send the log for analysis. It
contains short excerpts of prompts and answers, so review it before
sharing. Panels don't sleep in the background, and an idle Muse panel
refreshes itself after 5 minutes so notifications and approval requests
don't wait for a manual reload (can be turned off in Diagnostics).

## 🚀 Run from source

You need Node.js 26+ (also pinned in `.nvmrc`).

```bash
npm install
npm start
npm test   # i18n parity, diagnostic summary, send queue, mobile adapter
```

Sign in to each panel on first launch, exactly as in a browser.
PolyMind never sends or stores your passwords — it only keeps session
cookies, like a browser does.

## 🔨 Build installers

```bash
npm run dist:win     # Windows: NSIS installer (.exe)
npm run dist:linux   # Linux: AppImage + .deb
```

The icon (a gradient brain inside three orbit rings) is generated before
the build by `scripts/generate-icon.js`, so the app icon is not
committed as a binary (the website in `docs/` keeps its own copy,
`docs/icon.png`). Output lands in `dist/`. Build Windows installers on Windows and
Linux packages on Linux — or just use the GitHub Actions workflow
(`.github/workflows/build.yml`): every push to `main` builds both,
uploads them as run artifacts and publishes a GitHub Release
`v<version>`, which is also where the in-app autoupdate downloads from.
Bump `version` in `package.json` for the updater to notice a release.

## 📱 Android and iOS

The mobile apps share the desktop renderer (`renderer/`) — broadcast,
follow-up, relay/debate, arbiter, Continue in another AI, history,
status dots and notifications all work the same. On a phone one panel
fills the screen and the other AIs keep running behind it; the PolyMind
composer opens as a full-screen overlay from its pill. Because only
one panel is visible, sending on the phone goes one panel at a time:
each target panel is brought to the front before the prompt is filled
in and submitted (the desktop tabs mode does the same), while the
desktop multi-panel layout keeps sending in parallel. Panels load the
desktop version of each site by default (same controls as on a
computer); Settings → General can switch to the mobile sites.

Mobile builds run in GitHub Actions (`mobile/ci/android.yml` and
`mobile/ci/ios.yml`, copied to `.github/workflows/`): every push to
`main` produces a signed Android **release** APK (not a debug build),
attached to the same GitHub Release as the desktop installers (and
kept as a run artifact too). The iOS workflow exists, but the iOS
build currently fails in CI, so it produces no IPA and nothing iOS
is attached to releases — do not expect an IPA in a release until
that build is fixed. The native projects are generated at build time
by `mobile/scripts/prepare-native.mjs` (Capacitor + the
`PolyMindWebViews` plugin in `mobile/native/`), so the generated
Android/iOS projects are not committed. To build locally:

```bash
cd mobile
npm install
npm run prepare:android   # then: cd android && ./gradlew assembleDebug (local test build)
npm run prepare:ios       # then open ios/App/App.xcodeproj in Xcode (currently failing)
```

Android updates install over the previous version only when signed
with the same key. The CI release build therefore requires all four
`POLYMIND_ANDROID_KEYSTORE_BASE64`, `_PASSWORD`, `_KEY_ALIAS` and
`_KEY_PASSWORD` secrets and fails loudly if any of them is missing,
instead of silently publishing a debug-signed APK whose signature
changes every run. Once the iOS build is fixed, the plan is an
unsigned IPA: install it with AltStore/SideStore (re-signs with your
Apple ID for 7 days) or add an Apple Developer certificate to sign
it properly. Until then there is no IPA to install.

## 📝 Notes

- PolyMind is a shell around the official websites. Sending fills the
  AI's input field on its web page and submits it; if a site redesigns
  its UI, the field/button detection may need a tweak.
- Usage percentages are read from the same endpoints the services' own
  web UIs use, with your signed-in session in the panel. The data goes
  nowhere else, but those endpoints are unofficial and may change.
- Cursor on the web means cloud agents (cursor.com/agents) — a prompt
  there starts a new agent, which may need a repository selected.
- The Azure DevOps panel signs in via
  `app.vssps.visualstudio.com/_signin` and lands on
  [dev.azure.com](https://dev.azure.com/); Microsoft sign-in happens
  inside the panel, not in your default browser.
- Some identity providers (mainly Google) occasionally block sign-in in
  embedded browsers. If that happens, sign in with e-mail, an X account
  or a Meta account instead.
- External links open in your system browser; sign-in windows stay
  inside the app. Your panel selection and send targets are remembered.

## ☕ Support

PolyMind is free. If it saves you some tab-juggling, you can
[**buy me a coffee on Ko-fi**](https://ko-fi.com/hrubymar) — thank you!

<div align="center">

[**🌐 hrubymar.github.io/PolyMind**](https://hrubymar.github.io/PolyMind/) ·
[**⬇️ Latest release**](https://github.com/hrubymar/PolyMind/releases/latest) ·
[**☕ Ko-fi**](https://ko-fi.com/hrubymar)

*Many minds, one workspace.*

</div>
