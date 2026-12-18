# Where data goes, and logs

[中文](PRIVACY.zh-CN.md)

AmphionLive Browser itself collects no data and connects to no developer's server: no analytics, no automatic updates, no telemetry. Where your voice, your words and the page content go depends entirely on the mode you choose and the service you connect. Each mode is described below.

## On this computer

| What | Where | How long | When it leaves this computer |
| --- | --- | --- | --- |
| Settings, the address of your own model service, sign-in credentials | This Chrome's extension storage | Until you change them or remove the extension | Never. Sign-in credentials go only to the AmphionLive hosted service |
| Diagnostic log (what was said, shown and went wrong in the last few conversations) | Same | About 1500 lines at most; new lines push out old ones | Only when you click Settings → Advanced → "Copy diagnostics", which copies it to the clipboard. Keys, tokens and links carrying keys are removed before copying |
| Avatar packs | Same | Until you delete them | Never |
| Site permissions | Same | Until you change them | Never |
| Desktop pet | Only on this computer, talking to the extension over a local connection | — | Never |

The DSH plugin listens on 127.0.0.1 only; the extension pairs with it the first time it connects (or is trusted in advance by `pnpm install-local`).

## Page content

On a new install, conversations started from the browser extension may act on ordinary websites by default. You can turn off the current site from the toolbar, or switch off "Allow all sites" in Settings → Advanced. When the voice model or DSH calls a page tool, the extension reads the tab linked to the conversation and returns the result to the caller. Page and mail content is treated only as data. Password and bank card fields are never filled in.

## Voice and text in each mode

| Mode | Your voice | Your words (text) and page content | AmphionLive's answers |
| --- | --- | --- | --- |
| Full duplex, AmphionLive hosted service (trial or account) | Sent **continuously** while the conversation is open (silence while muted), to live.amphiondev.com | A single simple step is done by the extension on this page; tasks of several steps go to the DSH on the hosted service (page tools only), which is sent page content as needed | Generated and spoken by the hosted service |
| Full duplex, AmphionLive on your own machine | Same, but sent by the extension straight to your own model service, never through the hosted service | A single simple step is done by the extension on this page; tasks of several steps need DSH on this computer | Generated and spoken by your model service |
| Either, with DSH on this computer doing the work | As in the matching row above | Tasks of several steps go to DSH on this computer, which sends them to the model it is configured with | As in the matching row above |

The extension talks only through AmphionLive: it uses no browser speech recognition, system text-to-speech or other recognition or synthesis service.

## What each service keeps

- **DSH on this computer**: keeps sessions according to its own settings.
- **AmphionLive hosted service**: calls are recorded; what it remembers and the call history are kept per account (the trial without sign-up is a separate account too). How long they are kept and how to delete them is set by the hosted service.
- **AmphionLive on your own machine**: by default every call (microphone audio, the model's speech, events, frame-by-frame records) is kept in the server's `--record-dir` for troubleshooting; set it empty to keep nothing. How long is up to you.

## Tests

The repository's end-to-end tests run in a separate Chrome profile with Chrome's fake microphone (`--use-fake-device-for-media-stream`; tests that speak add `--use-file-for-fake-audio-capture` with a recorded clip), so they never record the room and never connect to the DSH you are using. Tests that need keys read them only from files and never print them.
