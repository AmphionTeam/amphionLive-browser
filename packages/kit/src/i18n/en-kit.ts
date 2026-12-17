/** English for kit (see ../i18n.ts): the Chinese as written in the code, and its English. */
export const EN_KIT: Record<string, string> = {
  '待机': 'Standby',
  // The open edition's distribution values (distribution.open.ts), filled into sentences as they are (i18n.ts).
  '在 DSH 会话里执行 /browser-link pair，把配对码填到设置里（用 pnpm install-local 装的不用配对）': 'Run /browser-link pair in a DSH session and enter the pairing code in Settings (not needed if installed with pnpm install-local)',
  // avatar/avatars.ts: the avatars offered, and the status pill for each phase
  'AmphionLive': 'AmphionLive',
  '安菲翁的小伙伴，头顶的小竖琴会随你的声音亮起': "Amphion's little companion; the small lyre on its head lights up with your voice",
  '夜空 AmphionLive': 'AmphionLive at night',
  'AmphionLive 的深蓝配色，适合深色网页': 'AmphionLive in deep blue, for dark pages',
  '方方': 'Fangfang',
  '屏幕脸小机器人，表情写在屏幕上': 'A little robot whose face is a screen',
  '鲸鱼娘': 'Whale girl',
  '女仆鲸鱼娘；右键可以让她睡觉、吃饭、钓鱼': 'The whale maid; right-click to have her sleep, eat or fish',
  '悬浮球': 'Floating ball',
  '更小、更安静的圆形按钮': 'A smaller, quieter round button',
  '正在连接': 'Connecting',
  '正在听': 'Listening',
  '正在想': 'Thinking',
  '正在办': 'Working',
  '正在说': 'Speaking',
  '等你确认': 'Confirm?',
  '出错了': 'Error',

  // avatar/pack.ts: why an avatar file cannot be used
  '文件太大，最多 3 MB': 'File too large (3 MB at most)',
  '不是有效的 JSON 文件': 'Not a valid JSON file',
  '文件内容应该是一个对象': 'The file should contain an object',
  'schema 必须是 "{schema}"': 'schema must be "{schema}"',
  'id 用小写字母、数字和连字符，2 到 40 位': 'id: lowercase letters, digits and hyphens, 2 to 40 characters',
  'name 必填，最多 20 字': 'name is required, 20 characters at most',
  '{key} 最多 80 字': '{key}: 80 characters at most',
  'size 在 40 到 160 之间': 'size must be between 40 and 160',
  '状态 {phase} 的图片要用 base64 的 png、jpeg、webp、gif 或 svg': 'The picture for state {phase} must be a base64 png, jpeg, webp, gif or svg',
  'states.off 必填': 'states.off is required',
  'actions 是数组': 'actions must be an array',
  '每个动作要有 name、image 和 afterSeconds（至少 5 秒）': 'Each action needs name, image and afterSeconds (at least 5 seconds)',

  // avatar/whale.ts: what she can be asked to do
  '睡觉': 'Sleep',
  '吃饭': 'Eat',
  '钓鱼': 'Fish',
  '伸懒腰': 'Stretch',
  '打招呼': 'Wave',

  // avatar/widget.ts: status bar, menu, captions, confirmation card
  '{idle} 秒没有新进展，可以在 {app} 里看看': 'No progress for {idle}s; take a look in {app}',
  '{idle} 秒没动静，看看电脑上有没有要你点的弹窗': 'Nothing for {idle}s; check your computer for a dialog waiting for a click',
  '{idle} 秒没有新进展': 'No progress for {idle}s',
  '{seconds} 秒': '{seconds}s',
  '停止': 'Stop',
  '结束对话': 'End conversation',
  '打开侧边栏': 'Open side panel',
  '在本站隐藏': 'Hide on this site',
  '隐藏宠物（所有网站）': 'Hide pet (all sites)',
  '设置': 'Settings',
  'AmphionLive：待机中，点击唤醒': 'AmphionLive: standby, click to wake',
  'AmphionLive：{phase}，点击结束对话': 'AmphionLive: {phase}, click to end the conversation',
  'AmphionLive：点击开始对话': 'AmphionLive: click to start a conversation',
  '已静音': 'Muted',
  '正在听你说': 'Hearing you',
  '你 · 正在说': 'You · speaking',
  '你说': 'You said',
  '也可以直接说「{approve}」或「{deny}」': 'Or say "{approve}" or "{deny}"',
  '{words} · {seconds} 秒后自动取消': '{words} · cancels in {seconds}s',

  // page/executor.ts: confirmations and the highlight on the element
  '要提交「{form}」吗？': 'Submit "{form}"?',
  '要点击「{name}」吗？': 'Click "{name}"?',
  '这一步可能提交、付款、发送或删除内容，完成后可能无法撤回。': 'This may submit, pay, send or delete something, and may not be undone.',
  '将点击：「{name}」 · {site}': 'Will click: "{name}" · {site}',
  '将点击：「{name}」': 'Will click: "{name}"',
  '确认发送': 'Send',
  '不发送': "Don't send",
  '确认提交': 'Confirm',
  '确认': 'Confirm',
  '不提交': "Don't submit",
  '不要': 'Cancel',
  '要打开 {host} 吗？': 'Open {host}?',
  '这会离开当前网站。': 'This leaves the current site.',
  '将跳转到：{url}': 'Will go to: {url}',
  '打开': 'Open',
  '正在点击': 'Clicking',
  '正在填写': 'Filling in',

  // presets.ts: the conversation plans and why they cannot start
  'AmphionLive 的{login}过期了，点我重新登录': '{login} for AmphionLive has expired. Click me to sign in again',
  '连接码无效，请向管理员要新的': 'The connection code is not valid; ask your administrator for a new one',
  '三段式对话': 'Staged conversation',
  '全双工对话': 'Full duplex conversation',
  '先登录 AmphionLive 账号，或在设置里填 4Hz API Key、自建模型服务地址，才能对话':
    'Sign in to an AmphionLive account, or enter a 4Hz API Key or your own model service address in Settings, to start talking',
  '先在设置里填自建模型服务地址，或粘贴连接链接，才能对话':
    'Enter your own model service address in Settings, or paste a connection link, to start talking',
  '登录 AmphionLive 账号，或在设置里填 4Hz API Key、自建模型服务地址，就是全双工；现在用三段式':
    'Sign in to an AmphionLive account, or enter a 4Hz API Key or your own model service address in Settings, for full duplex; staged for now',
  '用{login}后就是全双工，现在用三段式': 'Use {login} for full duplex; staged for now',
  '在设置里填好自建模型服务地址，或用带全双工的连接链接，就是全双工；现在用三段式':
    'Enter your own model service address in Settings, or use a connection link with full duplex, for full duplex; staged for now',
  '安菲翁语音': 'Amphion voice',
  '本机助手': 'Assistant on this computer',
  '{slot}方式在这个版本里不可用': '{slot}: this option is not available in this version',
  '{slot}还需要填写：{fields}': '{slot} still needs: {fields}',
  '、': ', ',
  '实时语音要同时用于识别、理解和播报': 'Realtime voice has to be used for recognition, understanding and speech together',
  '「全部交给执行端」需要选择一个执行端': '"Hand everything to the executor" needs an executor chosen',
  '执行方式在这个版本里不可用': 'This executor is not available in this version',
  '识别': 'Recognition',
  '理解': 'Understanding',
  '播报': 'Speech',
  '执行': 'Execution',

  // distribution.open.ts values (data there; shown through t() where they are used)
  '账号登录': 'Account sign-in',
  // dshAdd is not here: a Chinese literal naming DSH fails tests/wording.test.ts outside distribution files.
  '运行 pnpm install-local': 'run pnpm install-local',

  // impl/asr-fourhz
  '四赫兹 API Key 无效或已过期': 'The 4Hz API Key is invalid or has expired',
  '四赫兹账户余额不足': 'The 4Hz account balance is too low',
  '四赫兹语音识别连不上，正在重试': 'Cannot reach 4Hz speech recognition; retrying',
  '四赫兹实时识别': '4Hz realtime recognition',
  '四赫兹（4Hz）云端实时语音转文字，中文识别准确，支持热词。': '4Hz cloud realtime speech to text: accurate for Chinese, with key terms.',
  '你的声音会实时发送到四赫兹（{host}）识别；本站服务器只负责签发一次性凭证。':
    'Your voice is sent live to 4Hz ({host}) for recognition; this site\'s server only issues one-time credentials.',
  '你的声音会实时发送到四赫兹（{host}）识别，按音频时长计费。API Key 只保存在这台电脑的浏览器里。':
    'Your voice is sent live to 4Hz ({host}) for recognition, billed by audio length. The API Key stays in this browser on this computer.',
  '在四赫兹开发者控制台创建': 'Create one in the 4Hz developer console',
  '主要语言': 'Main language',
  'zh 或 en；留空自动识别': 'zh or en; empty: detected automatically',
  '热词': 'Key terms',
  '逗号分隔，最多 100 个': 'Comma separated, 100 at most',
  '四赫兹识别还需要填写 API Key': '4Hz recognition still needs an API Key',

  // impl/asr-webspeech
  '麦克风没有授权': 'Microphone access was not allowed',
  '没有找到可用的麦克风': 'No microphone found',
  '这个环境不能使用麦克风': 'The microphone cannot be used here',
  '麦克风暂时不可用': 'The microphone is not available right now',
  '语音识别服务连不上': 'Cannot reach the speech recognition service',
  '浏览器不支持这个识别语言': 'The browser does not support this recognition language',
  '语音识别暂时不可用': 'Speech recognition is unavailable for now',
  '浏览器语音识别': 'Browser speech recognition',
  '使用浏览器自带的识别能力，不需要配置。': "Uses the browser's own speech recognition; nothing to set up.",
  'Chrome 会把你的声音发送到浏览器厂商的识别服务处理，不是只在本机。':
    "Chrome sends your voice to the browser maker's recognition service; it is not processed only on this computer.",
  '识别语言': 'Recognition language',
  '这个浏览器不支持语音识别': 'This browser does not support speech recognition',

  // impl/speak-amphion
  '语音合成失败（HTTP {status}）': 'Speech synthesis failed (HTTP {status})',
  '语音合成中断：{detail}': 'Speech synthesis stopped: {detail}',
  '未知错误': 'unknown error',
  '语音合成服务连不上': 'Cannot reach the speech synthesis service',
  '安菲翁语音合成': 'Amphion speech synthesis',
  '安菲翁自研 TTS（Emilia2），自然女声，边合成边播放。': "Amphion's own TTS (Emilia2): a natural female voice, played while it is made.",
  '要朗读的文字会发送到安菲翁语音合成服务（{host}）生成声音；当前是测试环境，不需要账号。':
    'Text to be read aloud is sent to the Amphion speech synthesis service ({host}); this is a test environment and needs no account.',
  '音色': 'Voice',
  '内置音色 ID，留空用默认的自然女声': 'A built-in voice ID; empty: the default natural female voice',
  '语言': 'Language',
  'Chinese、English 或 Auto': 'Chinese, English or Auto',
  '服务地址': 'Service address',

  // impl/speak-captions
  '只显示字幕': 'Captions only',
  '不出声，回答只以字幕显示。': 'No sound; replies are shown as captions only.',
  '不使用任何语音服务。': 'No voice service is used.',

  // impl/speak-system
  '这个浏览器不支持语音朗读': 'This browser does not support speech',
  '系统朗读': 'System voice',
  '使用浏览器和操作系统自带的语音朗读。': "Reads aloud with the browser's and operating system's own voices.",
  '优先使用本机安装的语音，文字不出本机；本机没有对应语言的语音时，会用浏览器的在线语音。':
    "Uses voices installed on this computer first, so the text stays here; without one for the language, the browser's online voice is used.",
  '朗读语言': 'Speech language',
  '语速': 'Rate',
  '0.5 到 2': '0.5 to 2',

  // impl/understand-openai
  '对话模型没有返回内容': 'The chat model returned nothing',
  '对话模型连不上，检查接口地址和网络': 'Cannot reach the chat model; check the API address and the network',
  '对话模型拒绝了密钥，检查设置里的密钥': 'The chat model refused the key; check the key in Settings',
  '对话模型返回错误（{status}）': 'The chat model returned an error ({status})',
  '所填的接口地址': 'the API address entered',
  '对话模型（OpenAI 兼容接口）': 'Chat model (OpenAI-compatible API)',
  '能直接回答的问题由对话模型回答，需要操作网页的交给执行端。':
    'The chat model answers what it can; anything that needs the page is handed to the executor.',
  '你的话（文字）和当前网页的标题、地址会发送到 {host}；密钥保存在本浏览器。':
    "What you say (as text) and the current page's title and address are sent to {host}; the key stays in this browser.",
  '接口地址': 'API address',
  '模型': 'Model',
  '密钥': 'Key',
  '补充说明': 'Extra instructions',
  '例如：你是某某官网的导览助手': "e.g. You are the guide on Example Inc.'s website",
  '加在系统提示后面': 'Added after the system prompt',
  '对话模型还没配置完整': 'The chat model is not fully set up yet',

  // impl/understand-passthrough
  '全部交给执行端': 'Hand everything to the executor',
  '每句话都交给执行端处理，闲聊也由它回答。': 'Every sentence goes to the executor, small talk included.',
  '你说的每句话（文字）都交给所选的执行端；响应会比单独的对话模型慢一些。':
    'Everything you say (as text) goes to the chosen executor; replies are a bit slower than with a separate chat model.',
  '先在设置里填自建模型服务地址，才能对话': 'Enter your own model service address in Settings to start talking',
  '先试用或登录 AmphionLive 账号，或在设置里填自建模型服务地址，才能对话': 'Start the trial or sign in to an AmphionLive account, or enter your own model service address in Settings, to start talking',
};
