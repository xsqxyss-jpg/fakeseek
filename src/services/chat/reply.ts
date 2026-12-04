import type {
  AssistantBlockParam,
  FileBlockParam,
  MessageParam,
  MessageStreamEvent,
  OpenAIContentPart,
  OpenAIMessageParam,
  OutputBlockStart,
  TextBlockParam,
} from '../api/types.js'
import { normalizeImage } from '../imageTranscode.js'
import type {
  AssistantMessage,
  FileAttachment,
  Message,
  ReplyBlock,
  ReplyStatus,
  UserMessage,
} from './types.js'
import { useSettings } from '../settings.js'
import { estimateTokens } from '../api/modelLimits.js'

/**
 * 文件按 Files API 的 file_id（附件的 serverId）引用：图片用 image 块，其余用 document 块。
 * 发送前 streamReply 会先补齐 serverId；仍为 null 的是本地没有原件的附件，不进入请求。
 * skip 里的附件被服务端判为内容不可用，本轮请求不再携带，其余附件照常发送。
 */
const toFileBlocks = (files: FileAttachment[], skip?: ReadonlySet<string>): FileBlockParam[] =>
  files.flatMap(({ id, serverId, isImage }) =>
    serverId && !skip?.has(id)
      ? [
          {
            type: isImage ? 'image' : 'document',
            source: { type: 'file', file_id: serverId },
          },
        ]
      : []
  )

const toReplyBlock = (block: OutputBlockStart, now: number): ReplyBlock | null => {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text, citations: block.citations ?? [] }
    case 'thinking':
      return {
        type: 'thinking',
        thinking: block.thinking,
        signature: block.signature,
        startedAt: now,
      }
    case 'server_tool_use':
    case 'web_search_tool_result':
    case 'web_fetch_tool_result':
      return block
    default:
      return null
  }
}

const updateBlock = (
  reply: AssistantMessage,
  index: number,
  update: (block: ReplyBlock) => ReplyBlock
): AssistantMessage => {
  const block = reply.blocks[index]
  if (!block) {
    return reply
  }
  const blocks = [...reply.blocks]
  blocks[index] = update(block)
  return { ...reply, blocks }
}

/**
 * 把一个流式事件合并进回复：只追加可识别的内容块，用本次请求的临时索引映射处理增量。
 * 跳过的块不占位；续写直接追加到已有内容之后，message_delta 更新结束原因与累计用量。
 */
export const applyEvent = (
  reply: AssistantMessage,
  event: MessageStreamEvent,
  now: number,
  blockIndexes: Map<number, number>
): AssistantMessage => {
  const next: AssistantMessage =
    reply.status === 'streaming' ? reply : { ...reply, status: 'streaming' }
  switch (event.type) {
    case 'message_start':
      return { ...next, usage: event.message.usage ?? next.usage }
    case 'content_block_start': {
      blockIndexes.delete(event.index)
      const block = toReplyBlock(event.content_block, now)
      if (!block) {
        // 客户端工具内容不保存；未完成的工具往返也不能作为续写前缀。
        return event.content_block.type === 'tool_use' ? { ...next, prefix: false } : next
      }
      blockIndexes.set(event.index, next.blocks.length)
      return { ...next, blocks: [...next.blocks, block] }
    }
    case 'content_block_delta': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      const { delta } = event
      return updateBlock(next, index, (block) => {
        if (block.type === 'text' && delta.type === 'text_delta') {
          return { ...block, text: block.text + delta.text }
        }
        if (block.type === 'thinking' && delta.type === 'thinking_delta') {
          return { ...block, thinking: block.thinking + delta.thinking }
        }
        if (block.type === 'thinking' && delta.type === 'signature_delta') {
          return { ...block, signature: (block.signature ?? '') + delta.signature }
        }
        if (block.type === 'text' && delta.type === 'citations_delta') {
          return { ...block, citations: [...(block.citations ?? []), delta.citation] }
        }
        return block
      })
    }
    case 'content_block_stop': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      blockIndexes.delete(event.index)
      return updateBlock(next, index, (block) =>
        block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
          ? { ...block, endedAt: now }
          : block
      )
    }
    case 'message_delta':
      return {
        ...next,
        stopReason: event.delta.stop_reason,
        stopDetails: event.delta.stop_details,
        usage: event.usage ?? next.usage,
      }
    default:
      return next
  }
}

/**
 * 回复结束：未结束的思考块以当前时间收尾。
 * 安全拒绝（stop_reason: refusal）时已下发的思考与正文不能撤回，按协议要求由客户端丢弃，只保留工具块。
 * content_filter（上游内容过滤）不算安全拒绝：只清掉正文，思考记录保留，
 * 避免「思考闪一下就消失」——过滤通常是局部裁剪，整段抹掉是过度反应。
 */
export const settleReply = (
  reply: AssistantMessage,
  status: Extract<ReplyStatus, 'done' | 'stopped' | 'error'>,
  now: number,
  error?: AssistantMessage['error']
): AssistantMessage => ({
  ...reply,
  status,
  error,
  blocks: reply.blocks.flatMap((block): ReplyBlock[] => {
    if (reply.stopReason === 'refusal' && (block.type === 'thinking' || block.type === 'text')) {
      return []
    }
    if (reply.stopReason === 'content_filter' && block.type === 'text') {
      return []
    }
    return block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
      ? [{ ...block, endedAt: now }]
      : [block]
  }),
})

/** 回复里所有文本块拼起来，用于复制与判断是否有回答 */
export const getReplyText = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

/**
 * 只有正常达到输出上限或被停止的回复可续写，报错回复不能续写。
 * 末条限制由调用方判断，拒绝和客户端工具调用不能续写。
 * 本轮含服务端工具调用或结果（含 READ_LINK 和孤立结果块）的回复不能续写。
 * 服务端模板提示不能作为续写前缀。
 */
export const canContinueReply = (reply: AssistantMessage): boolean => {
  if (
    !reply.prefix ||
    reply.stopReason === 'refusal' ||
    reply.stopReason === 'tool_use' ||
    reply.blocks.some(
      (block) =>
        block.type === 'server_tool_use' ||
        block.type === 'web_search_tool_result' ||
        block.type === 'web_fetch_tool_result' ||
        (block.type === 'text' && block.isTemplate)
    )
  ) {
    return false
  }
  return (
    reply.status === 'stopped' ||
    (reply.status === 'done' && reply.stopReason === 'max_tokens')
  )
}

/**
 * 已结束或停止且有回答文本的回复才放进上下文；被安全拒绝的轮次不回传。
 * 服务端模板提示不进入上下文。
 */
const isUsableReply = (message: Message): message is AssistantMessage =>
  message.role === 'assistant' &&
  (message.status === 'done' || message.status === 'stopped') &&
  message.stopReason !== 'refusal' &&
  !message.blocks.some((block) => block.type === 'text' && block.isTemplate) &&
  getReplyText(message) !== ''

/** 有文件时用内容块数组：先文件后文本，文件按 Files API 的 file_id 引用 */
const toUserParam = (
  { content, files }: UserMessage,
  skip?: ReadonlySet<string>
): MessageParam => {
  const blocks = toFileBlocks(files, skip)
  return blocks.length === 0
    ? { role: 'user', content }
    : {
        role: 'user',
        content: [...blocks, ...(content ? [{ type: 'text' as const, text: content }] : [])],
      }
}

/**
 * assistant 的内容块按历史与续写场景转换：
 * - 历史思考及其签名不回传；开启思考时续写只保留本轮非空白思考及其签名；
 * - 文本块去掉 citations（服务端忽略）。相邻文本直接拼接，被思考或工具隔开的文本用空行连接；
 *   省略历史思考后仍保留其前后正文的空行；
 * - 工具调用和结果只保留 kind 为 read_link 的块，其他历史工具块不回传；
 * - 阅读链接结果原样回传，保留 signature：服务端解密后将页面拼回该轮提问末尾；
 */
const toAssistantParam = (
  { blocks }: AssistantMessage,
  prefix = false,
  thinking = false,
  /**
   * 历史轮次也回传思考块。DeepSeek 官方文档：请求带 tools 时，历史每一轮的
   * reasoning_content 必须完整回传，否则接口报 400；不回传时思考链等于每轮重置。
   * 只在 OpenAI 兼容路径且当前确实开着思考时启用，Anthropic 路径保持原样。
   */
  keepHistoryThinking = false
): Extract<MessageParam, { role: 'assistant' }> => {
  const content: AssistantBlockParam[] = []
  // 成功阅读的网页靠签名恢复正文；缺少有效签名时，调用与结果都不回传。
  const unsignedReadLinks = new Set(
    blocks.flatMap((block) =>
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      block.content.type === 'web_fetch_result' &&
      !block.signature?.trim()
        ? [block.tool_use_id]
        : []
    )
  )
  /** 正在拼接的文本块；遇到任何非文本块（含不回传的思考块）就结束 */
  let text: TextBlockParam | null = null
  for (const block of blocks) {
    // 空思考不改变续写位置，也不应把两段正文隔开，导致后端额外插入空行。
    if (prefix && block.type === 'thinking' && !block.thinking.trim()) {
      continue
    }
    if (block.type === 'text') {
      if (text) {
        text.text += block.text
      } else {
        const previous = content.at(-1)
        text = {
          type: 'text',
          text: `${previous?.type === 'text' ? '\n\n' : ''}${block.text}`,
        }
        content.push(text)
      }
      continue
    }
    text = null
    if ((prefix && thinking) || (keepHistoryThinking && !prefix)) {
      if (block.type === 'thinking') {
        // 续写保留本轮思考；OpenAI 兼容路径带 tools 时历史思考也必须回传，
        // 否则服务端拿不到上几轮的 reasoning_content（见 toOpenAIMessages）。
        if (block.thinking.trim()) {
          const { type, thinking, signature } = block
          content.push({ type, thinking, signature: signature ?? '' })
        }
      } else if (
        block.type === 'server_tool_use' &&
        block.kind === 'read_link' &&
        !unsignedReadLinks.has(block.id)
      ) {
        const { type, id, name, input, kind } = block
        content.push({ type, id, name, input, kind })
      } else if (
        block.type === 'web_fetch_tool_result' &&
        block.kind === 'read_link' &&
        !unsignedReadLinks.has(block.tool_use_id)
      ) {
        content.push(block)
      }
    } else if (
      block.type === 'server_tool_use' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.id)
    ) {
      const { type, id, name, input, kind } = block
      content.push({ type, id, name, input, kind })
    } else if (
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.tool_use_id)
    ) {
      content.push(block)
    }
  }
  return {
    role: 'assistant',
    content: content.filter((block) => block.type !== 'text' || block.text !== ''),
  }
}

/** 历史中会进入请求上下文的轮次：提问后紧跟可用回答的才保留 */
export const getContextRounds = (history: Message[]): [UserMessage, AssistantMessage][] => {
  const rounds: [UserMessage, AssistantMessage][] = []
  for (let i = 0; i + 1 < history.length; i++) {
    const [user, reply] = [history[i], history[i + 1]]
    if (user.role === 'user' && isUsableReply(reply)) {
      rounds.push([user, reply])
      i++
    }
  }
  return rounds
}

/** 请求里文件块的定位信息：服务端报错点名的位置 → 本地附件 id 与是否属于本轮提问 */
export type FileBlockLocation = Map<string, { fileId: string; isCurrent: boolean }>

/** 定位键：消息下标 + 内容块下标，与服务端报错文案 `messages.<i>.content.<j>` 对应 */
export const fileBlockKey = (messageIndex: number, blockIndex: number) =>
  `${messageIndex}:${blockIndex}`

/** 与 toFileBlocks 同序：只保留有 serverId 且未被跳过的附件，保证块下标能对回本地附件 */
const filesWithServerId = (
  files: FileAttachment[],
  skip?: ReadonlySet<string>
): FileAttachment[] => files.filter((file) => file.serverId && !skip?.has(file.id))

/**
 * 把会话转成请求的 messages：只保留「提问 + 有回答的回复」成对的轮次，最后接上本轮提问。
 * 失败或没有回答的轮次不进上下文。续写时末尾再带上本轮 assistant。
 * 传入 locations 时记录每个文件块的位置，供「服务端点名某张图不可用」时精确定位；
 * skip 里的附件（服务端已判定内容不可用）本轮不再携带。
 */
/** 单条文本超过该估算 token 数时触发底层分段（留出余量，避开服务端 32768 单条上限） */
const LONG_INPUT_SPLIT_TOKENS = 26000

/** 按行优先切分超长文本，保证每段估算 token 不超上限 */
const splitLongText = (text: string, maxTokens = LONG_INPUT_SPLIT_TOKENS): string[] => {
  if (estimateTokens(text) <= maxTokens) {
    return [text]
  }
  const chunks: string[] = []
  let current = ''
  const lines = text.split('\n')
  const pushPiece = (piece: string) => {
    if (!piece) {
      return
    }
    if (current && estimateTokens(`${current}\n${piece}`) > maxTokens) {
      chunks.push(current)
      current = piece
    } else {
      current = current ? `${current}\n${piece}` : piece
    }
  }
  for (const line of lines) {
    if (estimateTokens(line) <= maxTokens) {
      pushPiece(line)
      continue
    }
    // 单行本身超长时按字符块切分（中文按 1 字符 ≈ 1 token 保守估算）
    const step = Math.max(2000, Math.floor(maxTokens * 0.85))
    for (let offset = 0; offset < line.length; offset += step) {
      pushPiece(line.slice(offset, offset + step))
    }
  }
  if (current) {
    chunks.push(current)
  }
  return chunks.length > 0 ? chunks : [text]
}

export const toRequestMessages = (
  history: Message[],
  question: UserMessage,
  prefix?: AssistantMessage,
  thinking = prefix?.thinking ?? false,
  latestReminder?: string,
  /** 更早历史的压缩摘要；有值时作为首条 user 消息携带，模型不断片 */
  contextSummary?: string,
  locations?: FileBlockLocation,
  skip?: ReadonlySet<string>,
  /** 上下文超长后的收缩倍数：1 = 不收缩，2 = 减半，4 = 四分之一……由调用方逐次翻倍 */
  trimFactor = 1,
  /**
   * 历史可用的 token 预算（调用方已扣掉 system、本轮提问与输出预留）。
   * 有值时先按估算从最旧开始丢轮次，避免明知会超长还先发一次去撞 400。
   */
  historyTokenBudget?: number,
  /**
   * OpenAI 兼容路径是否把历史轮次的思考也带上（落到 reasoning_content）。
   * DeepSeek 官方：请求带 tools 时历史思考必须完整回传，否则 400 或思考链断裂。
   */
  keepHistoryThinking = false
): MessageParam[] => {
  const messages: MessageParam[] = []
  let previousReminder: string | undefined
  const appendReminder = (reminder: string | undefined) => {
    // 仅在当前分支首次出现或内容变化时插入快照；缺少快照的消息保持原有内容。
    if (reminder && reminder !== previousReminder) {
      messages.push({ role: 'latest_reminder', content: reminder })
      previousReminder = reminder
    }
  }
  const splitEnabled = useSettings.getState().longInputMode === 'split'
  /** 推入 user 消息；locations 有值时按块下标登记其中的文件块；开启分段模式时自动切片并插隐藏过渡回复 */
  const pushUser = (user: UserMessage, isCurrent: boolean) => {
    const chunks =
      splitEnabled && user.content ? splitLongText(user.content) : [user.content]
    if (chunks.length > 1) {
      const total = chunks.length
      for (let i = 0; i < total - 1; i += 1) {
        messages.push({
          role: 'user',
          content: `[长文本第 ${i + 1}/${total} 段，请先接收，不要展开回复，等最后一段发完再统一回答]\n\n${chunks[i]}`,
        })
        messages.push({
          role: 'assistant',
          content: [{ type: 'text', text: '收到，请发送下一段。' }],
        })
      }
      const lastUser: UserMessage = {
        ...user,
        content: `[长文本第 ${total}/${total} 段（最后一段），请结合前面所有段落统一回答]\n\n${chunks[total - 1]}`,
      }
      const index = messages.length
      const param = toUserParam(lastUser, skip)
      if (locations && typeof param.content !== 'string') {
        const withServerId = filesWithServerId(lastUser.files, skip)
        param.content.forEach((block, blockIndex) => {
          if (block.type !== 'image' && block.type !== 'document') {
            return
          }
          const file = withServerId[blockIndex]
          if (file) {
            locations.set(fileBlockKey(index, blockIndex), { fileId: file.id, isCurrent })
          }
        })
      }
      messages.push(param)
      return
    }
    const index = messages.length
    const param = toUserParam(user, skip)
    if (locations && typeof param.content !== 'string') {
      const withServerId = filesWithServerId(user.files, skip)
      param.content.forEach((block, blockIndex) => {
        if (block.type !== 'image' && block.type !== 'document') {
          return
        }
        const file = withServerId[blockIndex]
        if (file) {
          locations.set(fileBlockKey(index, blockIndex), { fileId: file.id, isCurrent })
        }
      })
    }
    messages.push(param)
  }
  if (contextSummary) {
    messages.push({
      role: 'user',
      content: `【以下是本会话更早对话的压缩摘要，供延续上下文】\n${contextSummary}`,
    })
  }
  // 上下文压缩（可选）：只带最近 N 轮完整问答，更早轮次整体省略。
  // 轮次天然成对，不会切断消息或丢失 signature；0 = 不限制，保持官方全量行为。
  // trimFactor 是「服务端报超长」后的收缩倍数：每次命中翻倍，轮数按比例减半，
  // 至少保留最近 1 轮，保证本轮提问仍有上下文。
  const keepRounds = useSettings.getState().contextKeepRounds
  const rounds = getContextRounds(history)
  const base = keepRounds > 0 ? Math.min(keepRounds, rounds.length) : rounds.length
  const limit = Math.max(1, Math.floor(base / trimFactor))
  let kept = limit >= rounds.length ? rounds : rounds.slice(-limit)
  // 按预算再收一次：从最新一轮往回累加，超预算就停（至少留 1 轮）。
  // 只在调用方给了预算时生效，估算是粗算，命中真实 400 时仍有 trimFactor 兜底。
  if (historyTokenBudget !== undefined) {
    let used = 0
    let from = kept.length
    while (from > 0) {
      const [user, reply] = kept[from - 1]
      const cost =
        estimateTokens(user.content) +
        reply.blocks.reduce((sum, block) => {
          if (block.type === 'text') {
            return sum + estimateTokens(block.text)
          }
          if (block.type === 'thinking') {
            return sum + estimateTokens(block.thinking)
          }
          return sum
        }, 0)
      if (from < kept.length && used + cost > historyTokenBudget) {
        break
      }
      used += cost
      from -= 1
    }
    kept = kept.slice(from)
  }
  for (const [user, reply] of kept) {
    // 历史提问没有文字、附件也都没有 serverId 时，提问为空，连同回答一起省略。
    if (!user.content && toFileBlocks(user.files, skip).length === 0) {
      continue
    }
    appendReminder(reply.latestReminder)
    pushUser(user, false)
    messages.push(toAssistantParam(reply, false, false, keepHistoryThinking))
  }
  appendReminder(latestReminder)
  pushUser(question, true)
  if (prefix?.prefix) {
    const assistant = toAssistantParam(prefix, true, thinking)
    // 没有非空白正文或有效思考时直接重发原问题，避免服务端拒绝空 Prefill。
    if (
      assistant.content.some(
        (block) =>
          (block.type === 'text' && block.text.trim()) ||
          (block.type === 'thinking' && block.thinking.trim())
      )
    ) {
      messages.push(assistant)
    }
  }
  return messages
}

/** 思考用时（秒），至少 1 秒 */
export const getThinkingSeconds = (startedAt: number, endedAt: number) =>
  Math.max(1, Math.round((endedAt - startedAt) / 1000))

const blobToDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'))
    reader.readAsDataURL(blob)
  })

/** 把 Anthropic 结构消息（含附件映射）翻成标准 OpenAI Chat Completions 消息数组 */
export const toOpenAIMessages = async (
  systemPrompt: string,
  messages: MessageParam[],
  attachmentsById: Map<string, FileAttachment>,
  loadBlob: (id: string) => Promise<Blob | undefined>,
  /** DeepSeek 官方端点为 true：非图片附件直接引用 Files API 的 file_id，不再内联降级 */
  useServerFiles = false
): Promise<OpenAIMessageParam[]> => {
  const out: OpenAIMessageParam[] = []
  if (systemPrompt.trim()) {
    out.push({ role: 'system', content: systemPrompt })
  }
  for (const msg of messages) {
    if (msg.role === 'latest_reminder') {
      continue
    }
    if (msg.role === 'assistant') {
      const text = msg.content
        .map((block) => (block.type === 'text' ? block.text : ''))
        .join('')
        .trim()
      // DeepSeek 官方：请求带 tools 时，历史每一轮的 reasoning_content 必须原样回传，
      // 否则接口 400，或模型拿不到上几轮的思考（表现为「思考链每轮都从零开始」）。
      const reasoning = msg.content
        .map((block) => (block.type === 'thinking' ? block.thinking : ''))
        .join('')
        .trim()
      if (text || reasoning) {
        out.push({
          role: 'assistant',
          content: text || null,
          ...(reasoning ? { reasoning_content: reasoning } : {}),
        })
      }
      continue
    }
    if (typeof msg.content === 'string') {
      out.push({ role: 'user', content: msg.content })
      continue
    }
    const parts: OpenAIContentPart[] = []
    for (const block of msg.content) {
      if (block.type === 'text') {
        if (block.text) {
          parts.push({ type: 'text', text: block.text })
        }
        continue
      }
      const isLocalRef = block.source.file_id.startsWith('local:')
      const rawId = isLocalRef ? block.source.file_id.slice(6) : block.source.file_id
      const meta = attachmentsById.get(rawId)
      const isImageBlock = meta ? meta.isImage : block.type === 'image'
      // DeepSeek 官方端点 + 已拿到 Files API file_id 的非图片附件：直接引用，
      // 不再走「小文本内联 / 其余只发文件名占位」的降级（占位会让模型完全看不到内容）
      if (useServerFiles && !isLocalRef && !isImageBlock) {
        parts.push({ type: 'file', file_id: block.source.file_id })
        continue
      }
      const blob = await loadBlob(rawId)
      if (!blob || !meta) {
        continue
      }
      if (meta.isImage) {
        try {
          const original = new File([blob], meta.name, { type: blob.type || meta.mimeType })
          const normalized = await normalizeImage(original)
          const dataUrl = await blobToDataUrl(normalized)
          parts.push({ type: 'image_url', image_url: { url: dataUrl } })
        } catch {
          parts.push({ type: 'text', text: `[图片附件: ${meta.name}]` })
        }
      } else if (blob.size <= 256 * 1024) {
        try {
          const text = await blob.text()
          if (!text.includes('\0')) {
            parts.push({ type: 'text', text: `[附件 ${meta.name}]\n${text}` })
            continue
          }
        } catch {
          // 忽略非文本读取失败
        }
        parts.push({ type: 'text', text: `[附件: ${meta.name}]` })
      } else {
        parts.push({ type: 'text', text: `[附件: ${meta.name}]` })
      }
    }
    if (parts.length === 1 && parts[0]?.type === 'text') {
      out.push({ role: 'user', content: parts[0].text })
    } else if (parts.length > 0) {
      out.push({ role: 'user', content: parts })
    }
  }
  return out
}
