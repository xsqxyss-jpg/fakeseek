import { THEME_LAYOUT_GUIDE } from './layout.js'

/**
 * fakeseek 双轨自定义架构 —— 外壳轨语义契约（固定区域锚点 + CSS 变量 + 布局插槽 + 禁区规则）。
 * 所有组件均通过 data-fs-area 暴露不随 rspack CSS Modules 哈希变化而失效的稳定选择器。
 */

export const FS_AREAS = [
  { area: 'app-frame', desc: '整机根容器（仅可改背景/字体，严禁改 position/inset/padding-bottom）' },
  { area: 'sider', desc: '左侧会话列表抽屉/边栏' },
  { area: 'sider-search-row', desc: '侧栏顶部搜索行容器' },
  { area: 'sider-search-box', desc: '侧栏搜索输入胶囊' },
  { area: 'sider-list', desc: '侧栏会话滚动区' },
  { area: 'sider-section-header', desc: '侧栏分组标题（今天/7天内/月份）' },
  { area: 'sider-item', desc: '侧栏单条会话项' },
  { area: 'sider-bottom', desc: '侧栏底部操作区' },
  { area: 'sider-account', desc: '侧栏底部账号按钮' },
  { area: 'sider-workshop-btn', desc: '侧栏创意工坊入口按钮' },
  { area: 'collapsed-sider', desc: '桌面端折叠侧栏浮动按钮组' },
  { area: 'mobile-header', desc: '移动端顶部导航栏' },
  { area: 'desktop-header', desc: '桌面端顶部标题栏' },
  { area: 'workshop-header', desc: '创意工坊专属工作室顶栏' },
  { area: 'header-title', desc: '顶部会话标题文字' },
  { area: 'chat-viewport', desc: '中间聊天区主画布（含背景色/渐变）' },
  { area: 'message-list', desc: '消息列容器' },
  { area: 'welcome', desc: '新对话欢迎页整页容器' },
  { area: 'welcome-hero', desc: '欢迎页问候与图标区（含 GreetingMark 图形）' },
  { area: 'welcome-hint', desc: '欢迎页未配 Key 引导卡' },
  { area: 'avatar-user', desc: '用户头像圆片（支持改圆角、底色、边框与阴影）' },
  { area: 'avatar-assistant', desc: 'AI 助手头像圆片（支持改圆角、底色、边框与阴影）' },
  { area: 'msg-user', desc: '用户消息外层行' },
  { area: 'msg-user-bubble', desc: '用户消息气泡（支持圆角、底色、字色及 ::after 尾巴）' },
  { area: 'msg-user-actions', desc: '用户消息下方操作按钮栏' },
  { area: 'msg-assistant', desc: 'AI 助手消息外层容器' },
  { area: 'msg-assistant-content', desc: 'AI 助手气泡/正文容器（可加底色、圆角、内边距及 ::after 尾巴）' },
  { area: 'msg-assistant-actions', desc: 'AI 消息下方操作栏（复制/朗读/重生成/续写）' },
  { area: 'msg-thinking', desc: 'AI 深度思考折叠区' },
  { area: 'msg-search-summary', desc: '消息底部搜索来源胶囊按钮' },
  { area: 'branch-switcher', desc: '消息多版本切换器' },
  { area: 'code-block', desc: 'Markdown 代码块卡片容器' },
  { area: 'sandbox-frame', desc: 'HTML/UI/SVG 隔离沙盒渲染卡片' },
  { area: 'input-container', desc: '输入区外容器' },
  { area: 'input-box', desc: '输入卡片主体' },
  { area: 'input-textarea', desc: '输入框文本域' },
  { area: 'input-toolbar', desc: '输入卡片底部工具行' },
  { area: 'input-toggle-think', desc: '「深度思考」开关按钮' },
  { area: 'input-toggle-search', desc: '「联网搜索」开关按钮' },
  { area: 'input-attach-btn', desc: '输入卡右侧「+」附件按钮' },
  { area: 'input-voice', desc: '输入卡右侧语音按钮' },
  { area: 'input-send', desc: '输入卡右侧发送/停止按钮' },
  { area: 'attach-panel', desc: '展开的附件选择面板（拍照/相册/文件）' },
  { area: 'attach-card', desc: '附件面板内的单张动作卡片' },
  { area: 'more-panel', desc: '展开的「更多」面板（模型下拉 + 缓存命中率）' },
  { area: 'search-panel', desc: '右侧/全屏搜索结果面板' },
  { area: 'theme-studio-bar', desc: '工坊工作台或设置里的皮肤控制区' },
  { area: 'modal-overlay', desc: '全屏弹窗遮罩层' },
  { area: 'modal-dialog', desc: '通用弹窗卡片容器' },
  { area: 'modal-header', desc: '弹窗标题栏' },
  { area: 'settings-dialog', desc: '设置弹窗主体' },
  { area: 'settings-card', desc: '设置页分组圆角卡片' },
  { area: 'settings-nav-row', desc: '设置首页导航行按钮' },
  { area: 'settings-cell', desc: '设置子页配置行' },
  { area: 'select-trigger', desc: '所有胶囊下拉选择器触发按钮' },
  { area: 'select-dropdown', desc: '所有下拉菜单浮层' },
  { area: 'menu-popup', desc: '右键/三点弹出菜单浮层' },
  { area: 'toast', desc: '顶部浮动 Toast 提示条' },
  { area: 'btn-primary', desc: '全局主按钮（Primary）' },
  { area: 'btn-outlined', desc: '全局描边按钮（Outlined）' },
  { area: 'btn-danger', desc: '全局危险按钮（Danger）' },
  { area: 'icon-btn', desc: '全局圆形图标按钮' },
] as const

export const FS_THEME_VARIABLES = [
  ['--fs-font-family', '全局正文字体栈（可改衬线/等宽/手写/系统圆体等）'],
  ['--fs-font-size-base', '全局正文字号（如 15px / 16px）'],
  ['--fs-msg-gap', '每条消息之间的垂直间距（如 12px / 20px）'],
  ['--fs-panel-radius', '所有弹出面板/设置卡片/弹窗的圆角（如 12px / 24px）'],
  ['--fs-card-radius', '代码块/引导卡/下拉浮层/Toast 的圆角'],
  ['--fs-btn-radius', '所有按钮/下拉触发器/切换胶囊/搜索框的圆角（0=直角，999px=胶囊）'],
  ['--fs-card-padding', '设置卡片内边距'],
  ['--fs-app-bg', '整机根背景'],
  ['--fs-chat-bg', '聊天区画布背景（支持纯色或 linear-gradient）'],
  ['--fs-sider-bg', '侧边栏背景'],
  ['--fs-header-bg', '顶部栏背景'],
  ['--fs-panel-bg', '更多面板、附件面板、搜索结果面板等浮层背景'],
  ['--fs-card-bg', '设置卡片、欢迎页引导卡、工坊按钮等卡片背景'],
  ['--fs-modal-bg', '弹窗背景'],
  ['--fs-menu-bg', '下拉框与弹出菜单背景'],
  ['--fs-toast-bg / --fs-toast-color', 'Toast 提示条背景与文字色'],
  ['--fs-code-bg / --fs-code-banner-bg', '代码块背景与顶部语言条背景'],
  ['--fs-btn-primary-bg / --fs-btn-primary-color', '主按钮底色与字色'],
  ['--fs-btn-outlined-bg / --fs-btn-outlined-color / --fs-btn-outlined-border', '描边按钮底色/字色/边框'],
  ['--fs-icon-btn-color / --fs-icon-btn-hover-bg / --fs-icon-btn-radius', '图标按钮颜色、悬浮底色与圆角'],
  ['--fs-toggle-bg / --fs-toggle-color / --fs-toggle-border', '思考/搜索开关默认态样式'],
  ['--fs-toggle-active-bg / --fs-toggle-active-color / --fs-toggle-active-border', '思考/搜索开关选中态样式'],
  ['--fs-select-bg / --fs-select-color', '下拉选择器底色与字色'],
  ['--fs-user-bubble-bg / --fs-user-bubble-color / --fs-user-bubble-radius', '用户气泡底色、字色、圆角'],
  ['--fs-user-tail-display / --fs-user-tail-color', '用户气泡尾巴开关（none|block）与颜色'],
  ['--fs-assistant-bubble-bg / --fs-assistant-bubble-color / --fs-assistant-bubble-radius / --fs-assistant-bubble-padding', 'AI 气泡底色、字色、圆角、内边距'],
  ['--fs-assistant-tail-display / --fs-assistant-tail-color', 'AI 气泡尾巴开关（none|block）与颜色'],
  ['--fs-input-bg / --fs-input-border / --fs-input-radius / --fs-input-color', '输入卡背景/边框/圆角/字色'],
  ['--fs-send-bg / --fs-send-color', '发送按钮背景与图标色'],
  ['--fs-text-primary / --fs-text-secondary / --fs-text-tertiary', '三级文字颜色'],
  ['--fs-border-color / --fs-accent-color / --fs-shadow-panel', '全局边框色、强调色与面板阴影'],
] as const

export const STYLE_MAP_COMPACT = `## fakeseek 全壳语义样式地图（所有区域、面板、按钮、字体、间距全量支持自定义）

### 1. 稳定区域选择器（不带构建哈希，全部可用 [data-fs-area="..."] 精准改写）
${FS_AREAS.map((item) => `- [data-fs-area="${item.area}"]：${item.desc}`).join('\n')}

### 2. 全量语义变量（推荐在 :root 与 body[data-ds-dark-theme] 中统一重定义）
${FS_THEME_VARIABLES.map(([k, v]) => `- ${k}：${v}`).join('\n')}

### 3. 全壳重绘与深浅色规范（必须同时覆盖全部图标、面板、排版）
- **严禁只换一个强调色或边框**：每次生成主题请一次性完整重定义：
  1) 背景层级（\`--fs-app-bg\` / \`--fs-chat-bg\` / \`--fs-sider-bg\` / \`--fs-header-bg\` / \`--fs-panel-bg\` / \`--fs-card-bg\` / \`--fs-modal-bg\` / \`--fs-menu-bg\`）
  2) 排版与圆角（\`--fs-font-family\` / \`--fs-font-size-base\` / \`--fs-msg-gap\` / \`--fs-panel-radius\` / \`--fs-card-radius\` / \`--fs-btn-radius\`）
  3) 全套按钮与图标（\`--fs-accent-color\` / \`--fs-icon-btn-color\` / \`--fs-btn-primary-*\` / \`--fs-btn-outlined-*\` / \`--fs-toggle-*\` / \`--fs-select-*\` —— 全部图标、语音/附件钮、头像、欢迎图形已统一继承这些变量）
  4) 头像与双侧气泡（\`[data-fs-area="avatar-user|avatar-assistant|msg-user-bubble|msg-assistant-content"]\` 与尾巴开关 \`--fs-*-tail-display\`）
- 浅色写在 \`:root { ... }\`，深色写在 \`body[data-ds-dark-theme] { ... }\`，各区域精细微调直接写 \`[data-fs-area="..."] { ... }\`。
- 气泡尾巴：设 \`--fs-user-tail-display: block\` / \`--fs-assistant-tail-display: block\` 即可激活，并可用 \`[data-fs-area="msg-user-bubble"]::after\` 精调形状。

### 4. 硬性禁区（严禁覆写，否则手机端键盘与刘海屏会错位）
- 禁止修改 \`--safe-top\`、\`--safe-bottom\`、\`--ime-height\`、\`--ime-comp\`、\`--app-viewport-top\`、\`--app-viewport-height\`。
- 禁止对 \`[data-fs-area="app-frame"]\` 设置 \`position\`、\`inset\`、\`height\`、\`padding-bottom\`。
- 禁止使用 \`@import\`、\`expression()\`、\`javascript:\`、\`<\`、\`>\`。

${THEME_LAYOUT_GUIDE}`

/** 挂载在所有普通会话里的聊天面板全量内容渲染指南（与创意工坊外壳换肤彻底解耦） */
export const CHAT_CONTENT_RENDER_GUIDE = `

[聊天面板内容渲染能力（所有会话通用，按用户需求自主判断选用）]
你输出的消息正文支持完整的混合渲染引擎，请根据回复场景自主选择最合适的呈现方式：
1. **Markdown**：标题、列表、表格、引用、行内代码与代码块。
2. **LaTeX 公式**：行内 \`$...$\` 与块级 \`$$...$$\`（由 KaTeX 实时渲染）。
3. **混排 HTML + 作用域 \`<style>\`**：当需要更精致的排版、彩色徽章、多列状态卡、折叠详情（\`<details>\`）或剧场分栏时，可直接输出安全 HTML 标签并附带 \`<style>\`（客户端会自动做安全净化与作用域隔离，不会污染外部软件界面）。
4. **图表围栏**：使用 \`\`\`mermaid 绘制流程图、时序图、类图等。
5. **隔离沙盒交互围栏（HTML/UI/SVG）**：当需要把大块内容或整个回答区域用前端代码重绘、或需要可点击交互组件（面板、仪表盘、模拟界面、小工具）时，使用 \`\`\`html、\`\`\`ui 或 \`\`\`svg 代码围栏输出完整代码，客户端会在隔离沙盒中自动渲染并自适应高度与主题色。`
