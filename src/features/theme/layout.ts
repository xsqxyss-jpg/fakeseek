export const HEADER_SLOT_KEYS = ['menu', 'more', 'title', 'mute', 'newChat'] as const
export type HeaderSlotKey = (typeof HEADER_SLOT_KEYS)[number]

export const INPUT_TOOL_KEYS = ['think', 'search'] as const
export type InputToolKey = (typeof INPUT_TOOL_KEYS)[number]

export const INPUT_RIGHT_KEYS = ['attach', 'primary'] as const
export type InputRightKey = (typeof INPUT_RIGHT_KEYS)[number]

export type AvatarPlacement = 'default' | 'hidden' | 'aside'
export type BubbleVariant = 'default' | 'feed-card' | 'compact'
export type InputDockMode = 'bottom' | 'top'

/**
 * 声明式外壳布局配置（与 ThemeSnapshot.css 并列生效）：
 * 让创意工坊既能改颜色/圆角/字体，也能重排顶栏与输入栏按钮顺序、气泡排版、头像布局及输入区停靠方向。
 */
export type ThemeLayout = {
  headerOrder?: HeaderSlotKey[]
  inputToolsOrder?: InputToolKey[]
  inputRightOrder?: InputRightKey[]
  inputDock?: InputDockMode
  avatarPlacement?: AvatarPlacement
  bubbleVariant?: BubbleVariant
}

export const DEFAULT_THEME_LAYOUT: Required<ThemeLayout> = {
  headerOrder: ['menu', 'more', 'title', 'mute', 'newChat'],
  inputToolsOrder: ['think', 'search'],
  inputRightOrder: ['attach', 'primary'],
  inputDock: 'bottom',
  avatarPlacement: 'default',
  bubbleVariant: 'default',
}

const dedupeValid = <T extends string>(input: unknown, allowed: readonly T[]): T[] | undefined => {
  if (!Array.isArray(input)) {
    return undefined
  }
  const set = new Set<T>()
  for (const item of input) {
    if (typeof item === 'string' && (allowed as readonly string[]).includes(item)) {
      set.add(item as T)
    }
  }
  return set.size > 0 ? Array.from(set) : undefined
}

/** 校验并归一化模型返回的 layout JSON，保证核心入口不丢失、枚举不越界 */
export const sanitizeThemeLayout = (raw: unknown): ThemeLayout | undefined => {
  if (!raw || typeof raw !== 'object') {
    return undefined
  }
  const obj = raw as Record<string, unknown>
  const out: ThemeLayout = {}

  const headerOrder = dedupeValid(obj.headerOrder, HEADER_SLOT_KEYS)
  if (headerOrder) {
    // 保证打开侧栏的菜单钮与标题始终可达
    if (!headerOrder.includes('menu')) {
      headerOrder.unshift('menu')
    }
    if (!headerOrder.includes('title')) {
      headerOrder.splice(Math.min(2, headerOrder.length), 0, 'title')
    }
    out.headerOrder = headerOrder
  }

  const inputToolsOrder = dedupeValid(obj.inputToolsOrder, INPUT_TOOL_KEYS)
  if (inputToolsOrder) {
    out.inputToolsOrder = inputToolsOrder
  }

  const inputRightOrder = dedupeValid(obj.inputRightOrder, INPUT_RIGHT_KEYS)
  if (inputRightOrder) {
    if (!inputRightOrder.includes('primary')) {
      inputRightOrder.push('primary')
    }
    out.inputRightOrder = inputRightOrder
  }

  if (obj.inputDock === 'top' || obj.inputDock === 'bottom') {
    out.inputDock = obj.inputDock
  }
  if (obj.avatarPlacement === 'default' || obj.avatarPlacement === 'hidden' || obj.avatarPlacement === 'aside') {
    out.avatarPlacement = obj.avatarPlacement
  }
  if (obj.bubbleVariant === 'default' || obj.bubbleVariant === 'feed-card' || obj.bubbleVariant === 'compact') {
    out.bubbleVariant = obj.bubbleVariant
  }

  return Object.keys(out).length > 0 ? out : undefined
}

export const resolveThemeLayout = (layout?: ThemeLayout): Required<ThemeLayout> => ({
  headerOrder: layout?.headerOrder?.length ? layout.headerOrder : DEFAULT_THEME_LAYOUT.headerOrder,
  inputToolsOrder: layout?.inputToolsOrder?.length
    ? layout.inputToolsOrder
    : DEFAULT_THEME_LAYOUT.inputToolsOrder,
  inputRightOrder: layout?.inputRightOrder?.length
    ? layout.inputRightOrder
    : DEFAULT_THEME_LAYOUT.inputRightOrder,
  inputDock: layout?.inputDock ?? DEFAULT_THEME_LAYOUT.inputDock,
  avatarPlacement: layout?.avatarPlacement ?? DEFAULT_THEME_LAYOUT.avatarPlacement,
  bubbleVariant: layout?.bubbleVariant ?? DEFAULT_THEME_LAYOUT.bubbleVariant,
})

/** 把声明式布局状态同步到 body data 属性，便于 CSS 配合 JSX 插槽协同重排 */
export const applyLayoutAttributes = (layout?: ThemeLayout) => {
  if (typeof document === 'undefined') {
    return
  }
  const resolved = resolveThemeLayout(layout)
  const { dataset } = document.body
  if (resolved.bubbleVariant === 'default') {
    delete dataset.fsBubble
  } else {
    dataset.fsBubble = resolved.bubbleVariant
  }
  if (resolved.avatarPlacement === 'default') {
    delete dataset.fsAvatar
  } else {
    dataset.fsAvatar = resolved.avatarPlacement
  }
  if (resolved.inputDock === 'bottom') {
    delete dataset.fsInputDock
  } else {
    dataset.fsInputDock = resolved.inputDock
  }
}

export const THEME_LAYOUT_GUIDE = `### 5. 声明式布局 Config（\`apply_theme.layout\` 可选参数，实现真正排版与入口顺序重排）
当用户要求类似微博信息流、极简顶部输入、隐藏头像、把工具按钮换位时，请在 \`apply_theme\` 中同时传入 \`layout\` 对象：
- \`headerOrder\`：移动端顶栏插槽顺序数组，可选值 \`["menu", "more", "title", "mute", "newChat"]\`（可重排或省略次要按钮 \`mute\`）
- \`inputToolsOrder\`：输入栏左侧功能胶囊顺序，可选值 \`["think", "search"]\`
- \`inputRightOrder\`：输入栏右侧动作顺序，可选值 \`["attach", "primary"]\`（例如交换发送与附件钮）
- \`inputDock\`：\`"bottom"\`（默认吸底） | \`"top"\`（置顶输入栏，适合微博/发帖流式风格）
- \`avatarPlacement\`：\`"default"\` | \`"aside"\`（助手头像与气泡左并排卡片式） | \`"hidden"\`（隐藏头像极简风）
- \`bubbleVariant\`：\`"default"\` | \`"feed-card"\`（信息流白卡分块风格） | \`"compact"\`（紧凑对话流）`
