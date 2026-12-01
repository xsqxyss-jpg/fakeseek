/**
 * 思考档位（多接口适配）
 *
 * 规则很直白：
 * - 接口在 /v1/models 里回什么档位，就原样显示、原样发回去，不翻译、不预设枚举；
 * - 接口不返回档位 → 这个模型当作没有档位，按钮置灰、请求里也不带思考字段。
 *
 * 只有关闭态用一个内部哨兵值 '__off__' 表示，它不会进请求体。
 */

import { normalizeApiOrigin } from '../settings.js'

/** 关闭态哨兵；不发到接口 */
export const THINKING_OFF = '__off__'

export type ThinkingProbe = {
  /** 接口原样给的档位值，顺序也不改 */
  values: string[]
  /** 档位来源：remote=从 /v1/models 读到；none=接口没给，视为不支持 */
  source: 'remote' | 'none'
}

const PROBE_KEY = 'chat-demo:thinking-probe-v3'

export const readProbes = (): Record<string, ThinkingProbe> => {
  try {
    const raw = localStorage.getItem(PROBE_KEY)
    if (!raw) {
      return {}
    }
    const parsed = JSON.parse(raw) as unknown
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, ThinkingProbe>)
      : {}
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

const probeKey = (origin: string, model: string) => `${normalizeApiOrigin(origin)}::${model}`

export const saveProbe = (origin: string, model: string, probe: ThinkingProbe) => {
  const all = readProbes()
  all[probeKey(normalizeApiOrigin(origin), model)] = probe
  writeProbes(all)
}

const NONE: ThinkingProbe = { values: [], source: 'none' }

/** 读某模型的原样档位（不含关闭）；没探测过 = 不支持 */
export const resolveThinking = (origin: string, model: string): ThinkingProbe =>
  readProbes()[probeKey(normalizeApiOrigin(origin), model)] ?? NONE

/** 档位列表：关闭打头，后面原样跟接口给的值 */
export const levelList = (probe: ThinkingProbe): string[] => [THINKING_OFF, ...probe.values]

/** 显示文字：关闭固定「关闭」，其余原样不动 */
export const levelLabel = (value: string): string => (value === THINKING_OFF ? '关闭' : value)

const OFF_COLOR = '#8b8f96'

/** 关闭固定灰；其余按顺序在色环上取色，出现新档位自动分配到新颜色 */
export const levelColor = (value: string, probe: ThinkingProbe): string => {
  if (value === THINKING_OFF) {
    return OFF_COLOR
  }
  const index = probe.values.indexOf(value)
  if (index < 0) {
    return OFF_COLOR
  }
  const hue = Math.round((index * 137.5) % 360)
  const light = 52 + (index % 3) * 4
  return `hsl(${hue} 68% ${light}%)`
}

/**
 * 组装请求字段：
 * - 关闭：reasoning_effort='none'（多数中转认这个）；anthropic 格式交由 store 的兜底处理
 * - 有档位：原样字符串塞进 reasoning_effort
 * - 无档位：返回空对象，完全不发思考字段
 */
export const thinkingFields = (value: string, probe: ThinkingProbe): Record<string, unknown> => {
  if (probe.source === 'none') {
    return {}
  }
  return { reasoning_effort: value === THINKING_OFF ? 'none' : value }
}

/**
 * 从 /v1/models 响应里挖档位枚举，原样带走。
 * 各家字段名不同，只认「明确列出了字符串数组」的那几种。
 */
const extractRemoteLevels = (payload: unknown, model: string): string[] => {
  const data =
    typeof payload === 'object' && payload !== null && Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data as unknown[])
      : []
  const hit = data.find((item) => {
    const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined
    return typeof id === 'string' && id === model
  })
  if (!hit || typeof hit !== 'object') {
    return []
  }
  const node = hit as Record<string, unknown>
  const candidates = [
    node.reasoning_efforts,
    node.reasoningEfforts,
    (node.reasoning as { efforts?: unknown } | undefined)?.efforts,
    (node.capabilities as { thinking_levels?: unknown } | undefined)?.thinking_levels,
    (node as { supported_reasoning_efforts?: unknown }).supported_reasoning_efforts,
  ]
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) {
      const values = candidate.filter(
        (item): item is string => typeof item === 'string' && item.length > 0
      )
      if (values.length > 0) {
        return values
      }
    }
  }
  return []
}

export type ProbeOutcome = {
  modelsOk: boolean
  modelCount: number
  /** 带档位的模型数 */
  resolved: number
  message: string
}

/**
 * 探测：只发一个 GET /v1/models（零 token）。
 * 拿到响应里写了档位的模型就存原样枚举，没写的直接标成不支持，不再额外发请求去试。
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
    const response = await fetch(`${base}/v1/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal,
    })
    if (response.ok) {
      payload = await response.json().catch(() => null)
      const data = (payload as { data?: unknown[] } | null)?.data
      modelCount = Array.isArray(data) ? data.length : 0
      modelsOk = true
    }
  } catch {
    modelsOk = false
  }

  if (!modelsOk) {
    return { modelsOk: false, modelCount: 0, resolved: 0, message: '地址或密钥不通' }
  }

  let resolved = 0
  for (const model of models.slice(0, 30)) {
    const remote = extractRemoteLevels(payload, model)
    if (remote.length > 0) {
      saveProbe(origin, model, { values: remote, source: 'remote' })
      resolved += 1
    } else {
      saveProbe(origin, model, { values: [], source: 'none' })
    }
  }

  return {
    modelsOk,
    modelCount,
    resolved,
    message:
      resolved > 0 ? `已取到 ${resolved} 个模型的档位` : '该接口不返回档位，思考按钮将置灰',
  }
}

/** 当前模型是否无档位（按钮置灰） */
export const thinkingUnsupported = (origin: string, model: string): boolean =>
  resolveThinking(origin, model).source === 'none'

/** 当前模型的档位列表（含关闭） */
export const availableLevels = (origin: string, model: string): string[] =>
  levelList(resolveThinking(origin, model))

/** 组装本次请求的思考字段；存下的档位在新接口不存在时退回关闭 */
export const currentThinkingFields = (
  value: string,
  model: string,
  origin: string
): Record<string, unknown> => {
  const probe = resolveThinking(origin, model)
  if (probe.source === 'none') {
    return {}
  }
  const safe = levelList(probe).includes(value) ? value : THINKING_OFF
  return thinkingFields(safe, probe)
}
