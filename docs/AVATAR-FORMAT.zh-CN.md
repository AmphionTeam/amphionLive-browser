# AmphionLive 形象格式 `xiaoan-avatar/1`

[English](AVATAR-FORMAT.md)

内置：AmphionLive、夜空 AmphionLive、方方、悬浮球。默认形象是鲸鱼娘：她的图片不在本仓库里，由 AmphionLive 托管服务提供（装好插件时取一次）；取不到或只用自己部署的模型服务时，显示内置的 AmphionLive。自己的形象是一个 `.json` 文件，在设置的「形象」里添加，只存本机。

```bash
node scripts/make-avatar.mjs <图片文件夹> [输出.json]
```

文件夹里放以状态命名的图片（png、jpeg、webp、gif、svg）：`off`（必需）、`starting`、`listening`、`standby`、`thinking`、`working`、`speaking`、`confirm`、`error`。没有的状态用相近的图。闲置动作写成 `名称@秒数`，例如 `yawn@30.gif`、`sleep@60.gif`：没人说话这么多秒后播放，一有动静就回来。`avatar.json` 可写 `id`、`name`、`author`、`license`、`size`（40–160）。

限制：3 MB，最多 5 个。图片用 `<img>` 显示，svg 里的脚本不会执行，也不会联网取图。系统设了「减少动态效果」时不播闲置动作。

**版权**：用原创或有授权的图片。不要用别人的角色，例如网上的 DeepSeek 鲸鱼娘同人图，代码的许可证只管代码，管不到角色。
