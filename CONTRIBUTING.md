# Contributing

[中文](CONTRIBUTING.zh-CN.md)

Questions and improvements are welcome.

- **Reporting a problem**: say what you did, what you saw and what you expected. You can attach Settings → Advanced → "Copy diagnostics" (it holds the text of the last few conversations and the site addresses, no keys; read it yourself before sending).
- **Proposing a change**: open an issue first to say what you want to change; for a large change, agree on the direction first. Before submitting, `pnpm check` (type check, tests, build) must pass, and new behaviour comes with tests (`tests/`).
- **Interface text**: it is read by everyday users. Say what happened and what to do next; no implementation details or error codes.
- **Protocols**: `packages/protocol` and `packages/device` are used by others to connect, so changes must stay backward compatible: new fields are optional and old ones are not removed.
- **Avatars and pictures**: only original pictures or pictures with a clear license, with the author and license stated as `docs/AVATAR-FORMAT.md` describes.

Contributions are released under the [Apache License 2.0](LICENSE).
