import { create } from 'zustand'
import { createId } from '../../utils/id.js'
import { ApiError, streamMessage } from '../api/client.js'
import { getApiOrigin, streamOpenAIChat } from '../api/provider.js'
import {
  currentAnthropicThinkingFields,
  currentThinkingFields,
  isDeepSeekOfficialOrigin,
  resolveEffectiveLevel,
  resolveThinking,
  THINKING_OFF,
} from '../api/thinking.js'
import {
  dropContextSummary,
  ensureContextSummary,
  resetContextSummaries,
} from './contextSummary.js'
import type {
  ChatModel,
  OpenAIMessageParam,
  OpenAIToolCall,
  OpenAIToolDefinition,
} from '../api/types.js'
import { isDeepSeekSearchConfigured, runWebSearch, WEB_SEARCH_TOOL } from '../search/index.js'
import {
  APPLY_THEME_TOOL,
  applyThemeSnapshot,
  bindThemeWorkshopSession,
  restoreDefaultTheme,
  SWITCH_THEME_VERSION_TOOL,
  switchThemeVersion,
  useThemeStudio,
} from '../../features/theme/apply.js'
import {
  getActiveTemplatePromptGuide,
  LIST_RENDER_TEMPLATES_TOOL,
  SAVE_RENDER_TEMPLATE_TOOL,
  setRegexRules,
  TOGGLE_RENDER_TEMPLATE_TOOL,
  upsertRenderTemplate,
  useRegexHooks,
} from '../markdown/regexHooks.js'
import { CHAT_CONTENT_RENDER_GUIDE } from '../../features/theme/tokens.js'
import { getChatThemeAddendum, getWorkshopSystemPrompt } from '../../features/theme/workshop.js'
import { translate } from '../../i18n/index.js'
import {
  extractFileIds,
  getContextOverflow,
  getFileErrorCode,
  getRejectedImagePath,
  isRetryableApiError,
  type ContextOverflow,
} from '../api/errors.js'
import { cancelUpload, describeUploadError, uploadAttachment, useUploads } from '../attachments.js'
import {
  contextBudgetFor,
  estimateTokens,
  learnContextLimit,
  maxOutputFor,
  readLearnedLimit,
} from '../api/modelLimits.js'
import { showToast } from '../../components/base/toastState.js'
import { DEFAULT_SYSTEM_PROMPT, useSettings } from '../settings.js'
import { recordUsage } from './usage.js'
import { appendBranch, getVisibleMessages, normalizeSession, selectVersion } from './branches.js'
import * as db from './db.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  getDraft,
  prepareDraftMessage,
} from './drafts.js'
import { createLatestReminder } from './latestReminder.js'
import {
  applyEvent,
  canContinueReply,
  fileBlockKey,
  getContextRounds,
  settleReply,
  toOpenAIMessages,
  toRequestMessages,
  type FileBlockLocation,
} from './reply.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type FileAttachment,
  type Message,
  type Session,
  type SessionSummary,
  type UserMessage,
} from './types.js'

/** deepseek-flash 同时支持深度思考与图片输入 */
/** 把一条回复的用量记进本地统计（同 id 去重，重复落盘只补差值）。 */
const recordUsageFromReply = (reply: AssistantMessage) => {
  const usage = reply.usage
  if (!usage) {
    return
  }
  recordUsage(reply.id, {
    input: usage.input_tokens,
    cacheRead: usage.cache_read_input_tokens,
    cacheCreation: usage.cache_creation_input_tokens,
    output: usage.output_tokens,
  })
}

/** 兜底模型：用户没选过时用 flash（与官方演示一致） */
const MODEL: ChatModel = 'deepseek-flash'

/** 当前生效模型：设置里的选择优先，续写/重发沿用消息自身记录。 */
const currentModel = (): ChatModel => useSettings.getState().model ?? MODEL
/** 所有生成请求统一携带的助手身份说明 */
/** 实际发送的系统提示词：用户自定义优先，未设置用中性默认（不冒充官方人设）。 */
const effectiveSystemPrompt = () =>
  useSettings.getState().systemPrompt ?? DEFAULT_SYSTEM_PROMPT
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 服务端判定 file_id 失效后，重新补传并重发的最多次数（不含首次请求） */
const FILE_RETRY_LIMIT = 2
/** 逐个摘掉被拒图片后重发的次数上限；历史图片可能有多张不可用 */
const IMAGE_SKIP_LIMIT = 8
/** 上下文超长后裁剪重发的次数上限；每轮砍掉一半，8 次足以从百万级降到一轮 */
const CONTEXT_TRIM_LIMIT = 8
/** 退避基数，第 n 次重试等待 2^n 倍；连续失败达到上限就放弃，把原始报错展示出来 */
const FILE_RETRY_BASE_DELAY = 1000
/** 单轮客户端工具（搜索 / 换肤）最大往返次数 */
const MAX_TOOL_ROUNDS = 4

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
const titleRequests = new Set<AbortController>()

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 进入创意工坊前所在普通会话，点工坊返回按钮恢复 */
  returnSessionId: string | null
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  returnSessionId: null,
  streaming: {},
}))

const { getState: get, setState: set } = useChatStore

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title &&
  a.kind === b.kind &&
  a.createdAt === b.createdAt &&
  a.updatedAt === b.updatedAt

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

const persist = (sessionId: string) => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    void db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of unsavedSessions) {
      if (!streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
  }
}

/** 按当前开关创建回复：深度思考对应 thinking（按当前模型校验有效性），智能搜索控制 deepseek_web_search。 */
const createReply = (): AssistantMessage => {
  const { thinking, thinkingLevel, apiOrigin, search } = useSettings.getState()
  const model = currentModel()
  const effectiveLevel = resolveEffectiveLevel(apiOrigin, model, thinkingLevel, thinking)
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model,
    thinking: effectiveLevel !== THINKING_OFF,
    search,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理 */
const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) =>
      m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
        ? settleReply(m, 'stopped', session.updatedAt)
        : m
    ),
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 合并导入历史对话：先写入暂存，成功后原子追加到现有记录（同 id 去重，不覆盖本地）。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。返回本次新增的会话数。
 */
export const mergeHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History import is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次导入期间列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let added: number
    let summaries: SessionSummary[]
    try {
      await write()
      added = await db.mergeStaging()
      summaries = await db.loadSessionSummaries()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history import'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    resetContextSummaries()
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    return added
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 导入失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。仅供「删除全部」使用。
 */
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    try {
      await write()
      await db.clearAllHistory()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    resetContextSummaries()
    set({
      ready: true,
      initError: false,
      sessions: [],
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    return 0
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

export const newChat = () => {
  if (!get().importingHistory) {
    set({ activeId: null })
    trimSessionCache()
  }
}

/** 打开或新建「创意工坊」专属会话（1:1 绑定皮肤，不污染普通会话侧栏） */
export const openWorkshopSession = (themeId?: string, createNew = false) => {
  if (get().importingHistory || !get().ready) {
    return
  }
  const { activeId, sessions } = get()
  const currentSession = activeId ? sessions.find((s) => s.id === activeId) : undefined
  if (currentSession?.kind !== 'workshop') {
    set({ returnSessionId: activeId })
  }

  if (createNew) {
    restoreDefaultTheme()
    const now = Date.now()
    const session: Session = {
      id: createId(),
      title: translate('themeNewSkinOption'),
      kind: 'workshop',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
    }
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
    persist(session.id)
    trimSessionCache()
    return
  }

  const studio = useThemeStudio.getState()
  const targetThemeId = themeId ?? studio.activeId
  if (themeId) {
    switchThemeVersion(themeId)
  }
  const targetSnap = useThemeStudio.getState().versions.find((v) => v.id === targetThemeId)
  const boundId = targetSnap?.workshopSessionId
  if (boundId && sessions.some((s) => s.id === boundId && s.kind === 'workshop')) {
    selectSession(boundId)
    return
  }
  if (!themeId) {
    const anyExisting = sessions.find((session) => session.kind === 'workshop')
    if (anyExisting) {
      selectSession(anyExisting.id)
      return
    }
  }

  const now = Date.now()
  const titleSuffix =
    targetSnap && targetSnap.id !== 'default' ? ` · ${targetSnap.name}` : ''
  const session: Session = {
    id: createId(),
    title: `${translate('themeWorkshopTitle')}${titleSuffix}`,
    kind: 'workshop',
    createdAt: now,
    updatedAt: now,
    messages: [],
    rootMessageId: null,
  }
  if (targetSnap && targetSnap.id !== 'default') {
    bindThemeWorkshopSession(targetSnap.id, session.id)
  }
  touchSession(session.id)
  set((state) => ({
    sessions: [toSessionSummary(session), ...state.sessions],
    sessionCache: { ...state.sessionCache, [session.id]: session },
    activeId: session.id,
  }))
  persist(session.id)
  trimSessionCache()
}

/** 退出创意工坊，回到进入前的普通会话（或最近普通会话/欢迎页） */
export const exitWorkshopSession = () => {
  const { returnSessionId, sessions } = get()
  if (
    returnSessionId &&
    sessions.some((s) => s.id === returnSessionId && s.kind !== 'workshop')
  ) {
    set({ returnSessionId: null })
    selectSession(returnSessionId)
    return
  }
  const fallbackNormal = sessions.find((s) => s.kind !== 'workshop')
  set({ returnSessionId: null })
  if (fallbackNormal) {
    selectSession(fallbackNormal.id)
  } else {
    newChat()
  }
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    dropContextSummary(id)
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks)
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
  }
  const reply = createReply()
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  persist(sessionId)
  clearSentDraft(targetSessionId)
  void streamReply(sessionId, reply, { history, question })
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    createdAt: Date.now(),
  }
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question })
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用默认模型和当前开关。
    model: previous.model ?? currentModel(),
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, -2), question, prefix: previous })
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index - 1), question })
}

type Request = { history: Message[]; question: UserMessage; prefix?: AssistantMessage }

/** 把补传得到的 serverId 写回会话里所有引用同一附件的消息（编辑、重新生成会共用附件） */
const saveServerIds = (sessionId: string, serverIds: Map<string, string>) => {
  if (serverIds.size === 0) {
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.files.some((file) => serverIds.has(file.id))
        ? {
            ...message,
            files: message.files.map((file) =>
              serverIds.has(file.id) ? { ...file, serverId: serverIds.get(file.id) ?? null } : file
            ),
          }
        : message
    ),
  }))
  persist(sessionId)
}

/**
 * 附件的服务端 id：已有直接用；正在上传的等待同一任务；否则读取本地原件补传。
 * 本地也没有原件（导入的文档附件只有元数据）时返回 null，该附件只展示、不进入请求。
 */
const ensureServerId = async (
  sessionId: string,
  apiKey: string,
  file: FileAttachment
): Promise<string | null> => {
  const { apiFormat, apiOrigin } = useSettings.getState()
  const needsServerId =
    apiFormat === 'anthropic' || (isDeepSeekOfficialOrigin(apiOrigin) && !file.isImage)
  if (file.serverId && (!needsServerId || !file.serverId.startsWith('local:'))) {
    return file.serverId
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done' && (!needsServerId || !task.serverId.startsWith('local:'))) {
    return task.serverId
  }
  const blob =
    pendingFiles.get(sessionId)?.find((item) => item.id === file.id)?.blob ??
    (await db.loadFile(file.id))
  if (!blob) {
    return file.serverId ?? null
  }
  return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage)
}

/** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
  }
}

/**
 * 发送前补齐附件的 serverId。
 * - 本轮提问的附件并行补齐，任一失败则整体失败，已成功的照常写回，重试时复用成功结果；
 * - 历史轮次（仅进入上下文的）中没有 serverId 的附件，多为导入的图片：从最新的消息往前逐张补传，
 *   失败静默跳过，该附件不进入本次请求，下次发送时再试。
 */
const prepareFiles = async (sessionId: string, request: Request, signal: AbortSignal) => {
  const epoch = historyEpoch
  // 服务端判定 file_id 失效时会清掉会话里的 serverId，先用最新消息替换请求快照，
  // 否则快照里仍是旧 id，补传会直接复用它。
  request = refreshRequest(sessionId, request)
  const apiKey = useSettings.getState().apiKey ?? ''
  const serverIds = new Map<string, string>()
  // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回 serverId
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  const uploads = Promise.allSettled(
    request.question.files.map(async (file) => {
      const serverId = await ensureServerId(sessionId, apiKey, file)
      if (serverId) {
        serverIds.set(file.id, serverId)
      }
    })
  )
  void uploads.then(() => {
    if (epoch === historyEpoch) {
      saveServerIds(sessionId, serverIds)
    }
  })
  const results = await Promise.race([uploads, aborted])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }

  const pending = new Map<string, FileAttachment>()
  for (const [user] of getContextRounds(request.history).toReversed()) {
    for (const file of user.files) {
      if (!file.serverId && !serverIds.has(file.id) && !pending.has(file.id)) {
        pending.set(file.id, file)
      }
    }
  }
  for (const file of pending.values()) {
    signal.throwIfAborted()
    try {
      const serverId = await Promise.race([ensureServerId(sessionId, apiKey, file), aborted])
      if (serverId) {
        serverIds.set(file.id, serverId)
        saveServerIds(sessionId, new Map([[file.id, serverId]]))
      }
    } catch {
      signal.throwIfAborted()
    }
  }

  // 用补齐后的会话重新取历史与提问，保证请求里都是 serverId
  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  return {
    history: request.history.map(resolve),
    question: resolve(request.question),
    prefix: request.prefix,
  }
}

/** 本次请求实际会用到的服务端 file_id */
const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

/**
 * 服务端判定 file_id 失效时，清掉对应附件的 serverId 并丢弃旧的上传任务，
 * 下一次补齐会重新读取本地原件上传。报错里点名了 file_id 就只重置这些，
 * 没点名（如 invalid file_id）则重置本次请求用到的全部附件。
 */
const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  // 重试时原始快照里还是上一轮已被清掉的 serverId，先换成会话里的最新消息
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/**
 * 服务端拒绝某张图片时，报错文案里点名了它在请求里的位置（messages.<i>.content.<j>）。
 * 据此查回本地附件：只有历史图片才自动跳过；本轮刚选的图片跳过会让人莫名其妙，交给原有报错。
 */
const resolveRejectedFile = (
  error: unknown,
  locations: FileBlockLocation
): { fileId: string; isCurrent: boolean } | null => {
  const path = getRejectedImagePath(error)
  if (!path) {
    return null
  }
  return locations.get(fileBlockKey(path.messageIndex, path.blockIndex)) ?? null
}

/** 跳过了无法发送的历史图片：用轻提示说明，避免用户以为模型看到了那张图 */
const notifySkippedFile = () => {
  showToast({ key: 'imageSkippedNotice' })
}

/** 上下文超长自动裁剪：告诉用户历史被缩短了，否则会以为模型莫名失忆 */
const notifyContextTrimmed = (overflow: ContextOverflow) => {
  showToast({
    key: overflow.limit ? 'contextTrimmedWithLimit' : 'contextTrimmed',
    params: overflow.limit ? { limit: overflow.limit } : undefined,
  })
}

/** 历史砍到底仍然超长：本轮提问本身太大，明确说明而不是反复重试 */
const notifyContextTooLarge = (overflow: ContextOverflow) => {
  showToast({
    key: overflow.limit ? 'contextTooLargeWithLimit' : 'contextTooLarge',
    params: overflow.limit ? { limit: overflow.limit } : undefined,
  })
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      FILE_RETRY_BASE_DELAY * 2 ** attempt
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })

const resolveRequestThinkingLevel = (
  origin: string,
  model: string,
  wantThinking: boolean
): string => {
  if (!wantThinking) {
    return THINKING_OFF
  }
  const effective = resolveEffectiveLevel(
    origin,
    model,
    useSettings.getState().thinkingLevel,
    true
  )
  if (effective !== THINKING_OFF) {
    return effective
  }
  const probe = resolveThinking(origin, model)
  if (probe.source === 'none' || probe.values.length === 0) {
    return THINKING_OFF
  }
  return probe.values.includes('high') ? 'high' : probe.values[0]
}

/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 */
const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const controller = new AbortController()
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  let reply = initial
  let frame = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    updateReply(sessionId, reply)
  }
  streamFlushes.set(sessionId, flush)

  /** 服务端判定内容不可用、本轮请求需要摘掉的附件 id */
  const skippedFiles = new Set<string>()
  /** 已经因图片被拒重发过几次；与 file_id 失效的重试次数分开计数，互不挤占 */
  let imageSkips = 0
  /** 上下文超长后的收缩倍数：每次命中翻倍（1→2→4→8…），轮数按比例减半 */
  let trimFactor = 1
  /** 本轮可用的历史轮次总数，用于判断是否已经砍到底 */
  let contextRounds = 0
  /** 本轮请求里每个文件块的位置，服务端拒绝某张图时据此精确定位 */
  const locations: FileBlockLocation = new Map()

  try {
    for (let attempt = 0; ; attempt += 1) {
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      try {
        const prepared = await prepareFiles(sessionId, request, controller.signal)
        preparing = false
        contextRounds = getContextRounds(prepared.history).length
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)
        // agent 式压缩：超出保留轮数的更早历史压成摘要携带（可在设置关闭；失败降级为纯截断）。
        const { contextKeepRounds, contextSummary } = useSettings.getState()
        const summary =
          contextKeepRounds > 0 && contextSummary
            ? await ensureContextSummary(
                sessionId,
                prepared.history,
                Math.max(0, getContextRounds(prepared.history).length - contextKeepRounds),
                useSettings.getState().apiKey ?? '',
                initial.model ?? MODEL,
                controller.signal
              )
            : undefined
        // 记录本轮请求里每个文件块的位置，服务端拒绝某张图时据此精确定位
        locations.clear()
        const model = initial.model ?? currentModel()
        const maxTokens = maxOutputFor(model)
        // 历史可用的 token 预算：窗口总量 - system - 本轮提问 - 输出预留 - 20% 余量。
        // 没有窗口信息（服务端没给也没报过错）时返回 undefined，退回「撞到再砍」的老路。
        const budget = contextBudgetFor(model)
        // /models 声明的 1M 窗口只是「能力上限」，服务端实际放行多少要看报错。
        // 报过错长就说明真实窗口更小，此时窗口本身已经很紧，不要再乘 0.8 留余量。
        const tight = (readLearnedLimit(model) ?? 0) > 0
        const historyTokenBudget = budget
          ? Math.max(
              0,
              Math.floor(
                (budget - estimateTokens(effectiveSystemPrompt()) - estimateTokens(prepared.question.content) - maxTokens) *
                  (tight ? 1 : 0.8)
              )
            )
          : undefined
        const { apiFormat, allowChatThemeTools } = useSettings.getState()
        const isWorkshop = getSession(sessionId)?.kind === 'workshop'
        // OpenAI 兼容路径只要带了 tools（模板工具默认常驻），历史思考就必须回传，
        // 否则官方接口判 400 / 模型每轮从零思考。Anthropic 路径维持原有的历史裁减。
        const thinkingLevelNow = resolveRequestThinkingLevel(
          getApiOrigin(),
          model,
          Boolean(initial.thinking)
        )
        const hasClientTools = !isWorkshop || allowChatThemeTools || Boolean(initial.search)
        const keepHistoryThinking =
          apiFormat !== 'anthropic' && hasClientTools && thinkingLevelNow !== THINKING_OFF
        // 工坊会话已由 systemPrompt 单真值注入当前生效 CSS/layout，历史仅保留最近 2 轮防上下文爆炸
        const effectiveHistory = isWorkshop ? prepared.history.slice(-4) : prepared.history
        const messages = toRequestMessages(
          effectiveHistory,
          prepared.question,
          prepared.prefix,
          initial.thinking ?? false,
          latestReminder,
          summary,
          locations,
          skippedFiles,
          trimFactor,
          historyTokenBudget,
          keepHistoryThinking
        )
        const systemPrompt = isWorkshop
          ? getWorkshopSystemPrompt()
          : `${effectiveSystemPrompt()}${CHAT_CONTENT_RENDER_GUIDE}${getActiveTemplatePromptGuide()}${allowChatThemeTools ? getChatThemeAddendum() : ''}`
        const blockIndexes = new Map<number, number>()

        if (apiFormat === 'anthropic') {
          // ① 已移除 safety_check 与 DeepSeek 扩展 tools，回归裸调，解除单条 32K 限制
          // 思考：无档位支持时不发思考字段；有档位时关闭发 disabled，选中档位发 enabled + output_config.effort
          const settingsNow = useSettings.getState()
          const level = resolveRequestThinkingLevel(
            settingsNow.apiOrigin,
            model,
            Boolean(initial.thinking)
          )
          const thinkingPayload = currentAnthropicThinkingFields(level, model, settingsNow.apiOrigin)
          const events = streamMessage(
            settingsNow.apiKey ?? '',
            {
              model,
              max_tokens: maxTokens,
              system: systemPrompt,
              messages,
              ...thinkingPayload,
              ...(titleRequests.has(controller) && !isWorkshop ? { title: { enabled: true } } : {}),
            },
            controller.signal
          )
          for await (const event of events) {
            receivedContent ||= event.type === 'content_block_start'
            if (
              event.type === 'message_delta' &&
              (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
              event.delta.title?.trim() &&
              titleRequests.has(controller) &&
              !controller.signal.aborted &&
              !get().importingHistory
            ) {
              const title = event.delta.title.trim()
              updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
              titleRequests.delete(controller)
            }
            reply = applyEvent(reply, event, Date.now(), blockIndexes)
            if (document.visibilityState === 'hidden') {
              flush()
            } else {
              frame ||= requestAnimationFrame(flush)
            }
          }
        } else {
          // ②③④ OpenAI 兼容协议 + 独立搜索 + 双轨换肤工具往返
          const origin = getApiOrigin()
          const apiKey = useSettings.getState().apiKey ?? ''
          const attachmentsById = new Map<string, FileAttachment>()
          for (const msg of [...prepared.history, prepared.question]) {
            if (msg.role === 'user') {
              for (const file of msg.files) {
                attachmentsById.set(file.id, file)
              }
            }
          }
          const openAIMessages: OpenAIMessageParam[] = await toOpenAIMessages(
            systemPrompt,
            messages,
            attachmentsById,
            async (id) =>
              pendingFiles.get(sessionId)?.find((item) => item.id === id)?.blob ??
              (await db.loadFile(id)),
            // 官方端点支持在 Chat Completions 里引用 Files API file_id，非图片附件不再降级成占位文本
            isDeepSeekOfficialOrigin(origin)
          )
          const clientTools: OpenAIToolDefinition[] = []
          if (isWorkshop || allowChatThemeTools) {
            clientTools.push(APPLY_THEME_TOOL, SWITCH_THEME_VERSION_TOOL)
          }
          if (!isWorkshop) {
            clientTools.push(
              SAVE_RENDER_TEMPLATE_TOOL,
              LIST_RENDER_TEMPLATES_TOOL,
              TOGGLE_RENDER_TEMPLATE_TOOL
            )
          }
          if (initial.search && isDeepSeekSearchConfigured()) {
            clientTools.push(WEB_SEARCH_TOOL)
          }
          for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
            let pendingToolCalls: OpenAIToolCall[] = []
            let assistantText = ''
            let assistantThinking = ''
            const stream = streamOpenAIChat(
              apiKey,
              origin,
              {
                model,
                max_tokens: maxTokens,
                messages: openAIMessages,
                ...(clientTools.length > 0 ? { tools: clientTools, tool_choice: 'auto' } : {}),
                // 接口在 /v1/models 里给了档位就原样发；没给就完全不带思考字段
                ...(currentThinkingFields(thinkingLevelNow, model, origin) as Record<
                  string,
                  unknown
                >),
              },
              controller.signal
            )
            for await (const item of stream) {
              if (item.type === 'turn_end') {
                pendingToolCalls = item.toolCalls
                assistantText = item.text
                assistantThinking = item.thinking
                continue
              }
              const event = item.event
              receivedContent ||= event.type === 'content_block_start'
              reply = applyEvent(reply, event, Date.now(), blockIndexes)
              if (document.visibilityState === 'hidden') {
                flush()
              } else {
                frame ||= requestAnimationFrame(flush)
              }
            }
            if (pendingToolCalls.length === 0) {
              break
            }
            openAIMessages.push({
              role: 'assistant',
              content: assistantText || null,
              ...(assistantThinking ? { reasoning_content: assistantThinking } : {}),
              tool_calls: pendingToolCalls,
            })
            for (const call of pendingToolCalls) {
              let args: Record<string, unknown> = {}
              try {
                args = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>
              } catch {
                args = {}
              }
              if (call.function.name === 'web_search') {
                const query = typeof args.query === 'string' ? args.query : ''
                const searchRes = await runWebSearch(query, controller.signal)
                if (searchRes.ok) {
                  // 复用现有引用与搜索来源卡片 UI
                  reply = {
                    ...reply,
                    blocks: [
                      ...reply.blocks,
                      {
                        type: 'server_tool_use',
                        id: call.id,
                        name: 'deepseek_web_search',
                        kind: 'search',
                        caller: { type: 'direct' },
                        input: { action: 'search', queries: [query] },
                      },
                      {
                        type: 'web_search_tool_result',
                        tool_use_id: call.id,
                        kind: 'search',
                        content: searchRes.results.map((item) => ({
                          type: 'web_search_result',
                          title: item.title,
                          url: item.url,
                          snippet: item.snippet,
                          site_icon: null,
                          site_name: item.siteName,
                          encrypted_content: '',
                          page_age: item.publishedAt,
                        })),
                      },
                    ],
                  }
                  flush()
                }
                openAIMessages.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify(searchRes),
                })
              } else if (call.function.name === 'apply_theme') {
                const darkRaw = args.dark_mode
                const darkMode =
                  darkRaw === 'light' || darkRaw === 'dark' || darkRaw === 'auto'
                    ? darkRaw
                    : 'auto'
                const applied = applyThemeSnapshot({
                  name: typeof args.name === 'string' ? args.name : '自定义主题',
                  summary: typeof args.summary === 'string' ? args.summary : undefined,
                  css: typeof args.css === 'string' ? args.css : '',
                  layout: args.layout,
                  darkMode,
                  draft: isWorkshop,
                  workshopSessionId: isWorkshop ? sessionId : undefined,
                })
                if (applied.ok && applied.snapshot) {
                  showToast({
                    key: isWorkshop ? 'themePreviewToast' : 'themeAppliedToast',
                    params: { name: applied.snapshot.name, version: applied.snapshot.version },
                  })
                }
                openAIMessages.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify(
                    applied.ok && applied.snapshot
                      ? {
                          ok: true,
                          version: applied.snapshot.version,
                          name: applied.snapshot.name,
                          saved: applied.snapshot.saved,
                        }
                      : { ok: false, error: applied.error ?? '应用失败' }
                  ),
                })
              } else if (call.function.name === 'save_render_template') {
                const savedRule = upsertRenderTemplate({
                  name: typeof args.name === 'string' ? args.name : '自定义渲染模板',
                  description: typeof args.description === 'string' ? args.description : undefined,
                  tagName: typeof args.tag_name === 'string' ? args.tag_name : undefined,
                  htmlTemplate:
                    typeof args.html_template === 'string' ? args.html_template : undefined,
                  promptHint: typeof args.prompt_hint === 'string' ? args.prompt_hint : undefined,
                  enabled: true,
                })
                showToast({
                  key: 'templateSavedToast',
                  params: { name: savedRule.name },
                })
                openAIMessages.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify({
                    ok: true,
                    id: savedRule.id,
                    name: savedRule.name,
                    tagName: savedRule.tagName,
                  }),
                })
              } else if (call.function.name === 'list_render_templates') {
                const rules = useRegexHooks.getState().rules.map((item) => ({
                  id: item.id,
                  name: item.name,
                  tagName: item.tagName,
                  enabled: item.enabled,
                  description: item.description,
                }))
                openAIMessages.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify({ ok: true, templates: rules }),
                })
              } else if (call.function.name === 'toggle_render_template') {
                const target = typeof args.target === 'string' ? args.target.trim().toLowerCase() : ''
                const enabled = args.enabled !== false
                const rules = useRegexHooks.getState().rules
                const matched = rules.find(
                  (item) =>
                    item.id.toLowerCase() === target ||
                    item.name.toLowerCase().includes(target) ||
                    (item.tagName?.toLowerCase() === target)
                )
                if (matched) {
                  setRegexRules(
                    rules.map((r) => (r.id === matched.id ? { ...r, enabled } : r))
                  )
                }
                openAIMessages.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify(
                    matched
                      ? { ok: true, id: matched.id, name: matched.name, enabled }
                      : { ok: false, error: `未找到模板: ${target}` }
                  ),
                })
              } else if (call.function.name === 'switch_theme_version') {
                const target =
                  typeof args.target === 'string' || typeof args.target === 'number'
                    ? args.target
                    : 'default'
                const switched = switchThemeVersion(target)
                if (switched.ok && switched.snapshot) {
                  showToast({
                    key: 'themeAppliedToast',
                    params: { name: switched.snapshot.name, version: switched.snapshot.version },
                  })
                }
                openAIMessages.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify(
                    switched.ok && switched.snapshot
                      ? {
                          ok: true,
                          version: switched.snapshot.version,
                          name: switched.snapshot.name,
                        }
                      : { ok: false, error: switched.error ?? '切换失败' }
                  ),
                })
              } else {
                openAIMessages.push({
                  role: 'tool',
                  tool_call_id: call.id,
                  content: JSON.stringify({ ok: false, error: `Unknown tool: ${call.function.name}` }),
                })
              }
            }
          }
          if (
            !isWorkshop &&
            titleRequests.has(controller) &&
            !controller.signal.aborted &&
            !get().importingHistory
          ) {
            const firstLine = prepared.question.content.trim().split(/\r?\n/)[0]?.slice(0, 28)
            if (firstLine) {
              updateSession(sessionId, (session) =>
                session.title ? session : { ...session, title: firstLine }
              )
            }
            titleRequests.delete(controller)
          }
        }
        reply = settleReply(reply, 'done', Date.now())
        recordUsageFromReply(reply)
        break
      } catch (error) {
        if (controller.signal.aborted) {
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        // 附件失效：重新补传后重发。收到过内容块（含丢弃的客户端工具）后不自动重发。
        if (
          attempt < FILE_RETRY_LIMIT &&
          !receivedContent &&
          reuploadInvalidatedFiles(sessionId, request, error)
        ) {
          await waitForRetry(attempt, controller.signal)
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          continue
        }
        // 个别附件内容被拒（格式不支持、损坏、超大）：只摘掉报错点名的那一张重发，
        // 其余历史图片照常携带。点名的不是历史图片（本轮刚选的）时不摘，照旧报错让用户重选。
        if (imageSkips < IMAGE_SKIP_LIMIT && !receivedContent) {
          const target = resolveRejectedFile(error, locations)
          if (target && !target.isCurrent && !skippedFiles.has(target.fileId)) {
            skippedFiles.add(target.fileId)
            imageSkips += 1
            notifySkippedFile()
            // 退避指数封顶，避免连续多张被拒时等上几分钟
            await waitForRetry(Math.min(imageSkips, 2), controller.signal)
            if (controller.signal.aborted) {
              reply = settleReply(reply, 'stopped', Date.now())
              break
            }
            continue
          }
        }
        // 上下文超长：服务端拒收整轮请求。按比例逐步缩短历史后重发，直到能过或只剩 1 轮。
        // 只在本轮还没收到任何内容块时重试，避免重复计费。
        // 砍到只剩 1 轮仍超长，说明是本轮这条提问本身太大，再砍无用，直接报错。
        if (attempt < CONTEXT_TRIM_LIMIT && !receivedContent) {
          const overflow = getContextOverflow(error)
          if (overflow) {
            const isSingleUserInputLimit =
              error instanceof ApiError && /user\s+input\s+too\s+long/i.test(error.message)
            if (isSingleUserInputLimit) {
              notifyContextTooLarge(overflow)
            } else {
              if (overflow.limit) {
                learnContextLimit(initial.model ?? currentModel(), overflow.limit)
              }
              const next = trimFactor * 2
              const exhausted = Math.floor(contextRounds / next) < 1
              if (contextRounds > 1 && !exhausted) {
                trimFactor = next
                notifyContextTrimmed(overflow)
                await waitForRetry(0, controller.signal)
                if (controller.signal.aborted) {
                  reply = settleReply(reply, 'stopped', Date.now())
                  break
                }
                continue
              }
              if (exhausted) {
                // 已经砍到底还是超：说明本轮提问自身过大，明确告诉用户，别默默失败
                notifyContextTooLarge(overflow)
              }
            }
          }
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          reply = settleReply(reply, 'done', Date.now())
        } else if (error instanceof ApiError) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: error.localMessage,
          })
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
        }
        break
      }
    }
  } finally {
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    cancelAnimationFrame(frame)
    updateReply(sessionId, reply)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
  }
}
