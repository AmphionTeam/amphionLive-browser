# Open desktop voice assistant: AmphionLive + AmphionLive Browser

Say what you want: it works on your computer and on the page in front of you. Three parts, installed together:

- **DSH desktop** (DeepSeek Harness): the agent that does the work
- **The DSH plugin of [AmphionLive](https://github.com/AmphionTeam/AmphionLive)**: voice and the desktop pet
- **AmphionLive Browser** (this repository): lets DSH read and operate pages in Chrome

[中文](DESKTOP-ASSISTANT.zh-CN.md)

## You need

- macOS on Apple silicon (AmphionLive also runs on Windows and Linux; this combination has only been tried on macOS)
- Chrome 120+, Node.js 22.19+, pnpm 9+, Rust (AmphionLive builds its audio engine from source)
- DSH desktop, opened once, with a model set up under Settings → Models: tasks given by voice run on it
- A voice service: a personal key (SK) of the hosted AmphionLive service (live.amphiondev.com, Settings → Account → API / SK), or your own AmphionLive-1.0 model server

## Install

**1. AmphionLive's DSH plugin**

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh --host dsh        # --dry-run shows what it would do
```

**2. Choose the voice service.** The default is the ChatGPT voice login. For AmphionLive, enter the server address and key on its local settings page (run `amphionlive`; [guide](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/hosts/web.md#use-a-hosted-front-end-from-your-own-computer)). It amounts to:

```jsonc
// ~/.config/livecode/config.json
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "wss://live.amphiondev.com/v1/realtime"}}
```

```bash
# ~/.config/livecode/.env (readable by you only)
LIVECODE_REALTIME_API_KEY=<your key>
```

For your own model server use its `ws://…:8765` address; no key.

**3. AmphionLive Browser**

```bash
git clone https://github.com/amphionspace/amphionLive-browser.git && cd amphionLive-browser
pnpm install && pnpm build:all
```

In `chrome://extensions`, turn on Developer mode and load `packages/extension/dist` unpacked. Then:

```bash
pnpm install-local       # the browser plugin into DSH, trusting this extension
```

**4. Quit DSH fully and open it again.**

## Use

1. Open the page you want to work on in Chrome.
2. Open any conversation in DSH and click the pet or the microphone button, or run `/live`.
3. Say, for example, "Fill in 320 as the amount on this page".
4. The first use of a site, and anything that submits, pays, sends or deletes, is asked through DSH's approval first.

No `/browser-link` command is needed: while you are not talking to the extension on the page, whichever session you give a task in can operate the page in front. Once a site has been allowed, other DSH sessions (scheduled ones included) read and fill it without asking; submitting still asks every time.

## Using both

- **One pet.** Use AmphionLive's; the extension's own desktop pet is off by default, leave it off.
- **One conversation at a time.** With voice on in DSH, do not also talk to the extension on the page: they would hear each other. While you talk on the page, DSH sessions have no page tools.

## Troubleshooting

| Symptom | What to do |
| --- | --- |
| DSH says it has no page tools | Check the version is 0.1.3 or later, `pnpm install-local` was run and DSH restarted, the extension's switch that lets DSH use this browser is on, and Chrome is open |
| The extension cannot reach DSH | If another DSH with a browser plugin holds port 47613, keep only one |
| Voice does nothing | See AmphionLive's [troubleshooting](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/troubleshooting.md) |

## What has and has not been tried

- Tried: both plugins in DSH's web profile (CLI 0.2.2-rc.5); synthesized speech recognized by the hosted AmphionLive service, handed to DSH, the page filled (0.1.1, which needed `/browser-link on`); a typed task operating the page with no command (0.1.3). The working model was a test script.
- Not tried: the DSH desktop app, a real microphone, the desktop pet, multi-step tasks on a real model, these steps on a clean computer.
