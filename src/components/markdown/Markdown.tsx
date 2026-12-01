import { memo, useMemo } from 'react'
import type { Source } from '../../services/chat/view.js'
import { toMdAst } from '../../services/markdown/parse.js'
import { applyRegexHooks, useRegexHooks } from '../../services/markdown/regexHooks.js'
import { useSettings } from '../../services/settings.js'
import { useScrollToBottom } from '../messages/scrollContext.js'
import { MarkdownAstRenderer } from './MarkdownAstRenderer.js'
import { useThrottleMarkdownRender } from './useThrottleMarkdownRender.js'
import './markdown.css'
import './highlight.css'

/**
 * 渲染链路：节流 → Regex 预处理钩子 → 解析 AST → 渲染（含安全 HTML/作用域 style/沙盒围栏）。
 * 传入 sources 时把正文里的 [citation:N] 渲染为角标。
 */
export const Markdown = memo(function Markdown({
  content,
  loading,
  cacheKey,
  className,
  disableLink,
  sources,
}: {
  content: string
  loading: boolean
  cacheKey: string
  className?: string
  disableLink: boolean
  sources?: Source[]
}) {
  const scrollToBottom = useScrollToBottom()
  const throttledMarkdown = useThrottleMarkdownRender(content, loading)
  const regexRules = useRegexHooks((state) => state.rules)
  const regexEnabled = useSettings((state) => state.regexEnabled)
  const processedMarkdown = useMemo(
    () => (throttledMarkdown ? applyRegexHooks(throttledMarkdown, 'render') : ''),
    [throttledMarkdown, regexRules, regexEnabled]
  )
  const ast = useMemo(
    () => (processedMarkdown ? toMdAst(processedMarkdown, { sources, disableLink }) : null),
    [processedMarkdown, sources, disableLink]
  )
  const scopeId = useMemo(() => cacheKey.replace(/[^a-zA-Z0-9_-]/g, '_'), [cacheKey])
  return ast ? (
    <MarkdownAstRenderer
      key={cacheKey}
      className={className}
      ast={ast}
      loading={loading}
      scopeId={scopeId}
      onUpdate={scrollToBottom}
    />
  ) : null
})
