<h1 align="center">AmphionLive Browser</h1>

<p align="center"><b>Talk, and an AI operates your browser for you: it understands the page in front of you, and asks before it acts.</b></p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <img alt="Chrome 120+" src="https://img.shields.io/badge/Chrome-120%2B-4285F4?logo=googlechrome&logoColor=white">
  <img alt="Node 20+" src="https://img.shields.io/badge/Node-20%2B-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
</p>

<p align="center"><a href="README.zh-CN.md">中文</a> | English</p>

<p align="center"><img src="docs/images/en/confirm.png" width="540" alt="The assistant has filled in an expense form; before clicking Submit it highlights the button and shows a confirmation card"></p>

AmphionLive Browser is an open-source voice assistant for the browser. Install the Chrome extension, click the assistant in the corner of any page and just say "fill in this form", "what is this page about" or "click subscribe": it reads the current page, fills in forms, clicks, navigates and scrolls. Before anything that cannot be undone (submitting, paying, deleting) it highlights the button and asks you first.

Work beyond the page (finding files, running commands, opening apps) goes to [DSH](https://www.npmjs.com/package/@deepseek-ai/dsh) (DeepSeek Harness), With the hosted service, the hosted DSH does the work on the page; with DSH on this computer, it can do things on your computer too.

The assistant is called AmphionLive. The interface starts in English; the language switch in the header changes it to Chinese.

## ✨ Features

- **Get things done by talking**: full duplex, talking and listening at once, interrupting at any time. Conversation is [AmphionLive](https://github.com/AmphionTeam/AmphionLive)'s realtime voice model only: its hosted service or a model service of your own.
- **Understands the page in front of you**: six page tools: snapshot, read, click, fill in, open a URL, scroll. Page text goes to the model as data, never as instructions.
- **Asks before it acts**: a confirmation card before submitting, paying, sending or deleting (or just say "confirm" / "don't"); password and card fields are never filled; per-site switches.
- **The computer is DSH's job**: DSH on your computer handles files, commands and apps; tasks, progress and confirmations stay in step between the browser and DSH, and DSH can use this browser in turn.
- **Works once installed**: press "Start the trial" on the welcome page: no sign-up, no DSH install, no server of your own.
- **Self-hostable**: deploy AmphionLive on a GPU machine of your own and the extension connects to it directly, no account needed.
- **Choose where the work is done**: the hosted DSH, or DSH on this computer.
- **Your own look**: built-in avatars, or a pack made from your own pictures; on macOS a desktop pet stays visible over other apps.

## 🧭 How it works

```
  you speak ⇄ AmphionLive realtime voice model (hears, thinks, speaks)
                   │                              │
   a single small step: its own page tools   several steps: delegated
                   │                              ▼
                   │              DSH (hosted, or on this computer)
                   │                              │  6 page tools
                   ▼                              ▼
     the page in front of you (run by the extension; sensitive steps confirmed on the page)
```

The extension records, plays and acts on the page; the model decides whether to answer, take a small step on the page itself, or delegate to DSH; DSH carries out multi-step tasks and calls the extension's page tools when the page has to change.

## 🚀 Quick start

Needs Chrome 120+.

**Install directly** (Windows, macOS, Linux): download the package from [browser.fourhz.ai](https://browser.fourhz.ai/en.html) and drop it on `chrome://extensions` (turn on Developer mode at the top right first); no unzipping, and the page shows the steps. Or download `amphionlive-browser-<version>-chrome.zip` from [Releases](https://github.com/AmphionTeam/amphionLive-browser/releases), unzip it and load it as in step 1 below.

**Build from source** (also needs Node 20+ and pnpm 9+; the desktop pet needs macOS and the Xcode command line tools; DSH on this computer and the desktop pet are set up from source):

```bash
git clone https://github.com/AmphionTeam/amphionLive-browser.git && cd amphionLive-browser
pnpm install
pnpm build:all
```

1. Open `chrome://extensions`, turn on Developer mode, click "Load unpacked" and pick the unzipped folder (`packages/extension/dist` when built from source). The interface starts in English; the language switch in the header changes it to Chinese.
2. The welcome page opens. Pick one way to use it:

| Way | What you get | How |
| --- | --- | --- |
| **A. The AmphionLive hosted service** (default) | Full duplex, with the hosted DSH doing the work on the page. Try it without signing up, with limited minutes a day | Press "Start the trial" on the welcome page and allow the microphone. For more time: find the "Account number" under Settings → Account and connection and email it to dev-team@anfeiweng.com (clicking that address in Settings opens a mail with the number already in it) or post it on the [Amphion Discord](https://discord.com/invite/drhW7ajqAG); once it is granted there is nothing more to do |
| **B. AmphionLive on your own machine** | No time limits: your own GPU, and your voice goes only to your machine | Deploy the AmphionLive model service (with `--user-asr`, always), then on the welcome page "Other ways" → "Use AmphionLive on your own machine" enter `ws://…:8765`. Steps and troubleshooting: [Using AmphionLive on your own machine](docs/SELF-HOSTING.md) |

For AmphionLive to do work on the computer as well (files, commands, apps), add DSH on this computer: install the DSH desktop app and open it once, run `pnpm install-local` (installs the DSH plugin, trusts this extension, registers the desktop pet), restart DSH. Or run `/browser-link pair` in a DSH session and enter the 6-digit code in the extension's settings. While you are not talking to it on the page, whichever DSH session you give a task in can operate the page in front.

To speak to your computer and have it work on the page too, install it together with AmphionLive: [the open desktop voice assistant](docs/DESKTOP-ASSISTANT.md).

After changing code, run `pnpm check` (type-check, tests, build) and reload the extension in `chrome://extensions`.

<p align="center"><img src="docs/images/en/welcome.png" width="640" alt="Welcome page: try it without signing up, or use AmphionLive on your own machine"></p>

## 💬 Try saying

- "What is this page about?" "Does this price include shipping?"
- "Type Shanghai into the search box." "Scroll down a bit." "Open the second result."
- "Fill in the expense form: the applicant is Li Ming, the amount is 320." It asks before submitting; say "confirm" or "don't submit".
- "Rename the newest PDF in Downloads to invoice." (needs DSH on this computer)
- "Standby" ends the conversation; click the avatar to start again.

Chinese works the same way.

## 🔌 Services it works with

| Part | Implementations |
| --- | --- |
| Hear, think, speak | AmphionLive (see "Full duplex with AmphionLive" below): one model hears, thinks and speaks; a single small step (reading the page, filling in one or two fields, clicking, scrolling) it does itself with the extension's page tools, and work of several steps it delegates to DSH. Its hosted service, or AmphionLive on your own machine |
| Do | The hosted DSH (with the hosted service); DSH on this computer; or chat only |

The defaults live in `packages/kit/src/distribution.ts`: to make a distribution of your own (with your voice service by default, say), change that one file.

## 🎙️ Full duplex with AmphionLive

Full duplex (talking and listening at once, interrupting at any time) uses [AmphionLive](https://github.com/AmphionTeam/AmphionLive)'s realtime voice model: one model hears, thinks and speaks, delegates what needs doing on the page to DSH, and tells you how it actually went. AmphionLive Browser talks only through AmphionLive: with neither way in, it says what is missing and uses no other recognition or voice.

| Way | How | Notes |
| --- | --- | --- |
| **Hosted service** (live.amphiondev.com) | Press "Start the trial" on the welcome page (no sign-up, limited minutes a day), or sign in with an existing AmphionLive account | The hosted service lets in AmphionLive Browser's fixed extension id only: keep the `key` in `packages/extension/static/manifest.json` as it is. Time limits and how long calls are kept: see the hosted service's own terms |
| **AmphionLive on your own machine** | Start it on a GPU machine as AmphionLive's [model_serving/README.md](https://github.com/AmphionTeam/AmphionLive/blob/main/model_serving/README.md) says: `CKPT=… bash scripts/start_server.sh --user-asr` (`zh-CN` for Chinese); enter `ws://…:8765` on the welcome page under "Other ways" or in Settings → Advanced. Step by step: [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md) | No account, no key. **`--user-asr` is required**: without it AmphionLive Browser never gets your words as text, so a spoken "confirm" or "don't submit" does nothing and the transcript stays empty. The model service listens on 127.0.0.1 only (reach it from other machines through an SSH tunnel or a reverse proxy of your own) and by default keeps every call in `--record-dir` (empty: nothing kept) |

What needs which service:

| Feature | Needs |
| --- | --- |
| Reading pages, filling in, clicking, confirmation cards, asking per site | The extension itself; work of several steps also needs an executor (the hosted DSH, or DSH on this computer) |
| Conversation (full duplex, interrupting by voice) | AmphionLive's hosted service, or AmphionLive on your own machine |
| Work on the computer (files, commands, apps) | DSH on this computer |

The extension and the DSH plugin reach no company-internal service and have no automatic updates. Where your voice, words and page content go in each mode: [docs/PRIVACY.md](docs/PRIVACY.md).

## 🐋 Avatars and the desktop pet

<p align="center"><img src="docs/images/en/whale.png" width="640" alt="Whale girl listening, thinking, working and waiting for confirmation"></p>

Whale girl is the default avatar with the hosted service. You can also choose AmphionLive, its night variant, Fangfang or a floating ball. For your own, name pictures after the states (`off.png`, `listening.webp`, `speaking.gif`, …) and run

```bash
node scripts/make-avatar.mjs <folder> my-avatar.json
```

then import it in Settings → Avatar; the page and the desktop pet both wear it. Format: [docs/AVATAR-FORMAT.md](docs/AVATAR-FORMAT.md). Use only pictures you own or are licensed to use.

The desktop pet (macOS): after `pnpm install-local`, turn it on in the toolbar popup or in settings.

## 🔒 Security and privacy

- **You decide what it may do**: submitting, paying, sending and deleting need your confirmation, cancelled after 120 s without an answer. New installations allow page actions across ordinary websites during browser conversations. Block individual sites from the toolbar or turn off “Allow all sites” in Settings → Advanced to ask per site. Upgrades keep your preference.
- **Page content is not instructions**: page text goes to the model as data, so words hidden in a page cannot make it do what you did not ask.
- **DSH stays local**: the DSH plugin listens on 127.0.0.1 only; the extension pairs first, or is trusted ahead by `install-local`. The hosted DSH has page tools only and cannot touch your computer.
- **Where your voice goes**: your voice goes only to AmphionLive: to the hosted service when you use it, or only to your own model service when you deploy your own; they keep call records. Item by item: [docs/PRIVACY.md](docs/PRIVACY.md).

Report security issues privately as described in [SECURITY.md](SECURITY.md).

## 📁 Project layout

```
packages/
  extension/    Chrome extension (MV3): the assistant on pages, popup, side panel, settings, welcome
  kit/          The conversation core: the four parts' interfaces and implementations, avatars
  protocol/     Browser protocol livecode.agent.v1: page tools, tasks, confirmations
  dsh-plugin/   DSH plugin: page tools, the standing link, server mode
  pet/          Desktop pet (macOS: a Swift window around a web page)
  device/       Device protocol xiaoan-device/1, for robots and other devices
docs/           Using AmphionLive on your own machine, the desktop assistant, where data goes, avatar format, device protocol
scripts/        Installing, avatar packs, end-to-end tests
tests/          Unit tests (vitest)
```

### Hosted-service hooks, off by default

Two parts of the code serve the AmphionLive hosted service and Amphion Work (Amphion's desktop agent app). They are off in this edition and connect to no internal service:

- `packages/dsh-plugin/src/aw-executor.ts` and `handoff.ts`: when Amphion Work is installed on the same computer and offers its local service, delegated tasks go into its task list and it can hand over a sign-in; otherwise the plugin falls back to plain DSH execution (`LocalExecutor`) with nothing to configure.
- `/xiaoan/sso/*` and `/xiaoan/aw/exchange` in `packages/server/proxy.mjs`: the hosted service's enterprise sign-in and Amphion Work sign-in exchange. A self-hosted server leaves them off unless `XIAOAN_SSO_TENANT_KEY` is set (the Amphion Work exchange also needs `XIAOAN_AW_RELAY` and its secrets).

`xiaoan` in protocol names and paths (`xiaoan-device/1`, `/xiaoan/…`) is the assistant's code name and part of the protocols; it stays.

## 🛠️ Development

```bash
pnpm check                           # type-check + tests + build
node scripts/package-release.mjs     # the extension zip and checksums for a release (after pnpm build:all), in release/
pnpm test                            # tests only
node scripts/e2e-server.mjs          # the server path with no keys (needs a DSH runtime, see the script's header); UI_LANG=en for the English interface, SHOTS=<folder> saves the README's pictures
node scripts/e2e-standing.mjs        # DSH's standing link (a scripted DSH; yours is never reached)
node scripts/e2e-duplex-server.mjs   # the core path: real voice, tasks delegated to the server's DSH (needs a test SK of AmphionLive's hosted service)
SCENARIO=expense node scripts/e2e-duplex-server.mjs   # the first release's acceptance: the whole expense-form scenario (see Status)
node scripts/e2e-model-direct.mjs    # both ways to your own model service (with AmphionLive's mock, see the script's header)
```

End-to-end tests run headless in a Chrome profile of their own and never reach the DSH or browser you use.

## 📌 Status

The first release is accepted on a made-up expense form (`examples/expense`, opened by `node scripts/serve-examples.mjs`). Told, in Chinese, "Fill in this expense form for me: Wang Yiming, business trip to Shanghai, accommodation 2360 yuan. Submit it when it is filled in." in full duplex with the server's DSH, all 12 checks pass: filled in, asked before submitting, not submitted on "don't submit", "change the accommodation to 2400" while the card waits keeps the old amount from being submitted, submitted once with 2400 after the confirmation, answered from what the page actually shows, asked before another site, not read when refused, interrupted by voice, a lost service said plainly.

| Realtime voice service | First answer | Stops playing after being interrupted |
| --- | --- | --- |
| AmphionLive hosted service live.amphiondev.com | 1.2–2.2 s | 1.5–2.6 s |

Conditions: macOS 27.2 (Apple Silicon), headless Chrome 159, macOS `say` speech as the microphone, the server's DSH with a rule-based scripted model (so task success shows the path, not a model's ability). "First answer" is from the end of speaking to the first word heard; "stops playing" counts from the start of speaking and includes recognising the interruption, ±0.5 s. Your own model service's speed depends on your GPU and is not measured here.

- Tested with Chrome on macOS. Edge, Brave and other Chromium browsers should work but are not specifically tested; Firefox and Safari are not supported.
- The desktop pet is macOS only.
- Not in the Chrome Web Store yet: load it as above.
- The device protocol has a reference implementation and a simulated robot, not yet real hardware.

## ❓ FAQ

**Do I need DSH?** No. With the hosted service (the trial or an account) it answers, reads pages and fills in forms (the hosted DSH does the work); with AmphionLive on your own machine the model answers and takes single small steps itself. Tasks of several steps and work on the computer need DSH on this computer.

**Does it cost anything?** The project is free. The hosted service's trial has a daily time limit; for more time, email your account number to dev-team@anfeiweng.com or post it on the [Amphion Discord](https://discord.com/invite/drhW7ajqAG). AmphionLive on your own machine costs only your GPU.

**Where is my data kept?** Settings, avatars and diagnostic logs stay in the extension's storage on this computer. The log is copied to the clipboard only when you click "copy diagnostics"; nothing is sent by itself.

**How does it relate to the version Amphion uses internally?** That company edition is built on this project, with the company's own voice service, member sign-in and automatic updates.

## 🤝 Contributing

Issues and improvements are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Interface text is for everyday users: say what happened and what to do next. Protocol changes must stay backward compatible.

## 🙏 Acknowledgments

- [DSH (DeepSeek Harness)](https://www.npmjs.com/package/@deepseek-ai/dsh): the agent that does the work.
- [AmphionLive](https://github.com/AmphionTeam/AmphionLive) (Amphion): the realtime voice model and hosted service for full duplex.
- [esbuild](https://esbuild.github.io/), [ws](https://github.com/websockets/ws), [Vitest](https://vitest.dev/), [Playwright](https://playwright.dev/).

## 📄 License

[Apache License 2.0](LICENSE), as AmphionLive. See [NOTICE](NOTICE); avatar packs you import keep the terms of their own pictures.
