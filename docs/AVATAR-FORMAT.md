# AmphionLive avatar format `xiaoan-avatar/1`

[中文](AVATAR-FORMAT.zh-CN.md)

Built in: AmphionLive, AmphionLive at night, Fangfang (the robot) and the floating button. The default avatar is the whale maid: her pictures are not in this repository but come from the AmphionLive hosted service (fetched once when the extension is installed); when they cannot be fetched, or only your own model service is used, the built-in AmphionLive is shown. An avatar of your own is a `.json` file, added under Avatar in Settings and kept only on this computer.

```bash
node scripts/make-avatar.mjs <picture folder> [output.json]
```

Name the pictures in the folder after the states (png, jpeg, webp, gif, svg): `off` (required), `starting`, `listening`, `standby`, `thinking`, `working`, `speaking`, `confirm`, `error`. A missing state uses the closest picture. Idle actions are named `name@seconds`, for example `yawn@30.gif` or `sleep@60.gif`: played after that many seconds with nobody talking, and back as soon as something happens. `avatar.json` may set `id`, `name`, `author`, `license` and `size` (40–160).

Limits: 3 MB, at most 5 avatars. Pictures are shown with `<img>`: scripts in an svg do not run and nothing is fetched from the network. With "reduce motion" set in the system, idle actions are not played.

**Copyright**: use original pictures or pictures you are licensed to use. Do not use other people's characters, such as fan art of the DeepSeek whale girl found online: the code's license covers the code, not characters.
