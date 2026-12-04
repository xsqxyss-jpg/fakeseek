/**
 * 思考档位（多接口适配 + DeepSeek 官方文档支持）
 *
 * 规则：
 * 1. 「关闭」哨兵 THINKING_OFF ('__off__') 永远在列表首位、永远可选；
 * 2. 若 /v1/models 明确返回某模型的档位枚举，原样显示、原样回传，出现新值自动配新色，不翻译不预设；
 * 3. 若接口不返回档位枚举，但是 DeepSeek 官方端点（api.deepseek.com），按官方 Thinking Mode 文档
 *    提供 low / high / max（对应 reasoning_effort / output_config.effort，关闭发 thinking.type='disabled'）；
 * 4. 其余不返回档位的第三方接口一律视为无档位支持：按钮置灰不可点，请求不带任何思考字段；
 * 5. 存档档位若不在当前模型可用列表内，自动回落到「关闭」并同步设置状态，绝不锁死。
 */

import { create } from 'zustand'
import { normalizeApiOrigin, setThinkingLevel, useSettings } from '../settings.js'
import { fetchModelsPayload } from './provider.js'

/** 关闭态哨兵；展示为「关闭」 */
export const THINKING_OFF = '__off__'

/** DeepSeek 官方默认思考（不传 reasoning_effort / output_config.effort）；展示为「官方默认」 */
export const THINKING_OFFICIAL_DEFAULT = '__default__'

export type ThinkingSource = 'official' | 'remote' | 'none'

export type ThinkingProbe = {
  /** 接口原样给的档位值（或官方文档确认的档位值），顺序不变 */
  values: string[]
  /** official=DeepSeek 官方文档已知支持；remote=从 /v1/models 读到；none=接口未给，视为不支持 */
  source: ThinkingSource
}

/** DeepSeek 官方 Thinking Mode 文档确认的 reasoning_effort 档位（非预设中文模板） */
export const DEEPSEEK_OFFICIAL_LEVELS = [THINKING_OFFICIAL_DEFAULT, 'low', 'high', 'max'] as const

const PROBE_KEY = 'chat-demo:thinking-probe-v4'
const NONE: ThinkingProbe = { values: [], source: 'none' }
const OFF_COLOR = '#8b8f96'

const sanitizeProbe = (raw: unknown): ThinkingProbe | null => {
  if (!raw || typeof raw !== 'object') {
    return null
  }
  const obj = raw as { values?: unknown; source?: unknown }
  const source =
    obj.source === 'official' || obj.source === 'remote' || obj.source === 'none'
      ? obj.source
      : null
  if (!source) {
    return null
  }
  const values = Array.isArray(obj.values)
    ? Array.from(
        new Set(
          obj.values.filter(
            (item): item is string =>
              typeof item === 'string' && item.trim().length > 0 && item !== THINKING_OFF
          )
        )
      )
    : []
  if (source === 'none' || (source === 'remote' && values.length === 0)) {
    return NONE
  }
  return { values, source }
}

export const readProbes = (): Record<string, ThinkingProbe> => {
  try {
    const raw = localStorage.getItem(PROBE_KEY)
    if (!raw) {
      return {}
    }
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed !== 'object' || parsed === null) {
      return {}
    }
    const clean: Record<string, ThinkingProbe> = {}
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      const probe = sanitizeProbe(val)
      if (probe) {
        clean[key] = probe
      }
    }
    return clean
  } catch {
    return {}
  }
}

const writeProbes = (all: Record<string, ThinkingProbe>) => {
  try {
    localStorage.setItem(PROBE_KEY, JSON.stringify(all))
  } catch {
    /* 配额满或隐私模式，忽略 */
  }
}

/** 响应式探针存储：模型列表拉取或切换地址后，输入框按钮无需重进设置即可热更新 */
export const useThinkingProbes = create<{ probes: Record<string, ThinkingProbe> }>(() => ({
  probes: readProbes(),
}))

const probeKey = (origin: string, model: string) => `${normalizeApiOrigin(origin)}::${model}`

export const isDeepSeekOfficialOrigin = (origin: string): boolean => {
  try {
    const host = new URL(normalizeApiOrigin(origin)).hostname.toLowerCase()
    return host === 'api.deepseek.com' || host.endsWith('.deepseek.com')
  } catch {
    return false
  }
}

const resolveFromMap = (
  probes: Record<string, ThinkingProbe>,
  origin: string,
  model: string
): ThinkingProbe => {
  const norm = normalizeApiOrigin(origin)
  const stored = probes[probeKey(norm, model)]
  if (stored && stored.source === 'remote' && stored.values.length > 0) {
    return stored
  }
  if (isDeepSeekOfficialOrigin(norm)) {
    return { values: [...DEEPSEEK_OFFICIAL_LEVELS], source: 'official' }
  }
  return stored ?? NONE
}

/** 同步读取当前模型的探针结果（不含关闭） */
export const resolveThinking = (origin: string, model: string): ThinkingProbe =>
  resolveFromMap(useThinkingProbes.getState().probes, origin, model)

/** 订阅级 Hook：当 probes / origin / model 任一变化时立刻触发组件重渲染 */
export const useThinkingProbe = (origin: string, model: string): ThinkingProbe => {
  const probes = useThinkingProbes((state) => state.probes)
  return resolveFromMap(probes, origin, model)
}

export const hasProbesForOrigin = (origin: string): boolean => {
  const prefix = `${normalizeApiOrigin(origin)}::`
  return Object.keys(useThinkingProbes.getState().probes).some((key) => key.startsWith(prefix))
}

export const saveProbe = (origin: string, model: string, probe: ThinkingProbe) => {
  const next = {
    ...useThinkingProbes.getState().probes,
    [probeKey(normalizeApiOrigin(origin), model)]: probe,
  }
  writeProbes(next)
  useThinkingProbes.setState({ probes: next })
  reconcileThinkingSetting()
}

/** 档位列表：关闭永远在首位，后面原样跟可用档位 */
export const levelList = (probe: ThinkingProbe): string[] => [THINKING_OFF, ...probe.values]

/** 显示文字：关闭固定「关闭」，其余原样不动 */
export const levelLabel = (value: string): string =>
  value === THINKING_OFF ? '关闭' : value === THINKING_OFFICIAL_DEFAULT ? '官方默认' : value

/** 关闭固定灰；其余按顺序在色环上取色，出现新档位自动分配到新颜色 */
export const levelColor = (value: string, probe: ThinkingProbe): string => {
  if (value === THINKING_OFF) {
    return OFF_COLOR
  }
  const index = probe.values.indexOf(value)
  if (index < 0) {
    return OFF_COLOR
  }
  const hue = Math.round((index * 137.5 + 210) % 360)
  const light = 50 + (index % 3) * 4
  return `hsl(${hue} 72% ${light}%)`
}

/**
 * 校验存档档位：若模型不支持思考或存档值不在当前可用列表里，一律回落到 THINKING_OFF。
 * 彻底杜绝旧存档（如 '最高'）导致按钮锁死或显示异常。
 */
export const resolveEffectiveLevel = (
  origin: string,
  model: string,
  savedLevel: string,
  savedThinking = true
): string => {
  if (!savedThinking || savedLevel === THINKING_OFF) {
    return THINKING_OFF
  }
  const probe = resolveThinking(origin, model)
  if (probe.source === 'none') {
    return THINKING_OFF
  }
  return probe.values.includes(savedLevel) ? savedLevel : THINKING_OFF
}

/** 若当前设置里的 thinkingLevel 对现用 (origin, model) 已失效，立刻回落到「关闭」 */
export const reconcileThinkingSetting = () => {
  const { apiOrigin, model, thinking, thinkingLevel } = useSettings.getState()
  const effective = resolveEffectiveLevel(apiOrigin, model, thinkingLevel, thinking)
  const expectedThinking = effective !== THINKING_OFF
  if (thinkingLevel !== effective || thinking !== expectedThinking) {
    setThinkingLevel(effective)
  }
}

/** 从 /v1/models 单个模型节点里挖档位枚举，原样带走 */
const extractRemoteLevelsFromNode = (hit: unknown): string[] => {
  if (!hit || typeof hit !== 'object') {
    return []
  }
  const node = hit as Record<string, unknown>
  const reasoning =
    node.reasoning && typeof node.reasoning === 'object'
      ? (node.reasoning as Record<string, unknown>)
      : undefined
  const capabilities =
    node.capabilities && typeof node.capabilities === 'object'
      ? (node.capabilities as Record<string, unknown>)
      : undefined

  const candidates = [
    node.reasoning_efforts,
    node.reasoningEfforts,
    node.supported_reasoning_efforts,
    node.supportedReasoningEfforts,
    node.thinking_levels,
    node.thinkingLevels,
    reasoning?.efforts,
    reasoning?.supported_efforts,
    reasoning?.levels,
    capabilities?.thinking_levels,
    capabilities?.reasoning_efforts,
    capabilities?.reasoning_effort,
  ]

  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      const values = Array.from(
        new Set(
          candidate.filter(
            (item): item is string =>
              typeof item === 'string' && item.trim().length > 0 && item !== THINKING_OFF
          )
        )
      )
      if (values.length > 0) {
        return values
      }
    }
  }
  return []
}

/**
 * 吸收 /models 或 /v1/models 响应里的模型档位信息（供 models.ts 与 probeThinkingSupport 共用）。
 * 支持热加载：一次性批量写入并触发订阅方刷新。
 */
export const absorbThinkingFromModels = (origin: string, payload: unknown): number => {
  const base = normalizeApiOrigin(origin)
  const official = isDeepSeekOfficialOrigin(base)
  const data =
    typeof payload === 'object' && payload !== null && Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data as unknown[])
      : []

  if (data.length === 0) {
    return 0
  }

  const next = { ...useThinkingProbes.getState().probes }
  let resolved = 0
  for (const item of data) {
    if (!item || typeof item !== 'object') {
      continue
    }
    const id = (item as { id?: unknown }).id
    if (typeof id !== 'string' || !id) {
      continue
    }
    const remote = extractRemoteLevelsFromNode(item)
    if (remote.length > 0) {
      next[probeKey(base, id)] = { values: remote, source: 'remote' }
      resolved += 1
    } else if (official) {
      next[probeKey(base, id)] = { values: [...DEEPSEEK_OFFICIAL_LEVELS], source: 'official' }
      resolved += 1
    } else {
      next[probeKey(base, id)] = NONE
    }
  }

  writeProbes(next)
  useThinkingProbes.setState({ probes: next })
  reconcileThinkingSetting()
  return resolved
}

export type ProbeOutcome = {
  modelsOk: boolean
  modelCount: number
  /** 带档位的模型数 */
  resolved: number
  message: string
}

/**
 * 探测接口连通性与模型档位（零 token，复用 fetchModelsPayload 兼容 /v1/models、/models 与原生 CORS 降级）。
 */
export const probeThinkingSupport = async (
  origin: string,
  apiKey: string,
  models: string[],
  signal?: AbortSignal
): Promise<ProbeOutcome> => {
  const base = normalizeApiOrigin(origin)

  let modelsOk = false
  let modelCount = 0
  let payload: unknown = null
  try {
    payload = await fetchModelsPayload(apiKey, base, signal)
    const data = (payload as { data?: unknown[] } | null)?.data
    modelCount = Array.isArray(data) ? data.length : 0
    modelsOk = true
  } catch {
    modelsOk = false
  }

  if (!modelsOk) {
    return { modelsOk: false, modelCount: 0, resolved: 0, message: '地址或密钥不通' }
  }

  absorbThinkingFromModels(base, payload)
  const resolved = models.filter((id) => resolveThinking(base, id).source !== 'none').length
  const official = isDeepSeekOfficialOrigin(base)

  return {
    modelsOk,
    modelCount,
    resolved,
    message:
      resolved > 0
        ? official
          ? `已启用 DeepSeek 官方思考档位（${DEEPSEEK_OFFICIAL_LEVELS.join(' / ')}）`
          : `已取到 ${resolved} 个模型的档位`
        : '该接口不返回档位，思考按钮将置灰',
  }
}

/** 当前模型是否无档位（按钮置灰） */
export const thinkingUnsupported = (origin: string, model: string): boolean =>
  resolveThinking(origin, model).source === 'none'

/** 当前模型的档位列表（含关闭） */
export const availableLevels = (origin: string, model: string): string[] =>
  levelList(resolveThinking(origin, model))

/**
 * 组装 OpenAI 格式请求体的思考字段：
 * - 无档位（none）：返回 {}，不发任何思考字段（裸请求）；
 * - DeepSeek 官方（official）：关闭发 thinking: { type: 'disabled' }（官方 V4 默认开思考，必须显式关）；
 *   选定档位发 thinking: { type: 'enabled' } + reasoning_effort: <原样档位>；
 * - 第三方接口返回档位（remote）：关闭发 reasoning_effort: 'none'，选定档位原样塞进 reasoning_effort。
 */
export const currentThinkingFields = (
  value: string,
  model: string,
  origin: string
): Record<string, unknown> => {
  const probe = resolveThinking(origin, model)
  if (probe.source === 'none') {
    return {}
  }
  const safe = probe.values.includes(value) ? value : THINKING_OFF
  if (probe.source === 'official') {
    if (safe === THINKING_OFF) {
      return { thinking: { type: 'disabled' } }
    }
    if (safe === THINKING_OFFICIAL_DEFAULT) {
      return { thinking: { type: 'enabled' } }
    }
    return { thinking: { type: 'enabled' }, reasoning_effort: safe }
  }
  return { reasoning_effort: safe === THINKING_OFF ? 'none' : safe }
}

/**
 * 组装 Anthropic 格式请求体的思考字段：
 * - 无档位（none）：返回 {}，不发任何思考字段；
 * - 关闭：thinking: { type: 'disabled' }；
 * - 选定档位：thinking: { type: 'enabled' } + output_config: { effort: <原样档位> }。
 */
export const currentAnthropicThinkingFields = (
  value: string,
  model: string,
  origin: string
): {
  thinking?: { type: 'enabled' | 'disabled' }
  output_config?: { effort: string }
} => {
  const probe = resolveThinking(origin, model)
  if (probe.source === 'none') {
    return {}
  }
  const safe = probe.values.includes(value) ? value : THINKING_OFF
  if (safe === THINKING_OFF) {
    return { thinking: { type: 'disabled' } }
  }
  if (probe.source === 'official' && safe === THINKING_OFFICIAL_DEFAULT) {
    return { thinking: { type: 'enabled' } }
  }
  return {
    thinking: { type: 'enabled' },
    output_config: { effort: safe },
  }
}

// 启动自检与联动：清掉历史版本残留的失效档位，换模型/换接口后立刻同步校验
reconcileThinkingSetting()
useSettings.subscribe((state, prev) => {
  if (state.apiOrigin !== prev.apiOrigin || state.model !== prev.model) {
    reconcileThinkingSetting()
  }
})
