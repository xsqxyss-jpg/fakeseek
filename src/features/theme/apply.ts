import { create } from 'zustand'
import { setThemePreference, type ThemePreference } from '../../services/settings.js'
import type { OpenAIToolDefinition } from '../../services/api/types.js'
import { applyLayoutAttributes, sanitizeThemeLayout, type ThemeLayout } from './layout.js'

export type ThemeSnapshot = {
  id: string
  version: number
  name: string
  summary?: string
  css: string
  layout?: ThemeLayout
  darkMode?: ThemePreference | 'auto'
  /** true/缺省 = 已保存成品皮肤（设置页展示）；false = 工坊试改草稿预览 */
  saved?: boolean
  /** 1:1 绑定当初创建/最近编辑该皮肤的创意工坊会话 ID */
  workshopSessionId?: string
  createdAt: number
}

const VERSIONS_KEY = 'chat-demo:theme-versions'
const ACTIVE_KEY = 'chat-demo:theme-active-id'
const STYLE_ELEMENT_ID = 'fakeseek-user-theme'
const MAX_CSS_LENGTH = 131072
const MAX_SNAPSHOTS = 30

export const DEFAULT_THEME_SNAPSHOT: ThemeSnapshot = {
  id: 'default',
  version: 1,
  name: '默认黑白',
  summary: '原始默认样式',
  css: '',
  layout: undefined,
  darkMode: 'auto',
  saved: true,
  createdAt: 0,
}

/**
 * 净化用户/模型生成的主题 CSS：
 * 1. 移除 @import、expression()、javascript:/vbscript:、HTML 标签等高危片段；
 * 2. 屏蔽会破坏安卓刘海屏与软键盘避让的系统变量及 app-frame 定位覆写。
 */
export const sanitizeThemeCss = (raw: string): string => {
  if (!raw || typeof raw !== 'string') {
    return ''
  }
  let css = raw.slice(0, MAX_CSS_LENGTH)
  css = css.replace(/@import\b[^;]*;?/gi, '')
  css = css.replace(/@charset\b[^;]*;?/gi, '')
  css = css.replace(/expression\s*\([^)]*\)/gi, '')
  css = css.replace(/-moz-binding\s*:[^;]*(;|$)/gi, '')
  css = css.replace(/behavior\s*:[^;]*(;|$)/gi, '')
  css = css.replace(/url\s*\(\s*['"]?\s*(?:javascript|vbscript|data:text\/html)[^)]*\)/gi, 'none')
  css = css.replace(/[<>]/g, '')
  css = css.replace(
    /--(?:safe-top|safe-bottom|nav-bottom|ime-height|ime-comp|app-viewport-top|app-viewport-height)\s*:[^;]*(;|$)/gi,
    ''
  )
  return css.trim()
}

const readSnapshots = (): ThemeSnapshot[] => {
  try {
    const raw = localStorage.getItem(VERSIONS_KEY)
    if (!raw) {
      return [DEFAULT_THEME_SNAPSHOT]
    }
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) {
      return [DEFAULT_THEME_SNAPSHOT]
    }
    const valid = parsed
      .filter(
        (item): item is ThemeSnapshot =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as ThemeSnapshot).id === 'string' &&
          typeof (item as ThemeSnapshot).version === 'number' &&
          typeof (item as ThemeSnapshot).name === 'string' &&
          typeof (item as ThemeSnapshot).css === 'string' &&
          (item as ThemeSnapshot).id !== 'default'
      )
      .map((item) => ({
        ...item,
        saved: item.saved !== false,
        layout: sanitizeThemeLayout(item.layout),
      }))
    return [DEFAULT_THEME_SNAPSHOT, ...valid]
  } catch {
    return [DEFAULT_THEME_SNAPSHOT]
  }
}

const readActiveId = (versions: ThemeSnapshot[]): string => {
  try {
    const saved = localStorage.getItem(ACTIVE_KEY)
    if (saved && versions.some((item) => item.id === saved)) {
      return saved
    }
  } catch {
    // 存储不可用时回落默认主题
  }
  return 'default'
}

const persistStudio = (versions: ThemeSnapshot[], activeId: string) => {
  try {
    const customOnly = versions.filter((item) => item.id !== 'default')
    localStorage.setItem(VERSIONS_KEY, JSON.stringify(customOnly))
    localStorage.setItem(ACTIVE_KEY, activeId)
  } catch {
    // 忽略配额错误
  }
}

const injectThemeElement = (css: string, layout?: ThemeLayout) => {
  if (typeof document === 'undefined') {
    return
  }
  const existing = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null
  if (!css) {
    existing?.remove()
  } else {
    const styleEl = existing ?? document.createElement('style')
    styleEl.id = STYLE_ELEMENT_ID
    styleEl.textContent = css
    if (!existing) {
      document.head.appendChild(styleEl)
    }
  }
  applyLayoutAttributes(layout)
}

const initialVersions = readSnapshots()
const initialActiveId = readActiveId(initialVersions)

type ThemeStudioState = {
  versions: ThemeSnapshot[]
  activeId: string
}

export const useThemeStudio = create<ThemeStudioState>(() => ({
  versions: initialVersions,
  activeId: initialActiveId,
}))

/** 获取所有已确认保存的成品皮肤（含默认黑白，排除未保存的工坊草稿） */
export const getSavedThemes = (versions: ThemeSnapshot[]): ThemeSnapshot[] =>
  versions.filter((item) => item.id === 'default' || item.saved !== false)

/** 应用启动时恢复上次激活的主题与布局 */
export const initThemeStudio = () => {
  const { versions, activeId } = useThemeStudio.getState()
  const active = versions.find((item) => item.id === activeId) ?? DEFAULT_THEME_SNAPSHOT
  injectThemeElement(active.css, active.layout)
}

/** 供模型或按钮应用新主题（支持工坊草稿预览 vs 直接保存为成品） */
export const applyThemeSnapshot = ({
  name,
  summary,
  css,
  layout,
  darkMode,
  draft = false,
  workshopSessionId,
}: {
  name: string
  summary?: string
  css: string
  layout?: unknown
  darkMode?: 'auto' | 'light' | 'dark'
  draft?: boolean
  workshopSessionId?: string
}): { ok: boolean; snapshot?: ThemeSnapshot; error?: string } => {
  const cleanCss = sanitizeThemeCss(css)
  const cleanLayout = sanitizeThemeLayout(layout)
  if (!cleanCss && !cleanLayout) {
    return { ok: false, error: 'CSS 与布局配置均为空或未通过安全校验' }
  }
  const { versions } = useThemeStudio.getState()
  const maxVersion = versions.reduce((max, item) => Math.max(max, item.version), 1)
  const nextVersion = maxVersion + 1
  const snapshot: ThemeSnapshot = {
    id: `theme-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    version: nextVersion,
    name: name.trim().slice(0, 40) || `主题 v${nextVersion}`,
    summary: summary?.trim().slice(0, 120) || undefined,
    css: cleanCss,
    layout: cleanLayout,
    darkMode: darkMode ?? 'auto',
    saved: !draft,
    workshopSessionId,
    createdAt: Date.now(),
  }
  // 已保存皮肤始终保留；未保存草稿最多保留最近 6 条以便工作台内撤销
  const savedOnes = versions.filter((item) => item.id !== 'default' && item.saved !== false)
  const draftOnes = versions.filter((item) => item.id !== 'default' && item.saved === false)
  const nextDrafts = draft ? [...draftOnes, snapshot].slice(-6) : draftOnes.slice(-4)
  const nextSaved = draft ? savedOnes : [...savedOnes, snapshot].slice(-MAX_SNAPSHOTS)
  const nextVersions = [DEFAULT_THEME_SNAPSHOT, ...nextSaved, ...nextDrafts]

  injectThemeElement(snapshot.css, snapshot.layout)
  if (darkMode === 'light' || darkMode === 'dark') {
    setThemePreference(darkMode)
  }
  persistStudio(nextVersions, snapshot.id)
  useThemeStudio.setState({ versions: nextVersions, activeId: snapshot.id })
  return { ok: true, snapshot }
}

/** 将当前预览草稿或选定皮肤正式保存为「已保存皮肤」，并绑定所属工坊会话 */
export const saveActiveTheme = ({
  name,
  workshopSessionId,
}: {
  name?: string
  workshopSessionId?: string
} = {}): ThemeSnapshot | null => {
  const { versions, activeId } = useThemeStudio.getState()
  const active = versions.find((item) => item.id === activeId)
  if (!active || active.id === 'default') {
    return null
  }
  const cleanName = name?.trim().slice(0, 40) || active.name
  const savedSnapshot: ThemeSnapshot = {
    ...active,
    name: cleanName,
    saved: true,
    workshopSessionId: workshopSessionId ?? active.workshopSessionId,
  }
  const savedOnes = versions
    .filter((item) => item.id !== 'default' && item.saved !== false && item.id !== active.id)
    .concat(savedSnapshot)
    .slice(-MAX_SNAPSHOTS)
  const draftOnes = versions.filter(
    (item) => item.id !== 'default' && item.saved === false && item.id !== active.id
  )
  const nextVersions = [DEFAULT_THEME_SNAPSHOT, ...savedOnes, ...draftOnes.slice(-4)]
  persistStudio(nextVersions, savedSnapshot.id)
  useThemeStudio.setState({ versions: nextVersions, activeId: savedSnapshot.id })
  return savedSnapshot
}

/** 更新某套皮肤关联的创意工坊会话 ID */
export const bindThemeWorkshopSession = (themeId: string, workshopSessionId: string) => {
  if (!themeId || themeId === 'default' || !workshopSessionId) {
    return
  }
  const { versions, activeId } = useThemeStudio.getState()
  const nextVersions = versions.map((item) =>
    item.id === themeId ? { ...item, workshopSessionId } : item
  )
  persistStudio(nextVersions, activeId)
  useThemeStudio.setState({ versions: nextVersions })
}

/** 切换到任意历史版本（支持 id、版本号如 "v1"/1，或名称关键字匹配） */
export const switchThemeVersion = (
  target: string | number
): { ok: boolean; snapshot?: ThemeSnapshot; error?: string } => {
  const { versions } = useThemeStudio.getState()
  const raw = String(target).trim().toLowerCase()
  let found: ThemeSnapshot | undefined
  if (raw === 'default' || raw === 'reset' || raw === '1' || raw === 'v1' || raw === '第1版') {
    found = versions.find((item) => item.id === 'default')
  }
  if (!found) {
    const versionMatch = /^v?(\d+)$/i.exec(raw)
    if (versionMatch) {
      const num = Number(versionMatch[1])
      found = versions.find((item) => item.version === num)
    }
  }
  if (!found) {
    found =
      versions.find((item) => item.id === target) ??
      [...versions].reverse().find((item) => item.name.toLowerCase().includes(raw))
  }
  if (!found) {
    return { ok: false, error: `未找到目标主题版本: ${target}` }
  }
  injectThemeElement(found.css, found.layout)
  if (found.darkMode === 'light' || found.darkMode === 'dark') {
    setThemePreference(found.darkMode)
  } else if (found.id === 'default') {
    setThemePreference('system')
  }
  persistStudio(versions, found.id)
  useThemeStudio.setState({ activeId: found.id })
  return { ok: true, snapshot: found }
}

export const restoreDefaultTheme = () => switchThemeVersion('default')

export const deleteThemeSnapshot = (id: string) => {
  if (id === 'default') {
    return
  }
  const { versions, activeId } = useThemeStudio.getState()
  const nextVersions = versions.filter((item) => item.id !== id)
  const nextActiveId = activeId === id ? 'default' : activeId
  const active = nextVersions.find((item) => item.id === nextActiveId) ?? DEFAULT_THEME_SNAPSHOT
  injectThemeElement(active.css, active.layout)
  persistStudio(nextVersions, nextActiveId)
  useThemeStudio.setState({ versions: nextVersions, activeId: nextActiveId })
}

export const APPLY_THEME_TOOL: OpenAIToolDefinition = {
  type: 'function',
  function: {
    name: 'apply_theme',
    description:
      '将生成的完整 CSS 主题与可选声明式布局 config 注入并立刻应用到 fakeseek 软件外壳，在工坊中会进入实时预览，便于用户确认后保存。',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: '简短的主题名称，例如：QQ 经典蓝、微博信息流、复古手账风',
        },
        summary: {
          type: 'string',
          description: '一句话描述改了哪些配色、字体、面板、图标与布局排布',
        },
        css: {
          type: 'string',
          description:
            '完整合法的 CSS 字符串，需同时覆盖背景、字体、圆角、所有面板、按钮与图标颜色、头像与双侧气泡，支持 :root 与 body[data-ds-dark-theme] 以及 [data-fs-area="..."]。禁止 @import 和 JS。',
        },
        layout: {
          type: 'object',
          description: '可选：声明式布局结构配置（重排顶栏/输入栏入口、气泡卡片形态、头像位置、输入栏置顶或吸底）',
          properties: {
            headerOrder: {
              type: 'array',
              items: { type: 'string', enum: ['menu', 'more', 'title', 'mute', 'newChat'] },
            },
            inputToolsOrder: {
              type: 'array',
              items: { type: 'string', enum: ['think', 'search'] },
            },
            inputRightOrder: {
              type: 'array',
              items: { type: 'string', enum: ['attach', 'primary'] },
            },
            inputDock: { type: 'string', enum: ['bottom', 'top'] },
            avatarPlacement: { type: 'string', enum: ['default', 'aside', 'hidden'] },
            bubbleVariant: { type: 'string', enum: ['default', 'feed-card', 'compact'] },
          },
        },
        dark_mode: {
          type: 'string',
          enum: ['auto', 'light', 'dark'],
          description: '可选：建议同步切换的明暗模式，默认 auto（同时适配深浅两套）',
        },
      },
      required: ['name', 'css'],
    },
  },
}

export const SWITCH_THEME_VERSION_TOOL: OpenAIToolDefinition = {
  type: 'function',
  function: {
    name: 'switch_theme_version',
    description:
      '切换到主题版本栈中的历史版本/已保存皮肤或恢复默认样式（例如用户说“退回第1版”、“恢复默认”、“切回刚才那个QQ皮肤”）。',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: '目标版本：填 "default" 或版本号（如 "1"、"2"）或主题名称关键字',
        },
      },
      required: ['target'],
    },
  },
}
