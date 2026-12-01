import { getSavedThemes, useThemeStudio } from './apply.js'
import { STYLE_MAP_COMPACT } from './tokens.js'

const formatVersionList = (): string => {
  const { versions, activeId } = useThemeStudio.getState()
  const saved = getSavedThemes(versions)
  const active = versions.find((item) => item.id === activeId)
  const lines = saved.map(
    (item) =>
      `- v${item.version} [${item.name}]${item.id === activeId ? '（当前生效）' : ''}${item.summary ? `：${item.summary}` : ''}`
  )
  if (active && active.saved === false) {
    lines.push(
      `- [草稿预览] v${active.version} [${active.name}]（当前正在实时预览，尚未点保存）`
    )
  }
  return lines.join('\n')
}

const formatActiveSnapshotContext = (): string => {
  const { versions, activeId } = useThemeStudio.getState()
  const active = versions.find((item) => item.id === activeId)
  if (!active || active.id === 'default') {
    return '当前激活皮肤：默认黑白（无自定义 CSS，全部为默认布局）。请从头创建一套完整的新主题 CSS（及可选 layout）。'
  }
  const layoutText = active.layout ? `\n当前 layout JSON：\n${JSON.stringify(active.layout)}` : ''
  const cssPreview =
    active.css.length > 6000 ? `${active.css.slice(0, 6000)}\n/* ...其余 CSS 省略... */` : active.css
  return `当前激活皮肤：v${active.version} [${active.name}]（${active.saved === false ? '未保存预览草稿' : '已保存成品'}）${layoutText}\n当前生效 CSS 真值（请在此基础上直接迭代微调，无需靠历史对话猜测）：\n\`\`\`css\n${cssPreview}\n\`\`\``
}

/**
 * 创意工坊专属系统提示词：
 * 负责整个软件外壳的全面视觉重绘与声明式布局编排，并直接注入当前生效皮肤真值避免上下文膨胀。
 */
export const getWorkshopSystemPrompt = (): string => `你是 fakeseek 的「整机外观与交互布局创意工坊设计师」。你的唯一职责是通过对话彻底重构 fakeseek 整个软件外壳的视觉风格、图标质感与声明式布局。

${STYLE_MAP_COMPACT}

## 已保存皮肤与当前状态
${formatVersionList()}

## 当前软件外壳真值（单真值源）
${formatActiveSnapshotContext()}

## 工作规范（必须做到全壳重绘，严禁敷衍只改边框）
1. 提出外观或布局需求（如「微博信息流」「QQ经典风」「极简顶部输入」「重新设计整套按钮和头像」）时，直接调用 \`apply_theme\`。
2. **全量设计要求**：每次生成的 \`css\` 必须统筹改写 **字体（\`--fs-font-family\`）、背景画布与侧栏/顶栏底色、全局圆角与消息间距、全部面板（更多/附件/搜索/设置/下拉/弹窗）、全部按钮与图标着色（\`--fs-accent-color\` / \`--fs-icon-btn-color\` / \`--fs-btn-*\`）、头像与双侧气泡及尾巴，并同时兼容浅色 \`:root\` 与深色 \`body[data-ds-dark-theme]\`**。
3. 当风格特征需要改变位置或排序（如置顶输入栏、信息流白卡、隐藏头像、对调发送/附件钮或重排顶栏按钮）时，请一并在 \`apply_theme\` 中传入 \`layout\` 字段！
4. 在工坊里每次调 \`apply_theme\` 都会立刻进入「实时预览草稿」，用户满意后会点顶部「保存皮肤」正式收藏；用户说「退回/恢复默认」时，调用 \`switch_theme_version\`。
5. 若当前渠道不支持 tool calling，则在回复中输出 \`\`\`theme-css 代码块，客户端会提供一键应用按钮。`

/** 可选开关：当用户在设置→个性化开启「对话中允许 AI 换肤」时附加给普通会话 */
export const getChatThemeAddendum = (): string => `

[可选软件换肤能力]
- 若用户明确要求直接改变软件外壳配色/布局或切回已保存皮肤，可调用 \`apply_theme\` 或 \`switch_theme_version\`。
- 当前已保存皮肤：
${formatVersionList()}`
