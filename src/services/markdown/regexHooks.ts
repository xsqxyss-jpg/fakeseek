import { create } from 'zustand'
import { useSettings } from '../settings.js'
import type { OpenAIToolDefinition } from '../api/types.js'

export type RegexPlacement = 'render' | 'input'

export type RegexRule = {
  id: string
  name: string
  description?: string
  pattern: string
  flags: string
  replace: string
  enabled: boolean
  placement: RegexPlacement
  /** 可选：语义标签模板（如 <status>...</status> + HTML 中的 {{字段}} 占位符），免手写复杂正则 */
  tagName?: string
  htmlTemplate?: string
  /** 开启时附带给普通对话模型的轻量输出指引（如“状态变化时仅输出 <status>{...}</status>”） */
  promptHint?: string
  createdAt?: number
}

const STORAGE_KEY = 'chat-demo:regex-rules'

const readRules = (): RegexRule[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return []
    }
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter(
      (item): item is RegexRule =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as RegexRule).id === 'string' &&
        typeof (item as RegexRule).pattern === 'string' &&
        typeof (item as RegexRule).replace === 'string'
    )
  } catch {
    return []
  }
}

const writeRules = (rules: RegexRule[]) => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(rules))
  } catch {
    // ignore storage errors
  }
}

export const useRegexHooks = create<{ rules: RegexRule[] }>(() => ({
  rules: readRules(),
}))

const sanitizeTagName = (raw?: string): string | undefined => {
  if (!raw) {
    return undefined
  }
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '').toLowerCase()
  return clean || undefined
}

export const addRegexRule = (rule: Omit<RegexRule, 'id'>) => {
  const tagName = sanitizeTagName(rule.tagName)
  const htmlTemplate = rule.htmlTemplate?.trim() || undefined
  const pattern = rule.pattern.trim() || (tagName ? `<${tagName}>([\\s\\S]*?)</${tagName}>` : '')
  const replace = rule.replace || htmlTemplate || ''
  const next: RegexRule = {
    ...rule,
    id: `rx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    tagName,
    htmlTemplate,
    pattern,
    replace,
    flags: rule.flags || 'gi',
    createdAt: Date.now(),
  }
  const rules = [...useRegexHooks.getState().rules, next]
  writeRules(rules)
  useRegexHooks.setState({ rules })
  return next
}

/** 根据同名或 tagName 更新或新建模板（方便对话迭代同一模板） */
export const upsertRenderTemplate = ({
  name,
  description,
  tagName,
  htmlTemplate,
  pattern,
  flags,
  replace,
  promptHint,
  enabled = true,
}: {
  name: string
  description?: string
  tagName?: string
  htmlTemplate?: string
  pattern?: string
  flags?: string
  replace?: string
  promptHint?: string
  enabled?: boolean
}): RegexRule => {
  const cleanTag = sanitizeTagName(tagName)
  const cleanTpl = htmlTemplate?.trim() || undefined
  const resolvedPattern =
    pattern?.trim() || (cleanTag ? `<${cleanTag}>([\\s\\S]*?)</${cleanTag}>` : '')
  const resolvedReplace = replace || cleanTpl || '$1'
  const cleanName = name.trim().slice(0, 48) || (cleanTag ? `${cleanTag} 模板` : '自定义渲染模板')

  const current = useRegexHooks.getState().rules
  const existingIdx = current.findIndex(
    (item) => item.name === cleanName || (cleanTag && item.tagName === cleanTag)
  )
  const built: RegexRule = {
    id:
      existingIdx >= 0
        ? current[existingIdx].id
        : `rx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    description: description?.trim() || undefined,
    pattern: resolvedPattern,
    flags: flags || 'gi',
    replace: resolvedReplace,
    enabled,
    placement: 'render',
    tagName: cleanTag,
    htmlTemplate: cleanTpl,
    promptHint: promptHint?.trim() || undefined,
    createdAt: existingIdx >= 0 ? current[existingIdx].createdAt : Date.now(),
  }
  const rules =
    existingIdx >= 0
      ? current.map((item, idx) => (idx === existingIdx ? built : item))
      : [...current, built]
  writeRules(rules)
  useRegexHooks.setState({ rules })
  return built
}

export const toggleRegexRule = (id: string) => {
  const rules = useRegexHooks
    .getState()
    .rules.map((rule) => (rule.id === id ? { ...rule, enabled: !rule.enabled } : rule))
  writeRules(rules)
  useRegexHooks.setState({ rules })
}

export const removeRegexRule = (id: string) => {
  const rules = useRegexHooks.getState().rules.filter((rule) => rule.id !== id)
  writeRules(rules)
  useRegexHooks.setState({ rules })
}

export const setRegexRules = (rules: RegexRule[]) => {
  writeRules(rules)
  useRegexHooks.setState({ rules })
}

/** 一键将代码块里的 HTML/UI/SVG 存成可持久挂载的通用卡片模板 */
export const saveCodeBlockAsTemplate = ({
  code,
  kind,
  name,
}: {
  code: string
  kind: 'html' | 'ui' | 'svg'
  name?: string
}): RegexRule => {
  const shortId = Math.random().toString(36).slice(2, 6)
  const tagName = `fs_${kind}_${shortId}`
  const displayName = name?.trim() || `持久化${kind.toUpperCase()}模板 (${shortId})`
  // 若源码本身含 {{content}} 占位符则保留占位插值；否则包成一个可套用内容或原样展示卡片
  const hasPlaceholder = /\{\{\s*[\w.-]+\s*\}\}/.test(code)
  const htmlTemplate = hasPlaceholder
    ? code
    : kind === 'html'
      ? `${code}\n<!-- {{content}} -->`
      : `\`\`\`${kind}\n${code}\n\`\`\`\n\n{{content}}`
  return upsertRenderTemplate({
    name: displayName,
    description: hasPlaceholder ? '带占位变量的持久化渲染模板' : `由 ${kind.toUpperCase()} 卡片一键收藏`,
    tagName,
    htmlTemplate,
    promptHint: `需要套用「${displayName}」版式时，输出 <${tagName}>内容或JSON键值</${tagName}> 即可自动渲染。`,
    enabled: true,
  })
}

const escapeHtmlValue = (val: unknown): string =>
  String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const parseTagPayload = (inner: string): Record<string, string> => {
  const trimmed = inner.trim()
  const map: Record<string, string> = { content: trimmed }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>
      if (obj && typeof obj === 'object') {
        for (const [k, v] of Object.entries(obj)) {
          map[k] = escapeHtmlValue(v)
        }
        return map
      }
    } catch {
      // 不是严格 JSON 时回落键值行解析
    }
  }
  for (const line of trimmed.split(/\r?\n/)) {
    const match = /^([a-zA-Z0-9_\u4e00-\u9fa5-]+)\s*[:：=]\s*(.+)$/.exec(line.trim())
    if (match) {
      map[match[1]] = escapeHtmlValue(match[2].trim())
    }
  }
  return map
}

const applyTagTemplateRule = (text: string, rule: RegexRule): string => {
  if (!rule.tagName || !rule.htmlTemplate) {
    return text
  }
  const tagRegex = new RegExp(`<${rule.tagName}>([\\s\\S]*?)</${rule.tagName}>`, 'gi')
  return text.replace(tagRegex, (_whole, inner: string) => {
    const values = parseTagPayload(inner)
    return rule.htmlTemplate!.replace(/\{\{\s*([\w\u4e00-\u9fa5-]+)\s*\}\}/g, (_m, key: string) => {
      if (key in values) {
        return values[key]
      }
      return key === 'content' ? values.content : ''
    })
  })
}

/**
 * 渲染前 / 输入前模板替换钩子：
 * 支持酒馆式正则替换 + 语义标签占位符模板（<tag>...</tag> -> HTML+CSS）。
 */
export const applyRegexHooks = (text: string, placement: RegexPlacement): string => {
  if (!text || !useSettings.getState().regexEnabled) {
    return text
  }
  const rules = useRegexHooks.getState().rules
  if (rules.length === 0) {
    return text
  }
  let output = text
  for (const rule of rules) {
    if (!rule.enabled || rule.placement !== placement) {
      continue
    }
    try {
      if (placement === 'render' && rule.tagName && rule.htmlTemplate) {
        output = applyTagTemplateRule(output, rule)
        continue
      }
      if (!rule.pattern) {
        continue
      }
      const safeFlags = rule.flags.replace(/[^gimsuy]/g, '') || 'g'
      const regex = new RegExp(rule.pattern, safeFlags)
      output = output.replace(regex, rule.replace)
    } catch {
      // 无效正则静默跳过，避免破坏聊天渲染
    }
  }
  return output
}

/** 为普通会话注入已启用的持久化模板格式指引，使模型只需输出轻量标签 */
export const getActiveTemplatePromptGuide = (): string => {
  if (!useSettings.getState().regexEnabled) {
    return ''
  }
  const active = useRegexHooks
    .getState()
    .rules.filter((rule) => rule.enabled && rule.placement === 'render')
  if (active.length === 0) {
    return ''
  }
  const lines = active.map((rule) => {
    const tagPart = rule.tagName ? `标签 <${rule.tagName}>...</${rule.tagName}>` : `匹配 ${rule.pattern}`
    const hintPart = rule.promptHint || rule.description || '输出对应结构化标签即可自动套用模板'
    return `- [${rule.name}]（${tagPart}）：${hintPart}`
  })
  return `\n\n[已挂载的持久化渲染模板（客户端自动替换成 HTML，无需每轮重复写大段 HTML/CSS）]\n${lines.join('\n')}`
}

export const SAVE_RENDER_TEMPLATE_TOOL: OpenAIToolDefinition = {
  type: 'function',
  function: {
    name: 'save_render_template',
    description:
      '当用户要求把刚刚生成的状态栏、卡片或 HTML 排版存为持久化渲染模板并长期复用时调用。保存后，后续对话只需输出轻量标签即可自动渲染成精美 HTML。',
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: '简短清晰的模板名称，例如：RPG状态栏、微博动态卡片、角色好感度面板',
        },
        description: {
          type: 'string',
          description: '一句话说明用途',
        },
        tag_name: {
          type: 'string',
          description:
            '轻量语义标签名（仅英文字母数字下划线），例如 status、card。后续只需输出 <status>{"hp":90}</status> 或键值行即可自动填充渲染。',
        },
        html_template: {
          type: 'string',
          description:
            '带 <style>...</style> 与 HTML 的模板内容，动态变量用 {{字段名}} 占位（原始正文用 {{content}}）。',
        },
        prompt_hint: {
          type: 'string',
          description: '附给后续对话的简短输出约定，例如：每轮末尾用 <status>{"地点":"...","心情":"..."}</status> 输出当前状态',
        },
      },
      required: ['name', 'tag_name', 'html_template'],
    },
  },
}

export const LIST_RENDER_TEMPLATES_TOOL: OpenAIToolDefinition = {
  type: 'function',
  function: {
    name: 'list_render_templates',
    description: '查看当前已保存的持久化渲染模板及其启用状态。',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
}

export const TOGGLE_RENDER_TEMPLATE_TOOL: OpenAIToolDefinition = {
  type: 'function',
  function: {
    name: 'toggle_render_template',
    description: '启用或停用某个已保存的持久化渲染模板（按名称关键字或 id 匹配）。',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: '模板名称或 id',
        },
        enabled: {
          type: 'boolean',
          description: 'true 启用，false 停用',
        },
      },
      required: ['target', 'enabled'],
    },
  },
}
