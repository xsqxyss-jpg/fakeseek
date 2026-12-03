import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { ApiError } from './errors.js'
import { absorbModelsPayload } from './modelLimits.js'
import { readServerSentEvents } from './sse.js'
import type {
  MessageStreamEvent,
  MessageUsage,
  OpenAIChatRequest,
  OpenAIToolCall,
  StopReason,
} from './types.js'
import { normalizeApiOrigin, useSettings } from '../settings.js'

export const getApiOrigin = (override?: string): string =>
  normalizeApiOrigin(override ?? useSettings.getState().apiOrigin)

const headersToRecord = (headers?: HeadersInit): Record<string, string> => {
  if (!headers) {
    return {}
  }
  if (headers instanceof Headers) {
    const out: Record<string, string> = {}
    headers.forEach((v, k) => {
      out[k] = v
    })
    return out
  }
  if (Array.isArray(headers)) {
    return Object.fromEntries(headers)
  }
  return { ...headers }
}

/**
 * 优先走浏览器原生 fetch（支持流式 SSE 打字机效果）；
 * 若在 Capacitor 安卓原生环境遇到 CORS/网络拦截，自动降级走 CapacitorHttp 原生层绕过跨域。
 */
export const requestWithCorsFallback = async (
  url: string,
  init: RequestInit
): Promise<Response> => {
  try {
    const response = await fetch(url, init)
    return response
  } catch (error) {
    if (init.signal?.aborted) {
      throw error
    }
    if (Capacitor.isNativePlatform()) {
      const headers = headersToRecord(init.headers)
      const method = (init.method ?? 'GET').toUpperCase()
      const data = typeof init.body === 'string' ? init.body : undefined
      const res = await CapacitorHttp.request({
        url,
        method,
        headers,
        data,
        responseType: 'text',
      })
      if (init.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      const bodyText =
        typeof res.data === 'string' ? res.data : res.data != null ? JSON.stringify(res.data) : ''
      const responseHeaders = new Headers()
      for (const [k, v] of Object.entries(res.headers ?? {})) {
        if (typeof v === 'string') {
          responseHeaders.set(k, v)
        }
      }
      return new Response(bodyText, {
        status: res.status,
        headers: responseHeaders,
      })
    }
    throw new ApiError('network', error instanceof Error ? error.message : String(error))
  }
}

const mapFinishReason = (reason: unknown): StopReason => {
  switch (reason) {
    case 'length':
      return 'max_tokens'
    case 'tool_calls':
    case 'function_call':
      return 'tool_use'
    case 'content_filter':
      // 过滤单独记，不当成安全拒绝：否则整段思考/正文会在 settleReply 被清空
      return 'content_filter'
    default:
      return 'end_turn'
  }
}

const toMessageUsage = (raw: unknown): MessageUsage | undefined => {
  if (!raw || typeof raw !== 'object') {
    return undefined
  }
  const u = raw as Record<string, unknown>
  const prompt = typeof u.prompt_tokens === 'number' ? u.prompt_tokens : 0
  const completion = typeof u.completion_tokens === 'number' ? u.completion_tokens : 0
  const details =
    u.prompt_tokens_details && typeof u.prompt_tokens_details === 'object'
      ? (u.prompt_tokens_details as Record<string, unknown>)
      : null
  const cached =
    typeof u.prompt_cache_hit_tokens === 'number'
      ? u.prompt_cache_hit_tokens
      : typeof details?.cached_tokens === 'number'
        ? details.cached_tokens
        : 0
  return {
    input_tokens: Math.max(0, prompt - cached),
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
    output_tokens: completion,
  }
}

export type OpenAIStreamOutput =
  | { type: 'event'; event: MessageStreamEvent }
  | {
      type: 'turn_end'
      text: string
      thinking: string
      toolCalls: OpenAIToolCall[]
      stopReason: StopReason
    }

const readApiErrorMessage = async (response: Response): Promise<string> => {
  const text = await response.text().catch(() => '')
  if (!text) {
    return response.statusText || `HTTP ${response.status}`
  }
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string }; message?: string }
    if (typeof parsed?.error?.message === 'string') {
      return parsed.error.message
    }
    if (typeof parsed?.message === 'string') {
      return parsed.message
    }
  } catch {
    // 非 JSON 保持原文
  }
  return text
}

/**
 * 统一 OpenAI 兼容流式聊天请求：
 * - 支持实时 SSE（逐 token 输出正文、reasoning_content 思考与流式 tool_calls）；
 * - 当遇到 CORS 回退 CapacitorHttp 返回整包 JSON 时，也能无缝转成统一事件流。
 */
export async function* streamOpenAIChat(
  apiKey: string,
  origin: string,
  body: OpenAIChatRequest,
  signal: AbortSignal
): AsyncGenerator<OpenAIStreamOutput> {
  const base = normalizeApiOrigin(origin)
  const url = `${base}/v1/chat/completions`
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
  }

  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...body, stream: true }),
      signal,
    })
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    if (!Capacitor.isNativePlatform()) {
      throw new ApiError('network', error instanceof Error ? error.message : String(error))
    }
    // Capacitor 原生降级：CapacitorHttp 不支持 SSE 增量流，自动改非流式整包返回绕开 CORS
    response = await requestWithCorsFallback(url, {
      method: 'POST',
      headers: { ...headers, Accept: 'application/json' },
      body: JSON.stringify({ ...body, stream: false }),
      signal,
    })
  }

  if (!response.ok) {
    throw new ApiError('http', await readApiErrorMessage(response), response.status)
  }

  const contentType = (response.headers.get('Content-Type') ?? '').toLowerCase()
  const isSse = contentType.includes('text/event-stream') && !!response.body

  let blockIndex = 0
  let thinkingBlockIndex: number | null = null
  let textBlockIndex: number | null = null
  let textAcc = ''
  let thinkingAcc = ''
  let stopReason: StopReason = 'end_turn'
  let latestUsage: MessageUsage | undefined
  const toolMap = new Map<number, OpenAIToolCall>()

  if (!isSse) {
    // 非流式 JSON 兼容分支（含 CapacitorHttp 降级）
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null
    if (!payload || !Array.isArray(payload.choices) || payload.choices.length === 0) {
      throw new ApiError('protocol', 'Invalid OpenAI response payload')
    }
    const choice = payload.choices[0] as Record<string, unknown>
    const msg = (choice.message ?? {}) as Record<string, unknown>
    const usage = toMessageUsage(payload.usage)
    yield {
      type: 'event',
      event: {
        type: 'message_start',
        message: { id: String(payload.id ?? 'msg'), model: body.model, usage },
      },
    }
    const reasoning =
      typeof msg.reasoning_content === 'string'
        ? msg.reasoning_content
        : typeof msg.reasoning === 'string'
          ? msg.reasoning
          : ''
    if (reasoning) {
      thinkingAcc = reasoning
      yield {
        type: 'event',
        event: {
          type: 'content_block_start',
          index: blockIndex,
          content_block: { type: 'thinking', thinking: reasoning, signature: '' },
        },
      }
      yield { type: 'event', event: { type: 'content_block_stop', index: blockIndex } }
      blockIndex += 1
    }
    const content = typeof msg.content === 'string' ? msg.content : ''
    if (content) {
      textAcc = content
      yield {
        type: 'event',
        event: {
          type: 'content_block_start',
          index: blockIndex,
          content_block: { type: 'text', text: content },
        },
      }
      yield { type: 'event', event: { type: 'content_block_stop', index: blockIndex } }
      blockIndex += 1
    }
    const rawToolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : []
    rawToolCalls.forEach((tc, idx) => {
      if (tc && typeof tc === 'object') {
        const call = tc as Record<string, unknown>
        const fn = (call.function ?? {}) as Record<string, unknown>
        toolMap.set(idx, {
          id: typeof call.id === 'string' ? call.id : `call_${idx}`,
          type: 'function',
          function: {
            name: typeof fn.name === 'string' ? fn.name : '',
            arguments: typeof fn.arguments === 'string' ? fn.arguments : '{}',
          },
        })
      }
    })
    stopReason = mapFinishReason(choice.finish_reason)
    if (toolMap.size > 0) {
      stopReason = 'tool_use'
    }
    yield {
      type: 'event',
      event: {
        type: 'message_delta',
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage,
      },
    }
    yield { type: 'event', event: { type: 'message_stop' } }
    yield {
      type: 'turn_end',
      text: textAcc,
      thinking: thinkingAcc,
      toolCalls: [...toolMap.values()],
      stopReason,
    }
    return
  }

  const bodyStream = response.body
  if (!bodyStream) {
    throw new ApiError('protocol', 'Missing response stream body')
  }

  let started = false
  for await (const { data } of readServerSentEvents(bodyStream, signal)) {
    const trimmed = data.trim()
    if (!trimmed) {
      continue
    }
    if (trimmed === '[DONE]') {
      break
    }
    let chunk: Record<string, unknown>
    try {
      chunk = JSON.parse(trimmed) as Record<string, unknown>
    } catch {
      continue
    }
    if (chunk.error && typeof chunk.error === 'object') {
      const errObj = chunk.error as { message?: unknown }
      throw new ApiError('stream', typeof errObj.message === 'string' ? errObj.message : trimmed)
    }
    if (chunk.usage) {
      latestUsage = toMessageUsage(chunk.usage)
    }
    if (!started) {
      started = true
      yield {
        type: 'event',
        event: {
          type: 'message_start',
          message: {
            id: typeof chunk.id === 'string' ? chunk.id : 'msg',
            model: typeof chunk.model === 'string' ? chunk.model : body.model,
            usage: latestUsage,
          },
        },
      }
    }
    const choices = Array.isArray(chunk.choices) ? chunk.choices : []
    const choice = choices[0] as Record<string, unknown> | undefined
    if (!choice) {
      continue
    }
    if (choice.finish_reason) {
      stopReason = mapFinishReason(choice.finish_reason)
    }
    const delta = (choice.delta ?? {}) as Record<string, unknown>
    const reasoningPiece =
      typeof delta.reasoning_content === 'string'
        ? delta.reasoning_content
        : typeof delta.reasoning === 'string'
          ? delta.reasoning
          : ''
    if (reasoningPiece) {
      if (thinkingBlockIndex === null) {
        thinkingBlockIndex = blockIndex
        blockIndex += 1
        yield {
          type: 'event',
          event: {
            type: 'content_block_start',
            index: thinkingBlockIndex,
            content_block: { type: 'thinking', thinking: '', signature: '' },
          },
        }
      }
      thinkingAcc += reasoningPiece
      yield {
        type: 'event',
        event: {
          type: 'content_block_delta',
          index: thinkingBlockIndex,
          delta: { type: 'thinking_delta', thinking: reasoningPiece },
        },
      }
    }

    const contentPiece = typeof delta.content === 'string' ? delta.content : ''
    if (contentPiece) {
      if (thinkingBlockIndex !== null) {
        yield { type: 'event', event: { type: 'content_block_stop', index: thinkingBlockIndex } }
        thinkingBlockIndex = null
      }
      if (textBlockIndex === null) {
        textBlockIndex = blockIndex
        blockIndex += 1
        yield {
          type: 'event',
          event: {
            type: 'content_block_start',
            index: textBlockIndex,
            content_block: { type: 'text', text: '' },
          },
        }
      }
      textAcc += contentPiece
      yield {
        type: 'event',
        event: {
          type: 'content_block_delta',
          index: textBlockIndex,
          delta: { type: 'text_delta', text: contentPiece },
        },
      }
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const item of delta.tool_calls) {
        if (!item || typeof item !== 'object') {
          continue
        }
        const tc = item as Record<string, unknown>
        const idx = typeof tc.index === 'number' ? tc.index : 0
        const existing = toolMap.get(idx) ?? {
          id: typeof tc.id === 'string' ? tc.id : `call_${idx}_${Date.now().toString(36)}`,
          type: 'function' as const,
          function: { name: '', arguments: '' },
        }
        if (typeof tc.id === 'string' && tc.id) {
          existing.id = tc.id
        }
        const fn = (tc.function ?? {}) as Record<string, unknown>
        if (typeof fn.name === 'string' && fn.name) {
          existing.function.name += fn.name
        }
        if (typeof fn.arguments === 'string' && fn.arguments) {
          existing.function.arguments += fn.arguments
        }
        toolMap.set(idx, existing)
      }
    }
  }

  if (!started) {
    throw new ApiError('interrupted', '')
  }

  if (thinkingBlockIndex !== null) {
    yield { type: 'event', event: { type: 'content_block_stop', index: thinkingBlockIndex } }
  }
  if (textBlockIndex !== null) {
    yield { type: 'event', event: { type: 'content_block_stop', index: textBlockIndex } }
  }
  const toolCalls = [...toolMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, call]) => call)
  if (toolCalls.length > 0) {
    stopReason = 'tool_use'
  }
  yield {
    type: 'event',
    event: {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: latestUsage,
    },
  }
  yield { type: 'event', event: { type: 'message_stop' } }
  yield {
    type: 'turn_end',
    text: textAcc,
    thinking: thinkingAcc,
    toolCalls,
    stopReason,
  }
}

export const completeOpenAIMessage = async (
  apiKey: string,
  origin: string,
  body: OpenAIChatRequest,
  signal: AbortSignal
): Promise<string> => {
  const base = normalizeApiOrigin(origin)
  const response = await requestWithCorsFallback(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({ ...body, stream: false }),
    signal,
  })
  if (!response.ok) {
    throw new ApiError('http', await readApiErrorMessage(response), response.status)
  }
  const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null
  const choices = payload && Array.isArray(payload.choices) ? payload.choices : []
  const msg = (choices[0] as { message?: { content?: unknown } } | undefined)?.message
  return typeof msg?.content === 'string' ? msg.content.trim() : ''
}

/** 通用 /models 查询（优先试 /v1/models，兼容 DeepSeek 根目录 /models） */
export const fetchModelsPayload = async (
  apiKey: string,
  origin: string,
  signal?: AbortSignal
): Promise<unknown> => {
  const base = normalizeApiOrigin(origin)
  const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
  let response = await requestWithCorsFallback(`${base}/v1/models`, {
    method: 'GET',
    headers,
    signal,
  })
  if (!response.ok && response.status === 404) {
    response = await requestWithCorsFallback(`${base}/models`, {
      method: 'GET',
      headers,
      signal,
    })
  }
  if (!response.ok) {
    throw new ApiError('http', await readApiErrorMessage(response), response.status)
  }
  const payload = await response.json().catch(() => null)
  absorbModelsPayload(payload)
  return payload
}
