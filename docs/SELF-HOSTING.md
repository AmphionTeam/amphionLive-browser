# Using AmphionLive on your own machine

There are two ways to use AmphionLive Browser:

- **The AmphionLive hosted service**: works once installed. Press "Start the trial" on the welcome page: no sign-up, a limited number of minutes a day. Nothing to deploy.
- **AmphionLive on your own machine**: start the [AmphionLive](https://github.com/AmphionTeam/AmphionLive) model service on a GPU machine of your own and the extension connects to it directly. No account, no time limit, and your voice goes only to your own machine.

This guide covers the second.

## 1. Start the model service

Prepare the GPU machine and the model weights as AmphionLive's [model_serving/README.md](https://github.com/AmphionTeam/AmphionLive/blob/main/model_serving/README.md) describes, then start it:

```bash
CKPT=… bash scripts/start_server.sh --user-asr   # language is detected; add --asr-language en-US or zh-CN to fix it
```

**`--user-asr` is required.** Without it the extension never gets your words as text: saying "confirm" or "don't submit" does nothing, and the side panel does not show what you said.

By default the model service listens on `127.0.0.1:8765` on its own machine only. The first load takes 5–15 minutes; it is ready when the log prints `listening on ws://127.0.0.1:8765`. A service started with `start_server.sh` takes one call at a time: for more people, start more as AmphionLive's guide says, or use its batched server. With little free GPU memory, pick a model size from its "Choose settings for your GPU".

Calls are recorded to `runs/recordings` by default (for troubleshooting); add `--record-dir ''` to keep nothing.

## 2. Make it reachable from the browser

| Where the model service runs | Address to enter in the extension |
| --- | --- |
| On this computer | `ws://127.0.0.1:8765` |
| On another machine (an SSH tunnel is recommended) | First run `ssh -N -L 8765:127.0.0.1:8765 your-user@gpu-machine` on this computer, then enter `ws://127.0.0.1:8765` |
| Behind an HTTPS reverse proxy of your own | `wss://your.host/path` |

The model service has no accounts of its own: anyone who can reach it can use it. Do not expose it directly to the internet; if you use a reverse proxy, add access control there yourself (allow only your internal network, say, or put a sign-in in front).

## 3. Enter the address in the extension

- **The first time**: once the extension is installed, the welcome page opens. Click "Other ways: your own AmphionLive", enter the address under "Use AmphionLive on your own machine", click "Connect", then allow the microphone.
- **Later**: extension settings → "Advanced" → "Your own AmphionLive (optional)" → "Your own model service"; when done, click "Save advanced settings". Clear the field to go back to the hosted service.

With an address entered, conversations always connect straight to your model service. If the address does not start with `ws://` or `wss://`, the welcome page says so right away.

## 4. Check that it works

Open any page, click the avatar in the bottom-right corner and say "Hello, tell me about yourself":

- AmphionLive's status changes to "Listening": it has reached the model service;
- your words appear as text in the side panel: `--user-asr` is working;
- then AmphionLive's answer appears and plays.

| What you see | Cause and fix |
| --- | --- |
| It never connects and says the service is unavailable | The address or port is wrong, or the SSH tunnel dropped. On this computer, check the port with `nc -z 127.0.0.1 8765` |
| It answers, but your words do not appear in the side panel; saying "confirm" does nothing | The model service was started without `--user-asr`: add it and restart |
| It says the service is busy | The model service is taking as many calls as it can: wait for another call to end, or start another service |

## Getting things done, and work on the computer

The model takes a single small step by itself: reading the page, filling in one or two fields, clicking a button, scrolling. Tasks of several steps and work on the computer (files, commands, apps) are delegated to DSH, which has to be installed on this computer: see [the open desktop voice assistant](DESKTOP-ASSISTANT.md) and "Quick start" in the README. Without DSH, AmphionLive says which step it cannot do.

## Where your data goes

With AmphionLive on your own machine, your voice and words go only to your model service, never through the AmphionLive hosted service; whether calls are recorded, and for how long, is up to your model service. The full account: [PRIVACY.md](PRIVACY.md).

## Developers: testing without a GPU

`node scripts/e2e-model-direct.mjs` stands AmphionLive's mock service in for the model and checks the extension's direct connection (usage at the top of the script).

## How we verified it

On 2026-12-10, with version 0.1.4 of the extension (headless Chrome, a fake microphone playing synthesized speech), connected over an SSH tunnel to an AmphionLive model service started with `--user-asr`: entered the address on the welcome page, connected, allowed the microphone, then started a conversation. The model service recognized the spoken Chinese request "Hello, please introduce yourself in one sentence" and answered.
