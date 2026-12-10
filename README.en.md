<h1 align="center">AmphionLive Browser</h1>

<p align="center"><b>Talk, and an AI operates your browser for you: it understands the page in front of you, and asks before it acts.</b></p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue.svg"></a>
  <img alt="Chrome 120+" src="https://img.shields.io/badge/Chrome-120%2B-4285F4?logo=googlechrome&logoColor=white">
  <img alt="Node 20+" src="https://img.shields.io/badge/Node-20%2B-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
</p>

<p align="center"><a href="README.md">中文</a> | English</p>

<p align="center"><img src="docs/images/en/confirm.png" width="540" alt="The assistant has filled in an expense form; before clicking Submit it highlights the button and shows a confirmation card"></p>

AmphionLive Browser is an open-source voice assistant for the browser. Install the Chrome extension, click the assistant in the corner of any page and just say "fill in this form", "what is this page about" or "click subscribe": it reads the current page, fills in forms, clicks, navigates and scrolls. Before anything that cannot be undone (submitting, paying, deleting) it highlights the button and asks you first.

Work beyond the page (finding files, running commands, opening apps) goes to [DSH](https://www.npmjs.com/package/@deepseek-ai/dsh) (DeepSeek Harness), either on your own computer or on a server you run.

The assistant is called Xiao An (小安). The interface follows the browser's language: English, or Chinese in a Chinese browser.

## ✨ Features

- **Get things done by talking**: full duplex, talking and listening at once, interrupting at any time. Conversation is [AmphionLive](https://github.com/AmphionTeam/AmphionLive)'s realtime voice model only: its hosted service or a model service of your own.
- **Understands the page in front of you**: six page tools: snapshot, read, click, fill in, open a URL, scroll. Page text goes to the model as data, never as instructions.
- **Asks before it acts**: a confirmation card before submitting, paying, sending or deleting (or just say "confirm" / "don't"); password and card fields are never filled; per-site switches.
- **The computer is DSH's job**: DSH on your computer handles files, commands and apps; tasks, progress and confirmations stay in step between the browser and DSH, and DSH can use this browser in turn.
- **Works once installed**: sign in with an AmphionLive account, or try it for a limited time with a 4Hz account's API key; no DSH install, no server of your own.
- **Self-hostable**: run an AmphionLive-1.0 model service of your own; or deploy the server (a DSH with page tools only plus a proxy) and hand users one connection link.
- **Choose where the work is done**: the hosted DSH, DSH on your own server, or DSH on this computer.
- **Your own look**: built-in avatars, or a pack made from your own pictures; on macOS a desktop pet stays visible over other apps.

## 🧭 How it works

```
  you speak ⇄ AmphionLive realtime voice model (hears, thinks, speaks)
                   │                              │
   a single small step: its own page tools   several steps: delegated
                   │                              ▼
                   │           DSH (hosted, on your server, or on this computer)
                   │                              │  6 page tools
                   ▼                              ▼
     the page in front of you (run by the extension; sensitive steps confirmed on the page)
```

The extension records, plays and acts on the page; the model decides whether to answer, take a small step on the page itself, or delegate to DSH; DSH carries out multi-step tasks and calls the extension's page tools when the page has to change.

## 🚀 Quick start

Needs Chrome 120+.

**Install directly**: download the latest `amphionlive-browser-<version>-chrome.zip` from [Releases](https://github.com/amphionspace/amphionLive-browser/releases) and unzip it.

**Build from source** (also needs Node 20+ and pnpm 9+; the desktop pet needs macOS and the Xcode command line tools; DSH on this computer and the desktop pet are set up from source):

```bash
git clone https://github.com/amphionspace/amphionLive-browser.git && cd amphionLive-browser
pnpm install
pnpm build:all
```

1. Open `chrome://extensions`, turn on Developer mode, click "Load unpacked" and pick the unzipped folder (`packages/extension/dist` when built from source). The interface follows the browser's language: English, or Chinese in a Chinese browser.
2. The welcome page opens. Pick one of the three ways below, then click the button to allow the microphone.

| Way | What you get | How |
| --- | --- | --- |
| **A. An AmphionLive account** | The full experience: full duplex, with the hosted DSH doing the work on the page | Click 账号登录 on the welcome page or in settings and sign in with your organization's account on the AmphionLive page that opens; with an invite link, paste it on the welcome page and add your name to open an account of your own |
| **B. A 4Hz account** (limited trial, **coming soon**: see 4Hz's announcements) | The same, but the length of a call, the time per day and calls at once are limited, as the service sets them | Register at [fourhz.cn](https://fourhz.cn) (China) or [fourhz.ai](https://fourhz.ai) (elsewhere) and create a key under API Keys in its console; in the extension, Settings → Advanced → 没有账号时: enter the key and pick where you registered. Whether it is charged: see 4Hz's own terms |
| **C. Your own model service** | No limits: your own GPU | Deploy an AmphionLive-1.0 model service (see "Full duplex with AmphionLive" below); Settings → Advanced → 自建模型服务地址 `ws://…:8765` |

Signed in and with a 4Hz key as well: the account is used.

Other ways, for those who want to choose every part:

| Way | For | How |
| --- | --- | --- |
| DSH on this computer | The page and the computer | Install the DSH desktop app and open it once, run `pnpm install-local` (installs the DSH plugin, trusts this extension, registers the desktop pet), restart DSH. Or run `/browser-link pair` in a DSH session and enter the 6-digit code in the extension's settings. While you are not talking to it on the page, whichever DSH session you give a task in can operate the page in front |
| A connection link | A team: a server of your own, no keys for users | An admin deploys the server ([docs/SELF-HOSTING.md](docs/SELF-HOSTING.md)) and hands out `https://host/xiaoan#code`; paste it on the welcome page or in settings |

To speak to your computer and have it work on the page too, install it together with AmphionLive: [the open desktop voice assistant](docs/DESKTOP-ASSISTANT.en.md).

After changing code, run `pnpm check` (type-check, tests, build) and reload the extension in `chrome://extensions`.

<p align="center"><img src="docs/images/en/welcome.png" width="420" alt="Welcome page: paste a connection link, allow the microphone"></p>

## 💬 Try saying

- "What is this page about?" "Does this price include shipping?"
- "Type Shanghai into the search box." "Scroll down a bit." "Open the second result."
- "Fill in the expense form: the applicant is Li Ming, the amount is 320." It asks before submitting; say "confirm" or "don't submit".
- "Rename the newest PDF in Downloads to invoice." (needs DSH on this computer)
- "Standby" sends it to standby; "Xiao An, Xiao An" calls it back.

Chinese works the same way (「这页讲了什么？」「确认」「不提交」「退下」「小安小安」).

## 🔌 Services it works with

| Part | Implementations |
| --- | --- |
| Hear, think, speak | AmphionLive (see "Full duplex with AmphionLive" below): one model hears, thinks and speaks; a single small step (reading the page, filling in one or two fields, clicking, scrolling) it does itself with the extension's page tools, and work of several steps it delegates to DSH. Its hosted service (an account or a 4Hz account), or an AmphionLive-1.0 model service of your own |
| Do | The hosted DSH (an account or a 4Hz account); DSH on the server (a connection link); DSH on this computer; or chat only |

The defaults live in `packages/kit/src/distribution.ts`: to make a distribution of your own (with your voice service by default, say), change that one file.

## 🎙️ Full duplex with AmphionLive

Full duplex (talking and listening at once, interrupting at any time) uses [AmphionLive](https://github.com/AmphionTeam/AmphionLive)'s realtime voice model: one model hears, thinks and speaks, delegates what needs doing on the page to DSH, and tells you how it actually went. AmphionLive Browser talks only through AmphionLive: with none of the three ways in, it says what is missing and uses no other recognition or voice.

| Way | How | Notes |
| --- | --- | --- |
| **Hosted service** (live.amphiondev.com) | Sign in with an AmphionLive account in the extension, or enter a 4Hz account's API key (see "Quick start" above). A team that wants one place to manage it can also put a personal SK of the hosted service on a server it deploys (`LIVECODE_GATEWAY=https://live.amphiondev.com`, `LIVECODE_API_KEYS=<SK>`) and hand out connection links | The hosted service lets in AmphionLive Browser's fixed extension id only: keep the `key` in `packages/extension/static/manifest.json` as it is. Accounts, time limits and how long calls are kept: see the hosted service's own terms |
| **Your own model service** (AmphionLive-1.0) | Start it on a GPU machine as AmphionLive's [model_serving/README.md](https://github.com/AmphionTeam/AmphionLive/blob/main/model_serving/README.md) says: `CKPT=… bash scripts/start_server.sh --user-asr --asr-language en-US` (`zh-CN` for Chinese). In the extension: Settings → Advanced → 自建模型服务地址 `ws://…:8765`; or on your server `AMPHIONLIVE_MODEL_URL=ws://…:8765` and users use a connection link | No account, no key. **`--user-asr` is required**: without it AmphionLive Browser never gets your words as text, so a spoken 「确认」 or 「不提交」 does nothing and the transcript stays empty. The model service listens on 127.0.0.1 only (reach it through an SSH tunnel or a reverse proxy of your own), takes one call at a time and by default keeps every call in `--record-dir` (empty: nothing kept) |

What needs which service:

| Feature | Needs |
| --- | --- |
| Reading pages, filling in, clicking, confirmation cards, asking per site | The extension + an executor (DSH on this computer, or the server's DSH) |
| Conversation (full duplex, interrupting by voice) | AmphionLive's hosted service (an account or a 4Hz account) or your own model service |
| Work on the computer (files, commands, apps) | DSH on this computer |

The extension, the server and the DSH plugin reach no company-internal service and have no automatic updates. Where your voice, words and page content go in each mode: [docs/PRIVACY.md](docs/PRIVACY.md).

## 🖥️ Self-hosting

The server is a DSH with page tools only (one session per visitor; shell, files and web access off) plus a proxy. Model keys stay on the server; users get a connection link.

```bash
docker build -f packages/server/Dockerfile -t amphionlive-browser-server .
docker run --rm amphionlive-browser-server --new-code https://your.host/xiaoan    # an access code and its link
docker run -d -p 127.0.0.1:8790:8790 \
  -e XIAOAN_ACCESS_CODES='code' \
  -e MODEL_BASE_URL='https://…/v1' -e MODEL='model' -e MODEL_API_KEY='…' \
  amphionlive-browser-server
```

Put it behind an HTTPS reverse proxy. Full duplex, voice services and limits: [docs/SELF-HOSTING.md](docs/SELF-HOSTING.md) (in Chinese). `scripts/e2e-server.mjs` runs the whole path on your machine with no keys at all.

## 🐱 Avatars and the desktop pet

<p align="center"><img src="docs/images/en/settings.png" width="640" alt="Settings: account and connection, desktop pet, avatars"></p>

Built in: Xiao An, Xiao An at night, Fangfang (a robot) and a floating ball. For your own, name pictures after the states (`off.png`, `listening.webp`, `speaking.gif`, …) and run

```bash
node scripts/make-avatar.mjs <folder> my-avatar.json
```

then import it in Settings → Avatar; the page and the desktop pet both wear it. Format: [docs/AVATAR-FORMAT.md](docs/AVATAR-FORMAT.md). Use only pictures you own or are licensed to use.

The desktop pet (macOS): after `pnpm install-local`, turn it on in the toolbar popup or in settings.

## 🔒 Security and privacy

- **You decide what it may do**: submitting, paying, sending and deleting need your confirmation, cancelled after 120 s without an answer. Each site is asked about at its first use; starting a conversation from AmphionLive Browser on a page allows that page. Settings can allow every site at once, or turn single sites off.
- **Page content is not instructions**: page text goes to the model as data, so words hidden in a page cannot make it do what you did not ask.
- **DSH stays local**: the DSH plugin listens on 127.0.0.1 only; the extension pairs first, or is trusted ahead by `install-local`. The server's DSH has page tools only and cannot touch the user's computer.
- **Where your voice goes**: your voice goes only to AmphionLive: straight to the hosted service with an account, through 4Hz to it with a 4Hz account, or to your own model service; they keep call records. Item by item: [docs/PRIVACY.md](docs/PRIVACY.md).

Report security issues privately as described in [SECURITY.md](SECURITY.md).

## 📁 Project layout

```
packages/
  extension/    Chrome extension (MV3): the assistant on pages, popup, side panel, settings, welcome
  kit/          The conversation core: the four parts' interfaces and implementations, avatars
  protocol/     Browser protocol livecode.agent.v1: page tools, tasks, confirmations
  dsh-plugin/   DSH plugin: page tools, the standing link, server mode
  pet/          Desktop pet (macOS: a Swift window around a web page)
  server/       Server: the restricted DSH and the proxy, with a Dockerfile
  device/       Device protocol xiaoan-device/1, for robots and other devices
docs/           Self-hosting, avatar format, device protocol
scripts/        Installing, avatar packs, end-to-end tests
tests/          Unit tests (vitest)
```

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

The first release is accepted on a made-up expense form (`examples/expense`, opened by `node scripts/serve-examples.mjs`). Told 「帮我把这张报销单填好：王一鸣，上海出差，住宿费 2360 元。填好以后提交。」 in full duplex with the server's DSH, all 12 checks pass: filled in, asked before submitting, not submitted on 「不提交」, 「住宿费改成 2400」 while the card waits keeps the old amount from being submitted, submitted once with 2400 after the confirmation, answered from what the page actually shows, asked before another site, not read when refused, interrupted by voice, a lost service said plainly.

| Realtime voice service | First answer | Stops playing after being interrupted |
| --- | --- | --- |
| AmphionLive hosted service live.amphiondev.com | 1.2–2.2 s | 1.5–2.6 s |

Conditions: macOS 27.2 (Apple Silicon), headless Chrome 159, macOS `say` speech as the microphone, the server's DSH with a rule-based scripted model (so task success shows the path, not a model's ability). "First answer" is from the end of speaking to the first word heard; "stops playing" counts from the start of speaking and includes recognising the interruption, ±0.5 s. Your own model service's speed depends on your GPU and is not measured here.

- Tested with Chrome on macOS. Edge, Brave and other Chromium browsers should work but are not specifically tested; Firefox and Safari are not supported.
- The desktop pet is macOS only.
- Not in the Chrome Web Store yet: load it as above.
- The device protocol `xiaoan-device/1` has a reference implementation and a simulated robot, not yet real hardware.

## ❓ FAQ

**Do I need DSH?** No. With an AmphionLive account, a 4Hz account or a connection link it answers, reads pages and fills in forms (the hosted or the server's DSH does the work); with only your own model service address the model answers and takes single small steps itself. Work on the computer needs DSH on that computer.

**Does it cost anything?** The project is free. The hosted service, 4Hz and the model behind the server's DSH charge or limit time as their own terms say; a model service of your own costs only your GPU.

**Where is my data kept?** Settings, avatars and diagnostic logs stay in the extension's storage on this computer. The log is copied to the clipboard only when you click "copy diagnostics"; nothing is sent by itself.

**What is Xiao An (小安)?** The assistant's default name. Amphion's product 小安 is a distribution of this project with the company's own voice service, member sign-in and automatic updates.

## 🤝 Contributing

Issues and improvements are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Interface text is for everyday users: say what happened and what to do next. Protocol changes must stay backward compatible.

## 🙏 Acknowledgments

- [DSH (DeepSeek Harness)](https://www.npmjs.com/package/@deepseek-ai/dsh): the agent that does the work.
- [AmphionLive](https://github.com/AmphionTeam/AmphionLive) (Amphion): the realtime voice model and hosted service for full duplex.
- [esbuild](https://esbuild.github.io/), [ws](https://github.com/websockets/ws), [Vitest](https://vitest.dev/), [Playwright](https://playwright.dev/).

## 📄 License

[Apache License 2.0](LICENSE), as AmphionLive. See [NOTICE](NOTICE); avatar packs you import keep the terms of their own pictures.
