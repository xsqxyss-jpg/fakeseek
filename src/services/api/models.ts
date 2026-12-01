import { create } from 'zustand'
import { setModel, useSettings } from '../settings.js'
import { fetchModelsPayload, getApiOrigin } from './provider.js'
import { absorbThinkingFromModels } from './thinking.js'


/**
 * 模型清单：GET /models（不产生费用，与 Key 校验同一端点）。
 * 缓存 7 天，避免每次开面板都请求；失败或无 Key 时回落到内置两项。
 */
export type ModelOption = {
  id: string
  /** 展示名；接口没给就用人读化的 id */
  label: string
  /** 是否是内置兜底项（列表来自缓存/内置时用于提示） */
  builtin?: boolean
}

const CACHE_KEY = 'chat-demo:models-cache'
const CACHE_TTL = 7 * 24 * 3600 * 1000

/** 内置兜底：接口不可用时仍能选（id 与 anthropic 端点一致） */
export const BUILTIN_MODELS: ModelOption[] = [
  { id: 'deepseek-flash', label: 'DeepSeek Flash（快）', builtin: true },
  { id: 'deepseek-v4-pro', label: 'DeepSeek Pro（强）', builtin: true },
]

const humanize = (id: string) =>
  id
    .replace(/^deepseek-/, 'DeepSeek ')
    .replace(/-/g, ' ')
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())

type Cached = { at: number; origin?: string; models: ModelOption[] }

const readCache = (): Cached | null => {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) {
      return null
    }
    const parsed = JSON.parse(raw) as Cached
    if (!Array.isArray(parsed?.models) || typeof parsed?.at !== 'number') {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

const writeCache = (origin: string, models: ModelOption[]) => {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), origin, models }))
  } catch {
    // 存不下就只在本次运行内生效
  }
}

/** 已缓存的模型（可能为空，调用方需回落） */
export const cachedModels = (): ModelOption[] => {
  const cache = readCache()
  const origin = getApiOrigin()
  if (cache && cache.origin && cache.origin !== origin) {
    return []
  }
  return cache && Date.now() - cache.at < CACHE_TTL ? cache.models : []
}

/** 拉取模型清单；force 时忽略缓存。失败抛错由调用方回落。 */
export const fetchModels = async (
  apiKey: string,
  force = false,
  originOverride?: string
): Promise<ModelOption[]> => {
  const origin = getApiOrigin(originOverride)
  if (!force) {
    const cached = cachedModels()
    if (cached.length > 0) {
      return cached
    }
  }
  const payload = await fetchModelsPayload(apiKey, origin)
  absorbThinkingFromModels(origin, payload)
  const data =
    typeof payload === 'object' && payload !== null && Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data as unknown[])
      : []
  const models: ModelOption[] = []
  for (const item of data) {
    if (typeof item !== 'object' || item === null) {
      continue
    }
    const id = (item as { id?: unknown }).id
    if (typeof id !== 'string' || !id) {
      continue
    }
    models.push({ id, label: humanize(id) })
  }
  if (models.length > 0) {
    writeCache(origin, models)
  }
  return models
}

const initialCached = cachedModels()

export const useModelList = create<{
  models: ModelOption[]
  loading: boolean
  origin: string
}>(() => ({
  models: initialCached.length > 0 ? initialCached : BUILTIN_MODELS,
  loading: false,
  origin: getApiOrigin(),
}))

/** 热加载当前配置渠道的模型列表；若当前选中模型不在新列表中，自动切换到首项 */
export const refreshModels = async (
  apiKey?: string | null,
  force = false,
  originOverride?: string
): Promise<ModelOption[]> => {
  const state = useSettings.getState()
  const key = apiKey ?? state.apiKey
  const origin = getApiOrigin(originOverride ?? state.apiOrigin)
  if (!key) {
    useModelList.setState({ models: BUILTIN_MODELS, loading: false, origin })
    return BUILTIN_MODELS
  }
  useModelList.setState({ loading: true, origin })
  try {
    const list = await fetchModels(key, force, origin)
    const next = list.length > 0 ? list : BUILTIN_MODELS
    useModelList.setState({ models: next, loading: false, origin })
    const currentModel = useSettings.getState().model
    if (list.length > 0 && !list.some((item) => item.id === currentModel)) {
      setModel(list[0].id)
    }
    return next
  } catch {
    const fallback = cachedModels()
    const next = fallback.length > 0 ? fallback : BUILTIN_MODELS
    useModelList.setState({ models: next, loading: false, origin })
    return next
  }
}
