# 开源桌面语音助手：AmphionLive + AmphionLive Browser

对着电脑说一句话，让它办电脑上的事，也能操作你面前的网页。三样东西装在一起：

- **DSH 桌面版**（DeepSeek Harness）：真正干活的智能体
- **[AmphionLive](https://github.com/AmphionTeam/AmphionLive) 的 DSH 插件**：语音、桌面宠物
- **AmphionLive Browser**（本仓库）：让 DSH 能读、能操作 Chrome 里的网页

[English](DESKTOP-ASSISTANT.en.md)

## 需要什么

- macOS（Apple 芯片）。AmphionLive 也支持 Windows 和 Linux，但下面的组合只在 macOS 上试过
- Chrome 120 及以上
- Node.js 22.19 及以上、pnpm 9 及以上、Rust（AmphionLive 从源码构建音频引擎要用）
- DSH 桌面版，打开过一次，并在「设置 → 模型」里配好一个模型（语音交办的任务由它执行，用量算在它上面）
- 一个语音服务：AmphionLive 托管服务的个人密钥（在 live.amphiondev.com「设置 → 账号 → API / SK」创建），或自己部署的 AmphionLive-1.0 模型服务

## 装

**1. AmphionLive 的 DSH 插件**

```bash
git clone https://github.com/AmphionTeam/AmphionLive.git && cd AmphionLive
./scripts/install.sh --host dsh        # 加 --dry-run 可以先看会做什么
```

**2. 选语音服务**

默认用 ChatGPT 语音登录。要用 AmphionLive，按它的[文档](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/hosts/web.md#use-a-hosted-front-end-from-your-own-computer)在本机配置页（运行 `amphionlive`）里填服务地址和密钥。等价的两个文件是：

```jsonc
// ~/.config/livecode/config.json
{"frontend": {"provider": "amphionlive-1", "websocketUrl": "wss://live.amphiondev.com/v1/realtime"}}
```

```bash
# ~/.config/livecode/.env（只放你自己能读的地方）
LIVECODE_REALTIME_API_KEY=<你的密钥>
```

自建模型服务把地址换成 `ws://…:8765`，不用密钥。

**3. AmphionLive Browser**

```bash
git clone https://github.com/amphionspace/amphionLive-browser.git && cd amphionLive-browser
pnpm install && pnpm build:all
```

在 `chrome://extensions` 打开「开发者模式」，「加载已解压的扩展程序」选 `packages/extension/dist`。然后：

```bash
pnpm install-local       # 把浏览器插件装进 DSH，并让 DSH 信任这个扩展
```

**4. 完全退出 DSH，再打开。**

## 用

1. 在 Chrome 里打开要操作的网页。
2. 在 DSH 里打开任意一个会话，点桌面宠物、输入框旁的麦克风，或执行 `/live`。
3. 说，比如：「把当前网页上的金额填成三百二」。
4. 第一次用某个网站、以及提交、付款、发送、删除之前，DSH 会弹出审批，你点了才做。

不用执行任何 `/browser-link` 命令：没在网页里和扩展对话时，你在哪个会话里交办，那个会话就能操作面前的网页。某个网站允许过一次后，DSH 的其他会话（包括定时任务）读它、填它不再询问；提交类操作仍然每次问。

## 两个一起用要注意

- **只开一只宠物。** 用 AmphionLive 的；本扩展的桌面宠物默认关闭，保持关闭。
- **同一时间只和一边说话。** DSH 里开着语音时，不要再在网页里和扩展对话，两边会互相收音。网页里开着对话时，DSH 的会话也用不了页面工具。

## 常见问题

| 现象 | 处理 |
| --- | --- |
| DSH 说没有网页工具 | 确认扩展版本和本仓库一致（0.1.3 及以上）、已执行 `pnpm install-local` 并重启过 DSH；扩展设置里「允许 DSH 使用这台电脑的浏览器」是开着的；Chrome 开着 |
| 扩展连不上 DSH | 端口 47613 被另一个带浏览器插件的 DSH 占着时，只保留一个 |
| 说话没反应 | 见 AmphionLive 的[故障排查](https://github.com/AmphionTeam/AmphionLive/blob/main/docs/get-started/troubleshooting.md) |

## 试过什么、没试过什么

- 试过：网页版 DSH（命令行 0.2.2-rc.5）里同时装两个插件；合成语音经 AmphionLive 托管服务识别后交给 DSH，网页被填好（0.1.1，当时要先执行 `/browser-link on`）；打字交办时不执行命令就能操作网页（0.1.3）。办事模型用的是测试脚本。
- 没试过：DSH 桌面版、真人麦克风、桌面宠物、用真实模型完成多步任务、本页的安装步骤在一台全新电脑上走一遍。
