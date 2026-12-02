import { ApiError } from './errors.js'
import { readMessageEvent } from './parseEvent.js'
import { fetchModelsPayload, getApiOrigin, requestWithCorsFallback } from './provider.js'
import { readServerSentEvents } from './sse.js'
import { useSettings } from '../settings.js'
import type {
  ApiErrorBody,
  CreateMessageRequest,
  FileObject,
  FilePurpose,
  MessageStreamEvent,
} from './types.js'

export { ApiError, type ApiErrorKind } from './errors.js'

/** 默认编译期 API 地址（兜底），实际优先读取运行时设置的 apiOrigin */
export const API_ORIGIN = __API_ORIGIN__
const anthropicBaseUrl = () => `${getApiOrigin()}/anthropic/v1`
/** 引用 Files API 上传的图片、调用 Anthropic 兼容 Files API 时必须携带 */
const FILES_BETA = 'files-api-2025-04-14'

const isErrorBody = (value: unknown): value is ApiErrorBody =>
  typeof value === 'object' &&
  value !== null &&
  'error' in value &&
  typeof (value as ApiErrorBody).error?.message === 'string'

const readErrorResponse = async (
  response: Response,
  kind: 'http' | 'protocol' = 'http',
  fallback = response.statusText
): Promise<ApiError> => {
  const text = await response.text().catch(() => '')
  let message = text || fallback
  try {
    const body: unknown = JSON.parse(text)
    if (isErrorBody(body)) {
      message = body.error.message
    }
  } catch {
    // 非 JSON 响应体直接展示原文
  }
  return new ApiError(kind, message, response.status)
}

export const request = async (url: string, init: RequestInit): Promise<Response> => {
  const response = await requestWithCorsFallback(url, init)
  if (!response.ok) {
    throw await readErrorResponse(response)
  }
  return response
}

const anthropicHeaders = (apiKey: string, beta: boolean): Record<string, string> => ({
  // DeepSeek 兼容接口的鉴权方式，也可使用 Authorization: Bearer。
  'x-api-key': apiKey,
  // Files API 和通过 file_id 引用图片时必传；纯文本聊天无需携带。
  ...(beta ? { 'anthropic-beta': FILES_BETA } : {}),
})

/** 用 GET /v1/models（或 /models）校验 API Key（不产生费用）；顺手记下服务端声明的窗口大小 */
export const verifyApiKey = async (
  apiKey: string,
  signal?: AbortSignal,
  originOverride?: string
): Promise<void> => {
  await fetchModelsPayload(apiKey, originOverride ?? getApiOrigin(), signal)
}

/**
 * 上传附件到 Files API（不设过期时间，会话里的历史附件一直可用）：
 * - OpenAI 格式走 POST /files（Bearer 鉴权）；
 * - Anthropic 格式走 POST /anthropic/v1/files（x-api-key + files-api beta 头）。
 * purpose 为 null 时不传该字段（图片）；purpose 必须排在 file 之前。
 */
export const uploadFile = async (
  apiKey: string,
  file: File,
  purpose: FilePurpose | null,
  signal?: AbortSignal
): Promise<FileObject> => {
  const form = new FormData()
  if (purpose) {
    form.append('purpose', purpose)
  }
  form.append('file', file)
  const useOpenAIFiles = useSettings.getState().apiFormat === 'openai'
  const url = useOpenAIFiles ? `${getApiOrigin()}/files` : `${anthropicBaseUrl()}/files`
  const headers: Record<string, string> = useOpenAIFiles
    ? apiKey
      ? { Authorization: `Bearer ${apiKey}` }
      : {}
    : anthropicHeaders(apiKey, true)
  const response = await request(url, {
    method: 'POST',
    headers,
    body: form,
    signal,
  })
  return (await response.json()) as FileObject
}

/** DELETE /files/{file_id} 或 /anthropic/v1/files/{file_id} */
export const deleteFile = async (apiKey: string, fileId: string): Promise<void> => {
  const useOpenAIFiles = useSettings.getState().apiFormat === 'openai'
  const encoded = encodeURIComponent(fileId)
  const url = useOpenAIFiles
    ? `${getApiOrigin()}/files/${encoded}`
    : `${anthropicBaseUrl()}/files/${encoded}`
  const headers: Record<string, string> = useOpenAIFiles
    ? apiKey
      ? { Authorization: `Bearer ${apiKey}` }
      : {}
    : anthropicHeaders(apiKey, true)
  await request(url, {
    method: 'DELETE',
    headers,
  })
}

const hasFile = (body: CreateMessageRequest) =>
  body.messages.some(
    (message) =>
      typeof message.content !== 'string' &&
      message.content.some((block) => block.type === 'image' || block.type === 'document')
  )

/**
 * 非流式补全：压缩历史摘要等短请求用。与聊天同一端点同一鉴权，stream:false 返回完整 message。
 * 失败抛 ApiError，由调用方决定降级行为。
 */
export const completeMessage = async (
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): Promise<string> => {
  const response = await request(`${anthropicBaseUrl()}/messages`, {
    method: 'POST',
    headers: {
      ...anthropicHeaders(apiKey, false),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ...body, stream: false }),
    signal,
  })
  const payload: unknown = await response.json().catch(() => null)
  if (
    typeof payload !== 'object' ||
    payload === null ||
    !Array.isArray((payload as { content?: unknown }).content)
  ) {
    throw new ApiError('protocol', '')
  }
  return (payload as { content: { type: string; text?: string }[] }).content
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
    .trim()
}

/**
 * POST /anthropic/v1/messages（stream: true），逐个产出流式事件，收到 message_stop 时结束。
 * ping、保活注释与无法解析的内容不产出；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamMessage(
  apiKey: string,
  body: CreateMessageRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const response = await request(`${anthropicBaseUrl()}/messages`, {
    method: 'POST',
    headers: {
      ...anthropicHeaders(apiKey, hasFile(body)),
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  })
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw await readErrorResponse(response, 'protocol', '')
  }
  for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      if (eventName !== 'error') {
        continue
      }
    }
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
    }
    if (eventName === 'error') {
      throw new ApiError('stream', data)
    }
    const event = readMessageEvent(payload)
    if (!event) {
      continue
    }
    yield event
    if (event.type === 'message_stop') {
      return
    }
  }
  // 服务端没有提供错误内容时保持为空，不推测断流原因。
  throw new ApiError('interrupted', '')
}
