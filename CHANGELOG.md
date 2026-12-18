# 更新记录 / Changelog

格式参照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。扩展的版本号见 `packages/extension/static/manifest.json`。

## 0.1.18

- 语音对话的网页提示词和页面工具恢复为 0.1.15 的版本：模型自己读页面、点击页面上的链接和按钮，不再自行打开网址。发送邮件的确认卡恢复为提交确认。
  Voice conversations use the 0.1.15 page notes and tools again: the model reads the page and clicks its links and buttons, and no longer opens URLs on its own. Sending mail is confirmed as a submit again.
- 用英文说的任务，后台助手全程用英文回复。
  Tasks spoken in English get progress and results in English from the background agent.
- 等待确认时说了新的要求（例如再加一句话），会先按新要求修改，再重新请求确认，不会把旧内容发出去。
  New words while a confirmation waits are applied first, then the confirmation is asked again; the old version is never sent.

## 0.1.17

- 修复本机未安装或未启动 DSH 时，Chrome 扩展程序页反复显示 WebSocket 连接错误的问题。切换标签页时沿用已有的重试间隔。
  Fixed repeated WebSocket errors on Chrome’s Extensions page when local DSH is missing or offline. Switching tabs now respects the reconnect delay.

## 0.1.16

- 新安装时，浏览器对话默认可直接操作普通网页。可以在工具栏禁用单个网站，或在高级设置中恢复逐站询问。升级沿用已有设置。
  New installations allow page actions across sites during browser conversations. Block individual sites from the toolbar or enable per-site prompts in Advanced settings. Upgrades keep your preferences.
- 浏览器对话可直接打开网址，检索时优先使用指定网站。自部署时，即使本机 DSH 未连接，也可以使用页面工具。
  Open URLs directly and search the requested site. Self-hosted conversations can use page tools with local DSH offline.
- 写邮件和发送分开处理。发送前可说「确认发送」或「先别发」，也可以修改草稿。
  Draft and send are separate steps. At the send prompt, say “Send” or “Don’t send”, or change the draft.

## 0.1.15

- 默认用英文：插件和安装页一开始都是英文，在页头点「中文」切换，选择会记住。
  English by default: the extension and the install page start in English; pick 「中文」 in the header to switch, and the choice is kept.
- 试用想加时长：可以发邮件到 dev-team@anfeiweng.com（设置里点这个邮箱地址，会打开一封写好账号编号的邮件），也可以发到 Amphion 的 Discord 社区。
  More trial time: write to dev-team@anfeiweng.com (clicking the address in Settings opens a mail with your account number already in it), or post on the Amphion Discord community.
- 「准备好了」页说明形象只出现在普通网页上（新标签页、Chrome 自己的页面里没有），按钮直接打开一个网页试一试。
  The "Ready" page says the avatar appears on ordinary web pages only (not on a new tab or Chrome's own pages), and its button opens a web page to try it on.
- 网页进入浏览器的往返缓存时，扩展程序页不再出现「Unchecked runtime.lastError」报错。
  No more "Unchecked runtime.lastError" on the extensions page when a page goes into the back/forward cache.

## 0.1.14

- 统一叫 AmphionLive：界面、提示、文档都改了，助手自我介绍也是 AmphionLive；内置的仓鼠形象改叫 AmphionLive / 夜空 AmphionLive。
  One name, AmphionLive: in the interface, prompts and docs, and the assistant introduces itself as AmphionLive; the built-in hamster avatars are now AmphionLive / AmphionLive at night.
- 默认形象是鲸鱼娘：装好插件时就从 AmphionLive 托管服务取（图片仍不在本仓库里）；取不到或只用自己部署的模型服务时，显示内置的 AmphionLive。已经选过形象的不变。
  The default avatar is the whale maid, fetched from the AmphionLive hosted service when the extension is installed (her pictures are still not in this repository); without it, or with only a model service of your own, the built-in AmphionLive is shown. An avatar you picked stays.
- 说「退下」后结束对话，点一下形象再开始（去掉了语音唤醒，待机时不再占用时长）。
  Saying 「退下」 ends the conversation; click the avatar to start again (no more voice wake-up, so standby no longer uses up your minutes).

## 0.1.13

- 修复 0.1.12 点一下形象连不上、不能对话的问题（语言切换的改动让后台对话页启动失败）。
  Fixes 0.1.12, where clicking AmphionLive did not connect and you could not talk (the language switch stopped the background conversation page from starting).

## 0.1.12

- 插件页面（欢迎页、设置）页头加了「中文 / English」切换，选好后所有插件页面和网页上的提示都跟着换；没选时仍跟随浏览器语言。
  The extension's pages (welcome, settings) have a 中文 / English switch in the header; the choice applies to every extension page and to the prompts on web pages. Until one is chosen, the browser's language is used.
- 补齐英文：麦克风报错、宠物隐藏提示、头像名称、快捷键说明。
  Added the missing English: microphone errors, the pet-hidden notice, avatar names and the shortcut description.

## 0.1.11

- 在同一个网站里跳转，或打开搜索引擎（Google、必应、百度、搜狗、360 搜索、DuckDuckGo 等）和维基百科时不再弹确认；打开其他网站仍会先问。
  Opening a page on the same site, a search engine (Google, Bing, Baidu, Sogou, 360 Search, DuckDuckGo…) or Wikipedia no longer asks first; other sites still do.
- 卸载命令只在插件仍在浏览器里时，才提示去扩展程序页点「移除」。
  The uninstall command only says to click "Remove" on the extensions page when the extension is still in a browser.

## 0.1.10

- 安装改为下载一个安装包、拖到 Chrome 扩展程序页，Windows、macOS、Linux 都能用，不用找文件夹；有新版本时，设置页和工具栏弹窗会提示，并说明怎么更新。
  Installing is now: download one package and drop it on Chrome's extensions page, on Windows, macOS or Linux, with no folder to find. When there is a newer version, the settings page and toolbar popup say so and how to update.
- 确认卡、状态提示和高亮换成 AmphionLive 的蓝色，与 AmphionLive 其他界面一致。
  The confirmation card, status and highlight now use AmphionLive's blue, as AmphionLive's other screens do.
- 不用全双工时，确认提示刚念完马上说「不提交」也能听到（以前会被当成 AmphionLive 自己的回声）。
  Without full duplex, "don't submit" said right after the confirmation is read out is now heard (it was taken for the assistant's own echo).

## 0.1.9

- 说「好了，停一下」「先别填了」「算了吧」等都能停掉正在执行的任务（以前只认「停」「取消」几个词）。
  "OK, stop for a moment", "don't fill it in yet" and the like now stop a running task (only a few exact words did before).
- 填表更快：交办的任务一次可填多个字段（`browser_fill` 的 `ref_b/text_b … ref_d/text_d`），整张报销单到确认由约 25 秒降到约 13 秒。
  Faster forms: a delegated task fills several fields in one call (`ref_b/text_b … ref_d/text_d` on `browser_fill`); the expense form now reaches its confirmation in about 13 s instead of 25 s.
- 说了「不提交」后，同一个提交不会马上再问一次；任务结束时，它留下的确认卡一起关掉。
  After "don't submit", the same submit is not asked again right away; a task's open confirmation closes when the task ends.
- 「出差城市」这类说法也能对上「出差地点」栏目（只在唯一匹配时）。
  A field named differently ("travel city" for "destination") is found when only one field fits.

## 0.1.8

- 插件图标换成 AmphionLive 图标（工具栏、扩展管理页）。
  The extension icon is now the AmphionLive icon (toolbar, extensions page).

## 0.1.7

- 开始试用时已经开着的网页，不用刷新也会换成鲸鱼娘（之前这些页面仍是原来的形象）。
  Pages already open when the trial starts switch to the whale maid without a refresh (they used to keep the previous avatar).
- 设置里加时长的说明更直白。
  Plainer wording in Settings about getting more trial time.

## 0.1.6

- 用 AmphionLive 托管服务时，默认形象是鲸鱼娘（形象由托管服务提供，不在本仓库里）；自己部署的 AmphionLive 仍是内置形象。设置里随时可换。
  With the AmphionLive hosted service the default avatar is the whale maid (provided by the hosted service, not in this repository); with AmphionLive on your own machine it stays AmphionLive. Change it in Settings any time.
- 设置页更简洁：「账号」一栏只有账号；这台电脑的 DSH 移到「高级」；添加自己的形象收进折叠项；没装桌面宠物时不再显示它的开关（弹窗里也一样）。
  A simpler Settings page: "Account" has only the account; DSH on this computer moved to "Advanced"; adding your own avatar is folded away; the desktop-pet switch shows only once it is installed (in the popup too).
- 试用后重开欢迎页，不再出现「连接链接」输入框。
  Reopening the first page after the trial no longer shows a connection-link box.

## 0.1.5

- 欢迎页只有「开始试用」和「其他方式：自己部署的 AmphionLive」；不再出现用不上的「账号登录」和「放到桌面上」（桌面宠物仍可从源码安装）。
  The first page offers only "Start the trial" and "Other ways: your own AmphionLive"; the account sign-in and "Put on the desktop", which a new user could not use, are gone (the desktop pet still installs from the source).
- 试用时长不够：设置里点链接到 Amphion Discord，把账号编号发过去。
  More time for the trial: from Settings, follow the link to the Amphion Discord and post your account number.
- 安装命令最后一步的提示改为「开始试用」。
  The installer's last step now says "Start the trial".

## 0.1.4

- 两种用法：AmphionLive 托管服务（欢迎页点「开始试用」，不用注册），或自己部署的 AmphionLive（欢迎页「其他方式」里填 `ws://…` 地址，扩展直接连它）。连接链接和 4Hz API Key 不再出现在扩展和文档里。
  Two ways to use it: the AmphionLive hosted service (press "Start the trial" on the first page, no sign-up), or AmphionLive on your own machine (enter its `ws://…` address under "Other ways"; the extension talks to it directly). Connection links and 4Hz API keys are gone from the extension and the docs.
- 设置 →「账号与连接」显示试用账号的「账号编号」，可以复制。想用得更久，把它发给 AmphionLive 团队；开通后不用做任何操作。
  Settings → Account shows the trial account's number, with a copy button. For more time, send it to the AmphionLive team; once granted there is nothing for you to do.
- 账号登录只在托管服务提供时出现。
  The account sign-in shows only where the hosted service offers it.
- 界面换成 AmphionLive 的样式：顶部品牌栏、蓝色主色；欢迎页左边介绍、右边选择用法。
  The pages take AmphionLive's look: its header and blue; the first page has the introduction on one side and the ways in on the other.
- 新的接入说明：[接入自己部署的 AmphionLive](docs/SELF-HOSTING.zh-CN.md)。
  New guide: [Using AmphionLive on your own machine](docs/SELF-HOSTING.md).

## 0.1.3

扩展功能与 0.1.2 相同，改的是浏览器的 DSH 插件（从源码安装后重新运行 `pnpm install-local`）。
No change in the extension; the browser's DSH plugin changed (run `pnpm install-local` again).

- 没在网页里对话时，每个开始一轮任务的 DSH 会话都能操作面前的网页，不用再执行 `/browser-link on`。提交类操作仍先经 DSH 审批。
  While nobody is talking to it on the page, every DSH session that starts a turn can operate the page in front; `/browser-link on` is no longer needed. Submitting is still asked through DSH's approval.
- 新增[开源桌面语音助手安装指南](docs/DESKTOP-ASSISTANT.zh-CN.md)（与 AmphionLive 一起用）。
  New [guide to the open desktop voice assistant](docs/DESKTOP-ASSISTANT.md), used together with AmphionLive.

## 0.1.2

- 欢迎页更短：先免费试用（不用注册，点一下就能说话；托管服务给每个试用账号每天的时长），或者账号登录；连接链接、自建模型服务、这台电脑的 DSH 收在「其他方式」里。登录或开始试用后直接进入麦克风授权。
  A shorter first page: try it free (no sign-up, one click and you talk; the hosted service gives each trial account some minutes a day), or sign in; a connection link, your own model service and DSH on this computer are under "Other ways". After signing in or starting the trial it goes straight on to the microphone.
- 企业登录在 Chrome 自己的登录窗口里完成，托管服务开通后不再经过设备授权页。
  The company sign-in happens in Chrome's own sign-in window; once the hosted service turns it on, there is no device approval page.
- 服务端（`packages/server`）：`XIAOAN_TRIAL_INVITE` 开启免注册试用（每次一个独立账号，时长与并发由邀请在 AmphionLive 网关上限定）。
  Server (`packages/server`): `XIAOAN_TRIAL_INVITE` turns on a trial without signing up (an account of its own each time; its minutes and calls are limited by the invite at the AmphionLive gateway).

## 0.1.1

扩展功能与 0.1.0 相同。No change in what the extension does.

- 从源码安装（`pnpm install-local`）：桌面宠物按扩展实际的固定 ID 授权。
  Installing from a checkout: the desktop pet is allowed for the extension's actual fixed id.
- 服务端镜像的示例名改为 `amphionlive-browser-server`。
  The server image in the examples is named `amphionlive-browser-server`.

## 0.1.0（首个开源版本 / first open-source release）

AmphionLive Browser 第一次以 Apache-2.0 开源，是 [AmphionLive](https://github.com/AmphionTeam/AmphionLive) 的浏览器应用：全双工语音 + 看懂网页 + 操作网页 + 用户确认。
First open-source release under Apache-2.0, as AmphionLive's browser application: full-duplex voice, reading and operating the page in front, and asking before anything that cannot be undone.

### 有什么 / What is in it

- Chrome 扩展（MV3）：网页上的 AmphionLive、工具栏弹窗、侧边栏、设置、欢迎页。对话只用 AmphionLive 全双工，没有三段式，也不用浏览器自带识别或系统朗读。
- 中英文界面：跟随浏览器语言（网页语言偏好的第一项）；确认、拒绝、待命也能说英文。
  Chinese and English interface, following the browser's language; confirming, declining and standby work in English too.
- 6 个页面工具：看清单、读内容、点击、填写、打开网址、滚动。网页上的文字只作为数据交给模型。
- 确认卡：提交、付款、发送、删除前先在页面上高亮按钮并问你，可以点也可以说「确认」「不提交」；120 秒没回答就取消。等确认时说了别的要求，这次不执行，新的要求照常处理。
- 逐站授权：每个网站第一次用时先问；在网页上点一下形象开始对话就是允许了这个网页。
- 执行端：这台电脑的 DSH（`littlea-dsh` 插件），或自己部署的服务端 DSH（只有页面工具）加代理，用户只要一行连接链接。
- 全双工：AmphionLive 托管服务（扩展里用 AmphionLive 账号登录，企业登录或邀请码注册；或用 4Hz 账号的 API Key 限时体验；也可以把 SK 放在自己的服务端转发），或自建的 AmphionLive-1.0 模型服务（扩展直接连 `ws://`/`wss://`，或服务端 `AMPHIONLIVE_MODEL_URL`）。
- 模型自己判断：直接回答、用扩展的页面工具做简单的一步（读页面、填一两个字段、点按钮、滚动），或把多步的事委派给 DSH。
- 固定扩展 ID `ebbeahiaogfijhgjkehgabildkpieoac`（`manifest.json` 的 `key`）：托管服务只认这个 ID。
- 桌面宠物（macOS）、自定义形象包、设备协议 `xiaoan-device/1`。
- 示例：虚构的差旅报销单 `examples/expense`（`node scripts/serve-examples.mjs`）。
- 文档：中英文 README、[自己部署](docs/SELF-HOSTING.zh-CN.md)、[数据去向与日志](docs/PRIVACY.md)、[形象格式](docs/AVATAR-FORMAT.md)、[设备协议](docs/DEVICE-PROTOCOL.md)。

### 验收 / Acceptance

报销单场景 12 项全部通过（全双工、服务端 DSH、真实语音）；AmphionLive 托管服务下首次回应 1.2–2.2 秒、打断后 1.5–2.6 秒停止播放（多次运行，随托管服务负载变化）。条件和方法见 README「现状」。
The expense-form scenario passes all 12 checks (full duplex, the server's DSH, real voice); with AmphionLive's hosted service the first answer comes in 1.2–2.2 s and playback stops 1.5–2.6 s after (several runs; it varies with the hosted service’s load) being interrupted. Conditions in the README's Status.

### 已知限制 / Known limits

- 只在 macOS 的 Chrome 上测试过；桌面宠物只有 macOS 版；还没上架 Chrome 应用商店。
- 全流程是在 AmphionLive 托管服务（真实模型）上验证的。自己部署的 AmphionLive-1.0 模型服务（前面没有网关）只用 AmphionLive 的模拟服务验证了连接（`scripts/e2e-model-direct.mjs`）：消息格式、委派和打断与托管服务相同，没有单独在真实的自建模型服务上跑过。启动时要加 `--user-asr`。
  The whole flow is checked on AmphionLive's hosted service (the real model). A model service of your own, with no gateway in front, is checked for connecting only, against AmphionLive's mock; start it with `--user-asr`.
- 用账号登录时是在 AmphionLive 的网页上登录再回到扩展，没有一键登录。
- 4Hz 账号的限时体验即将开放，以 4Hz 的公告为准；开放后单次和每天的时长、同时通话数以服务端设置为准。
