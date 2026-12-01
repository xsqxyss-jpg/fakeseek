import { requestWithCorsFallback } from '../api/provider.js'
import type { OpenAIToolDefinition } from '../api/types.js'
import { DEFAULT_API_ORIGIN, normalizeApiOrigin, useSettings } from '../settings.js'

export type SearchSnippet = {
  title: string
  url: string
  snippet: string
  siteName: string | null
  publishedAt: string | null
}

const MAX_SNIPPET_CHARS = 600
const MAX_RESULTS = 6

const clipSnippet = (text: string) =>
  text.length > MAX_SNIPPET_CHARS ? `${text.slice(0, MAX_SNIPPET_CHARS)}…` : text

const hostNameOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || null
  } catch {
    return null
  }
}

/**
 * 判断当前是否具备可用的 DeepSeek 独立联网搜索配置：
 * - 需开启 DeepSeek 搜索（searchProvider !== 'none'）；
 * - 且已填「搜索专用 Key」，或主接口本身就是 DeepSeek / 本地测试服且已填主 API Key。
 * 其他情况（如第三方接口未填专用搜索 Key）默认不生效，绝不拿第三方 Key 敲 DeepSeek 搜索接口。
 */
export const isDeepSeekSearchConfigured = (): boolean => {
  const { searchProvider, searchApiKey, apiOrigin, apiKey } = useSettings.getState()
  if (searchProvider === 'none') {
    return false
  }
  if (searchApiKey?.trim()) {
    return true
  }
  const origin = normalizeApiOrigin(apiOrigin)
  return origin.includes('deepseek') && Boolean(apiKey?.trim())
}

/**
 * 独立联网搜索（③）：只使用 DeepSeek Search API，App 自己发一次小请求拿回摘要喂给主模型，
 * 不走扩展模式（不撞 32K 限制），Key 完全由用户自填。
 */
export const runWebSearch = async (
  query: string,
  signal?: AbortSignal
): Promise<{ ok: true; results: SearchSnippet[] } | { ok: false; error: string }> => {
  const { searchProvider, searchApiKey, apiOrigin, apiKey } = useSettings.getState()
  const q = query.trim()
  if (!q) {
    return { ok: false, error: '搜索关键词为空' }
  }
  if (searchProvider === 'none' || !isDeepSeekSearchConfigured()) {
    return { ok: false, error: '未配置 DeepSeek 搜索 API，联网搜索默认不生效' }
  }
  const origin = normalizeApiOrigin(apiOrigin)
  const isLocalOrDeepseek =
    origin.includes('deepseek') ||
    origin.includes('127.0.0.1') ||
    origin.includes('localhost')
  const key = searchApiKey?.trim() || (isLocalOrDeepseek ? (apiKey?.trim() ?? '') : '')
  if (!key) {
    return { ok: false, error: '缺少 DeepSeek 搜索 API Key，请在设置中填写' }
  }

  try {
    const searchBase = isLocalOrDeepseek ? origin : DEFAULT_API_ORIGIN
    const response = await requestWithCorsFallback(`${searchBase}/v1/tools/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ query: q, count: MAX_RESULTS }),
      signal,
    })
    if (!response.ok) {
      const msg = await response.text().catch(() => response.statusText)
      return { ok: false, error: `DeepSeek 搜索失败 (${response.status}): ${msg.slice(0, 200)}` }
    }
    const payload = (await response.json().catch(() => null)) as Record<string, unknown> | null
    const rawList = Array.isArray(payload?.results)
      ? payload.results
      : Array.isArray(payload?.data)
        ? payload.data
        : []
    const results = rawList
      .slice(0, MAX_RESULTS)
      .map((item): SearchSnippet | null => {
        if (!item || typeof item !== 'object') return null
        const r = item as Record<string, unknown>
        const url = typeof r.url === 'string' ? r.url : ''
        if (!url) return null
        return {
          title: typeof r.title === 'string' && r.title ? r.title : url,
          url,
          snippet: clipSnippet(
            typeof r.summary === 'string'
              ? r.summary
              : typeof r.snippet === 'string'
                ? r.snippet
                : typeof r.content === 'string'
                  ? r.content
                  : ''
          ),
          siteName: typeof r.site_name === 'string' ? r.site_name : hostNameOf(url),
          publishedAt: typeof r.published_at === 'string' ? r.published_at : null,
        }
      })
      .filter((x): x is SearchSnippet => x !== null)
    return { ok: true, results }
  } catch (error) {
    if (signal?.aborted) {
      throw error
    }
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export const WEB_SEARCH_TOOL: OpenAIToolDefinition = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      '联网搜索最新网页摘要。当问题涉及实时新闻、近期事件、具体事实核查或日期时调用；无需搜索的常识问题直接回答即可。',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: '简洁精准的搜索关键词',
        },
      },
      required: ['query'],
    },
  },
}
