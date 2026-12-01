/**
 * 思考档位（多接口适配）
 *
 * 问题：不同 OpenAI 兼容端点表达「思考强度」的字段名各不相同，
 * 猜错就是 400；什么都不发则上游自己默认开思考，用户关不掉。
 *
 * 所以这里做三件事：
 * 1) 定义统一档位（off / low / medium / high / max）；
 * 2) 按「风格」把档位翻译成该家认识的字段（探测出来的最强证据）；
 * 3) 没有探测结果时按模型名关键词推断风格 + 档位可用范围。
 *
 * 探测结果存 localStorage，换模型/换接口立刻重读，这就是热加载。
 */

import { normalizeApiOrigin, useSettings } from '../settings.js'

/** 统一档位 */
export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high' | 'max'

/** 思考字段的表达风格 */
export type ThinkingStyle =
  /** reasoning_effort: 'low' | 'medium' | 'high'（OpenAI o 系 / gpt-5 系与多数中转） */
  | 'effort'
  /** thinking: { type: 'enabled' | 'disabled', budget_tokens } （Anthropic / DeepSeek anthropic） */
  | 'thinking'
  /** enable_thinking: boolean（Qwen / 硅基流动 / 部分国内中转） */
  | 'enable'
  /** 探测确认写了就 400，只能裸发 */
  | 'none'

/** 某模型探测出的能力 */
export type ThinkingProbe = {
  style: ThinkingStyle
  /** 该家认的档位；off 一定在里面（除了 style==='none'） */
  levels: ThinkingLevel[]
  /** 探测时间戳 */
  at: number
  /** 探测来源：probe=实测，guess=按模型名推断 */
  source: 'probe' | 'guess'
}

export const ALL_LEVELS: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'max']

/** 档位显示名与颜色（关闭保持灰色，其余按强度递进） */
export const LEVEL_META: Record<ThinkingLevel, { label: string; color: string }> = {
  off: { label: '关闭', color: '#8b8f96' },
  low: { label: '低', color: '#4a8dff' },
  medium: { label: '中', color: '#9a62ff' },
  high: { label: '高', color: '#ff8a3d' },
  max: { label: '最高', color: '#ff4d5e' },
}

const PROBE_KEY = 'chat-demo:thinking-probe'

/** 读全部探测结果 */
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

/** 探测结果的缓存键：同一个模型在不同接口上能力可能不同 */
const probeKey = (origin: string, model: string) => `${origin}::${model}`

/** 写一条探测结果 */
export const saveProbe = (origin: string, model: string, probe: Omit<ThinkingProbe, 'at'>) => {
  const all = readProbes()
  all[probeKey(normalizeApiOrigin(origin), model)] = { ...probe, at: Date.now() }
  writeProbes(all)
}

/** 读某模型的能力：优先实测结果，其次按模型名推断 */
export const resolveThinking = (origin: string, model: string): ThinkingProbe => {
  const hit = readProbes()[probeKey(normalizeApiOrigin(origin), model)]
  if (hit) {
    return hit
  }
  return guessThinking(model)
}

/**
 * 按模型名推断风格与可用档位。
 * 关键词取自常见厂商命名；推断结果的 source 标 guess，探测成功后会覆盖。
 */
export const guessThinking = (model: string): ThinkingProbe => {
  const id = model.toLowerCase()
  const has = (...words: string[]) => words.some((word) => id.includes(word))

  // DeepSeek：官方 anthropic 用 thinking.type，openai 端点也吃 thinking.type
  if (has('deepseek', 'reasoner')) {
    return { style: 'thinking', levels: has('reasoner') ? ALL_LEVELS : ['off'], at: 0, source: 'guess' }
  }
  // OpenAI o 系 / gpt-5 系：reasoning_effort
  if (has('o1', 'o3', 'o4', 'gpt-5', 'gpt5')) {
    return { style: 'effort', levels: ALL_LEVELS, at: 0, source: 'guess' }
  }
  // Anthropic 系：thinking.budget_tokens
  if (has('claude', 'anthropic')) {
    return { style: 'thinking', levels: ALL_LEVELS, at: 0, source: 'guess' }
  }
  // Qwen / 通义 / 硅基流动：enable_thinking
  if (has('qwen', 'qwq', 'glm-z', 'z1', 'thinking')) {
    return { style: 'enable', levels: ['off', 'low', 'medium', 'high'], at: 0, source: 'guess' }
  }
  // 未识别：只允许关闭，避免上游默认开思考又关不掉
  return { style: 'effort', levels: ['off'], at: 0, source: 'guess' }
}

/** 档位 → 思考预算（tokens），Anthropic 风格的 budget_tokens 用它 */
const levelBudget = (level: ThinkingLevel): number => {
  switch (level) {
    case 'low':
      return 1024
    case 'medium':
      return 4096
    case 'high':
      return 16384
    case 'max':
      return 32768
    default:
      return 0
  }
}

/**
 * 把档位翻译成请求体字段。
 * 返回空对象 = 这个档位在该风格下不额外发字段（off 且风格不支持关闭时）。
 */
export const thinkingFields = (
  level: ThinkingLevel,
  probe: ThinkingProbe
): Record<string, unknown> => {
  const style = probe.style
  if (style === 'none') {
    return {}
  }
  if (style === 'thinking') {
    if (level === 'off') {
      return { thinking: { type: 'disabled' } }
    }
    return {
      thinking: { type: 'enabled', budget_tokens: levelBudget(level) },
    }
  }
  if (style === 'enable') {
    if (level === 'off') {
      return { enable_thinking: false }
    }
    return { enable_thinking: true }
  }
  // effort 风格
  if (level === 'off') {
    // OpenAI 官方没有「关闭」字段，只能不发；中转站普遍认 reasoning_effort: 'none'
    return { reasoning_effort: 'none' }
  }
  return { reasoning_effort: level === 'max' ? 'high' : level }
}

/** 探测时依次尝试的写法（顺序＝最可能先成功的放前面） */
const STYLE_ORDER: ThinkingStyle[] = ['effort', 'thinking', 'enable']

type ProbeResult =
  | { ok: true; style: ThinkingStyle }
  | { ok: false; reason: string }

const readErrorText = async (response: Response): Promise<string> => {
  const text = await response.text().catch(() => '')
  if (!text) {
    return response.statusText || `HTTP ${response.status}`
  }
  try {
    const json = JSON.parse(text) as { error?: { message?: string } }
    return json.error?.message ?? text.slice(0, 200)
  } catch {
    return text.slice(0, 200)
  }
}

/**
 * 用一条极短的请求验证某种写法能否被接受。
 * max_tokens=1，只为让服务端做完参数校验就收尾，尽量少花额度。
 */
const probeOnce = async (
  origin: string,
  apiKey: string,
  model: string,
  style: ThinkingStyle,
  format: 'openai' | 'anthropic',
  signal?: AbortSignal
): Promise<ProbeResult> => {
  const base = normalizeApiOrigin(origin)
  const fields = thinkingFields('low', { style, levels: ALL_LEVELS, at: 0, source: 'probe' })
  if (format === 'anthropic') {
    // anthropic 端点用 messages 协议
    const url = `${base}/v1/messages`
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
        'anthropic-dangerous-direct-browser-access': 'true',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1,
        messages: [{ role: 'user', content: 'hi' }],
        ...fields,
      }),
      signal,
    })
    if (response.ok) {
      return { ok: true, style }
    }
    return { ok: false, reason: await readErrorText(response) }
  }
  const url = `${base}/v1/chat/completions`
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model,
      max_tokens: 1,
      messages: [{ role: 'user', content: 'hi' }],
      ...fields,
    }),
    signal,
  })
  if (response.ok) {
    return { ok: true, style }
  }
  return { ok: false, reason: await readErrorText(response) }
}

export type ProbeOutcome = {
  /** 模型列表是否拉取成功（地址 + Key 是否正确） */
  modelsOk: boolean
  modelCount: number
  /** 档位探测结果说明 */
  message: string
  /** 探测出可用风格的模型数 */
  resolved: number
}

/**
 * 一次完整探测：
 * 1) GET /v1/models —— 不花 token，验证地址与 Key，拿到模型列表；
 * 2) 对前若干个模型依次试三种思考写法，先成功者为准；
 * 3) 三种都失败 → 记录 style='none'，聊天里的档位按钮对该模型置灰。
 */
export const probeThinkingSupport = async (
  origin: string,
  apiKey: string,
  models: string[],
  format: 'openai' | 'anthropic',
  signal?: AbortSignal
): Promise<ProbeOutcome> => {
  const base = normalizeApiOrigin(origin)

  // 第一步：拉模型列表，验证连通性且零成本
  let modelsOk = false
  let modelCount = 0
  try {
    const url = `${base}/v1/models`
    const response = await fetch(url, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal,
    })
    if (response.ok) {
      const payload = (await response.json().catch(() => null)) as { data?: unknown[] } | null
      modelCount = Array.isArray(payload?.data) ? payload.data.length : 0
      modelsOk = true
    }
  } catch {
    modelsOk = false
  }

  if (!modelsOk) {
    return {
      modelsOk: false,
      modelCount: 0,
      message: '地址或密钥不通，未做档位探测',
      resolved: 0,
    }
  }

  // 第二步：挑前几个模型试档位，控制请求数（最多 3 个模型 × 最多 3 种写法）
  const targets = models.slice(0, 3).filter(Boolean)
  let resolved = 0
  const failures: string[] = []

  for (const model of targets) {
    let done = false
    for (const style of STYLE_ORDER) {
      if (signal?.aborted) {
        return { modelsOk, modelCount, message: '探测已取消', resolved }
      }
      try {
        const result = await probeOnce(origin, apiKey, model, style, format, signal)
        if (result.ok) {
          const levels =
            style === 'effort' || style === 'thinking' ? ALL_LEVELS : (['off', 'low', 'medium', 'high'] as ThinkingLevel[])
          saveProbe(origin, model, { style, levels, source: 'probe' })
          resolved += 1
          done = true
          break
        }
        failures.push(`${model}/${style}: ${result.reason}`)
      } catch (error) {
        failures.push(`${model}/${style}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (!done) {
      // 三写法全被拒：标记为不支持档位，UI 置灰
      saveProbe(origin, model, { style: 'none', levels: ['off'], source: 'probe' })
    }
  }

  if (resolved === 0) {
    return {
      modelsOk,
      modelCount,
      message: failures[0] ? `档位写法均被拒绝：${failures[0]}` : '未取到可探测的模型',
      resolved: 0,
    }
  }
  return {
    modelsOk,
    modelCount,
    message: `已识别 ${resolved} 个模型的思考写法`,
    resolved,
  }
}

/** 某模型在当前接口下可选的档位（聊天按钮用它渲染列表） */
export const availableLevels = (origin: string, model: string): ThinkingLevel[] => {
  const probe = resolveThinking(origin, model)
  return probe.levels
}

/** 当前接口下该模型是否根本无法控制思考（按钮置灰） */
export const thinkingUnsupported = (origin: string, model: string): boolean =>
  resolveThinking(origin, model).style === 'none'

/** 组装当前设置的思考字段（store 发请求时调用） */
export const currentThinkingFields = (level: ThinkingLevel, model: string): Record<string, unknown> => {
  const state = useSettings.getState()
  const probe = resolveThinking(state.apiOrigin, model)
  if (!probe.levels.includes(level)) {
    // 该档位这家不认，退回关闭，避免直接 400
    return thinkingFields('off', probe)
  }
  return thinkingFields(level, probe)
}
