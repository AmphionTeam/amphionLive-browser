# AmphionLive device protocol `xiaoan-device/1`

[中文](DEVICE-PROTOCOL.zh-CN.md)

Desktop robots, desktop pets and devices with a screen connect to AmphionLive by one set of rules. The reference implementation is `packages/device`.
Status: the reference implementation and its tests are done, and a simulated robot has run against the real voice model; the desktop pet (`packages/pet`, 0.6.0) is the first real device using it. No real hardware has been connected yet, and it is not open to outside devices.

The approach: a self-describing manifest, one-time pairing, tools graded by risk, and a device counts as connected only after the automatic checks pass. Messages are JSON-RPC 2.0; tools are written as in MCP.

## 1. Quickest start

```bash
cd packages/device
node bin/serve.mjs                                              # local device service, prints a pairing code
node bin/simulator.mjs http://127.0.0.1:8795 --code XXXX-XXXX-XXXX   # simulated robot
node bin/conformance.mjs                                        # checks which level your device reaches
```

The smallest device is about 25 lines: `examples/minimal-device.mjs`. With real voice: `XIAOAN_SERVICE_LINK=… node bin/serve.mjs --brain livecode`.

## 2. Four replaceable parts

| Part | How to replace it | Available |
| --- | --- | --- |
| Capability modules | `host.use({id, offer, attach})`; custom ones are named `x-vendor.name` | audio, state, express, sensors, tools, confirm |
| Transport | `{send, sendBinary?, close}` | WebSocket, pipe (Chrome native messaging format), in-process |
| Brain | Extend `Brain` | Scripted (offline tests), AmphionLive realtime voice |
| Adapter | Translates an existing protocol into the client above | None yet; write one as needed |

The device and the service use only the modules both have; unknown modules, notifications, states and fields are ignored, and unknown requests get `-32601`. Only an incompatible change moves to `xiaoan-device/2`.

## 3. Manifest

```json
{
  "schema": "xiaoan-device/1",
  "id": "desk-robot-01", "name": "Desk robot", "description": "…", "owner": "…",
  "modules": {
    "audio": {"up": {"codecs": ["pcm16"]}, "down": {"codecs": ["pcm16"], "rate": 16000}, "aec": false, "wake": "device"},
    "state": {"captions": true},
    "express": {"faces": ["happy"], "gestures": ["nod"]},
    "sensors": {"events": ["tap"]},
    "confirm": {},
    "tools": {"items": [{"name": "lamp_set", "description": "Turn the desk lamp on or off", "risk": "write",
      "inputSchema": {"type": "object", "properties": {"on": {"type": "boolean"}}, "required": ["on"]}}]}
  }
}
```

`risk`: `read` only reads, `write` changes something, `external` has an effect outside. The last two must be confirmed by the user on the device before they run. Do not rename a tool once it is in use.

## 4. Pairing and connecting

1. `GET /.well-known/xiaoan-device.json`: the service says what it supports.
2. An administrator creates a 12-character pairing code (valid 10 minutes, single use); the device exchanges it for its own token with `POST /pair {code, manifest}`. The service stores only a hash (0600), and each token can be revoked on its own.
3. `WS /device` with `Authorization: Bearer <token>` and subprotocol `xiaoan-device.v1`. Web pages (anything with an Origin) are always refused.
4. The first message is `initialize {manifest}`; in the reply, `modules` lists the agreed capabilities and `ignored` lists what was left out and why.

## 5. Messages

| Direction | Method | Notes |
| --- | --- | --- |
| Device → service, request | `initialize`, `ping` | |
| Device → service, request | `session/wake`, `session/sleep`, `session/text` | A voice seat is taken only after waking |
| Device → service, request | `session/stop` | Works at any time: stop playing, stop, cancel |
| Device → service, notification | `sensors/event {name, value}` | Only declared events; `tap` toggles waking |
| Service → device, notification | `state/changed`, `state/caption` | Same states as the extension |
| Service → device, notification | `express/play {kind, name, intensity}` | Says only what is meant; the device decides how to move |
| Service → device, notification | `audio/clear` | Interrupted: stop playing at once |
| Service → device, request | `tools/call`, `confirm/ask {id, title, detail}` | No answer within two minutes counts as declined |
| Service → device, notification | `confirm/cancel {id}` | Answered elsewhere, or timed out: put the question away |
| Both | Binary frames | PCM16: 16 kHz up, 16/24/48 kHz down. Transports without binary frames use `audio/chunk` |

## 6. What the service checks for the device

- It does not listen until woken. Devices without echo cancellation (`aec: false`) are automatically half duplex.
- Tool arguments are converted to the declared types and checked: the model writes `false` as the text `"false"`, which would otherwise turn the lamp the wrong way (seen in testing). Invalid calls are not sent, and undeclared arguments are dropped.
- On a device without the `confirm` module, write actions never run.

## 7. What the device must do itself

- Rate limits, travel limits and stall protection live in the firmware; on disconnect and on `session/stop` it stops at once.
- It stops playing within 200 ms of `audio/clear`, and shows a visible sign while listening.
- `confirm/ask` is really answered by a person.

## 8. Levels

| Level | Modules | Example |
| --- | --- | --- |
| L0 | audio | Speaker |
| L1 | plus state, express | Device with a screen |
| L2 | plus confirm | Desktop robot |
| L3 | plus tools, sensors | One that controls lamps or a robot arm |

`bin/conformance.mjs` checks automatically and lists what cannot be seen over the wire for a person to check. The desktop pet has no audio module, so it is checked by module, not by level.

## 9. Example: the desktop pet

Device side `packages/pet/src/pet.ts`, connecting side `packages/extension/src/pet.ts`, over Chrome native messaging (a pipe). There is no pairing: Chrome lets only the extension with the fixed ID start it.

- It uses `state`, `sensors` (`tap`), `confirm` and its own `x-xiaoan.pet` (avatar `look`, `status`, menu `action`).
- Connecting it added three things to the protocol: `confirm/ask` carries an `id` and can be withdrawn with `confirm/cancel` (the question may be answered on the web page first); a conversation can start elsewhere (the brain sends `awake`); in standby `tap` wakes instead of ending (when the brain has `resume`). All are additions; older devices are not affected.
- The brain's `end` can carry a `state`, so the device can show "error" rather than just "ended".

## 10. Not there yet

- Opus: supported by the gateway; the reference implementation does only PCM16.
- Robots handing off work on web pages or the computer: `AmphionLiveBrain` has an `executor` hook that is not connected.
- Devices signing in with an account: today they use a pairing code, and calls use the service's connection-code account rather than the user's own. **This must change before several people use it**, or what it remembers gets mixed up.
- Real hardware; ESP32 / ROS 2 / MQTT adapters.
- There are 6 voice seats in all, shared with other work; quotas must be set before launch.
