import { createElement, memo, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import clsx from 'clsx'
import type {
  BlockContent,
  DefinitionContent,
  List as ListNode,
  PhrasingContent,
  Root,
  Table as TableNode,
} from 'mdast'
import { CitationLink } from '../search/CitationLink.js'
import { sanitizeScopedHtml } from '../../services/markdown/htmlSanitize.js'
import { CodeBlock } from './CodeBlock.js'
import { ImageAsLink, Link } from './Link.js'
import { InlineMath, MathBlock } from './MathFormula.js'

const HtmlBlock = memo(function HtmlBlock({
  value,
  scopeClass,
}: {
  value: string
  scopeClass: string
}) {
  const clean = useMemo(() => sanitizeScopedHtml(value, scopeClass), [value, scopeClass])
  if (!clean) {
    return null
  }
  return <div className="ds-markdown-html-block" dangerouslySetInnerHTML={{ __html: clean }} />
})

const HtmlInline = memo(function HtmlInline({
  value,
  scopeClass,
}: {
  value: string
  scopeClass: string
}) {
  if (/^<br\s*\/?>$/i.test(value)) {
    return <br />
  }
  const clean = useMemo(() => sanitizeScopedHtml(value, scopeClass), [value, scopeClass])
  if (!clean) {
    return null
  }
  return <span className="ds-markdown-html" dangerouslySetInnerHTML={{ __html: clean }} />
})

const List = memo(function List({
  node,
  loading,
  scopeClass,
}: {
  node: ListNode
  loading: boolean
  scopeClass: string
}) {
  const ListTag = node.ordered ? 'ol' : 'ul'
  return (
    <ListTag start={node.ordered ? node.start || undefined : undefined}>
      {node.children.map((child, index) => {
        // GFM: task item 的 checked 为 boolean；普通 listItem 为 null
        const checked = child.checked
        const isTaskItem = typeof checked === 'boolean'
        return (
          <li key={index} className={isTaskItem ? 'ds-markdown-task-list-item' : undefined}>
            {isTaskItem ? (
              // □ U+25A1 / ☑ U+2611
              <span className="ds-markdown-task-checkbox">{checked ? '☑  ' : '□  '}</span>
            ) : null}
            <MarkdownBlockContentOrDefinitionContent
              nodes={child.children}
              loading={loading}
              scopeClass={scopeClass}
            />
          </li>
        )
      })}
    </ListTag>
  )
})

const Table = memo(function Table({
  node,
  scopeClass,
}: {
  node: TableNode
  scopeClass: string
}) {
  const columnCount = node.children[0]?.children.length
  return (
    <div className="markdown-table-wrapper">
      <table>
        {node.children[0] ? (
          <thead>
            <tr>
              {node.children[0].children.map((cell, cellIndex) => {
                return (
                  <th key={cellIndex}>
                    <MarkdownPhrasingContent nodes={cell.children} scopeClass={scopeClass} />
                  </th>
                )
              })}
            </tr>
          </thead>
        ) : null}
        {node.children[1] ? (
          <tbody>
            {node.children.slice(1).map((row, rowIndex) => {
              const curColumnCount = row.children.length || 0
              return (
                <tr key={rowIndex}>
                  {row.children.map((cell, cellIndex) => {
                    return (
                      <td key={cellIndex}>
                        <MarkdownPhrasingContent nodes={cell.children} scopeClass={scopeClass} />
                      </td>
                    )
                  })}
                  {/* 补齐到列数 */}
                  {Array.from({ length: columnCount - curColumnCount }).map((_, idx) => (
                    <td key={`ptd_${idx}`} />
                  ))}
                </tr>
              )
            })}
          </tbody>
        ) : null}
      </table>
    </div>
  )
})

const VOID_HTML_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
])

type GroupedPhrasing =
  | { kind: 'node'; node: PhrasingContent }
  | { kind: 'html_raw'; html: string }

/** 将成对的内联 HTML 标签（如 <span style="...">文字</span>）合并为完整片段交由净化器渲染 */
const groupPhrasingNodes = (nodes: PhrasingContent[]): GroupedPhrasing[] => {
  const out: GroupedPhrasing[] = []
  let i = 0
  while (i < nodes.length) {
    const cur = nodes[i]
    if (cur.type === 'html') {
      const openMatch = /^<([a-zA-Z][\w:-]*)(?:\s[^>]*)?>$/.exec(cur.value.trim())
      const tag = openMatch?.[1]?.toLowerCase()
      if (tag && !VOID_HTML_TAGS.has(tag)) {
        let depth = 1
        let j = i + 1
        let onlyTextOrHtml = true
        while (j < nodes.length && depth > 0) {
          const item = nodes[j]
          if (item.type === 'html') {
            const v = item.value.trim()
            if (new RegExp(`^<${tag}(?:\\s[^>]*)?>$`, 'i').test(v)) {
              depth += 1
            } else if (new RegExp(`^</${tag}\\s*>$`, 'i').test(v)) {
              depth -= 1
              if (depth === 0) break
            }
          } else if (item.type !== 'text') {
            onlyTextOrHtml = false
          }
          j += 1
        }
        if (depth === 0 && onlyTextOrHtml) {
          const raw = nodes
            .slice(i, j + 1)
            .map((item) => (item.type === 'html' || item.type === 'text' ? item.value : ''))
            .join('')
          out.push({ kind: 'html_raw', html: raw })
          i = j + 1
          continue
        }
      }
    }
    out.push({ kind: 'node', node: cur })
    i += 1
  }
  return out
}

const MarkdownPhrasingContent = memo(function MarkdownPhrasingContent({
  nodes,
  scopeClass,
}: {
  nodes: PhrasingContent[]
  scopeClass: string
}) {
  const grouped = useMemo(() => groupPhrasingNodes(nodes), [nodes])
  return (
    <>
      {grouped.map((entry, index) =>
        entry.kind === 'html_raw' ? (
          <HtmlInline key={index} value={entry.html} scopeClass={scopeClass} />
        ) : (
          <MarkdownPhrasingContentItem key={index} node={entry.node} scopeClass={scopeClass} />
        )
      )}
    </>
  )
})

const MarkdownPhrasingContentItem = memo(function MarkdownPhrasingContentItem({
  node,
  scopeClass,
}: {
  node: PhrasingContent
  scopeClass: string
}) {
  switch (node.type) {
    case 'inlineMath':
      return <InlineMath value={node.value} />
    case 'break':
      return <br />
    case 'emphasis':
      return (
        <em>
          <MarkdownPhrasingContent nodes={node.children} scopeClass={scopeClass} />
        </em>
      )
    case 'image':
      return <ImageAsLink node={node} />
    case 'html':
      return <HtmlInline value={node.value} scopeClass={scopeClass} />
    case 'inlineCode':
      return <code>{node.value}</code>
    case 'link':
      return (
        <Link node={node}>
          <MarkdownPhrasingContent nodes={node.children} scopeClass={scopeClass} />
        </Link>
      )
    case 'strong':
      return (
        <strong>
          <MarkdownPhrasingContent nodes={node.children} scopeClass={scopeClass} />
        </strong>
      )
    case 'text':
      return <TextContent>{node.value}</TextContent>
    case 'citation':
      return <CitationLink source={node.source} />
    default:
      // 删除线、脚注、引用式链接已在解析时换成文本
      return null
  }
})

// 按 \n 拆行插 <br>：源文每个换行（含软换行）都渲染为视觉换行
const TextContent = memo(function TextContent({ children }: { children: string }) {
  const result: ReactNode[] = []
  children.split(/\r?\n/).forEach((line, index) => {
    result.push(<span key={index + 's'}>{line}</span>, <br key={index + 'br'} />)
  })
  result.pop()
  return result
})

const MarkdownBlockContentOrDefinitionContent = memo(
  function MarkdownBlockContentOrDefinitionContent({
    nodes,
    loading,
    scopeClass,
  }: {
    nodes: Array<BlockContent | DefinitionContent>
    loading: boolean
    scopeClass: string
  }) {
    return nodes.map((node, index) => {
      switch (node.type) {
        case 'math':
          return <MathBlock key={index} value={node.value} />
        case 'thematicBreak':
          return <hr key={index} />
        case 'blockquote':
          return (
            <blockquote key={index}>
              <MarkdownBlockContentOrDefinitionContent
                nodes={node.children}
                loading={loading}
                scopeClass={scopeClass}
              />
            </blockquote>
          )
        case 'html':
          return <HtmlBlock key={index} value={node.value} scopeClass={scopeClass} />
        case 'heading':
          return node.children.length === 0
            ? null
            : createElement(
                `h${node.depth}`,
                { key: index },
                <MarkdownPhrasingContent nodes={node.children} scopeClass={scopeClass} />
              )
        case 'paragraph':
          return (
            <p key={index} className="ds-markdown-paragraph">
              <MarkdownPhrasingContent nodes={node.children} scopeClass={scopeClass} />
            </p>
          )
        case 'code':
          return (
            <CodeBlock
              key={index}
              code={node.value}
              infostring={node.lang || 'text'}
              loading={loading}
            />
          )
        case 'table':
          return <Table node={node} key={index} scopeClass={scopeClass} />
        case 'list':
          return <List key={index} node={node} loading={loading} scopeClass={scopeClass} />
        default:
          // 脚注与定义已在解析时换成段落
          return null
      }
    })
  }
)

export const MarkdownAstRenderer = memo(function MarkdownAstRenderer({
  ast,
  onUpdate,
  className,
  loading = false,
  scopeId = 'global',
}: {
  ast: Root
  className?: string
  loading?: boolean
  scopeId?: string
  /**
   * layoutEffect 之后触发 -> 进行页面滚动
   */
  onUpdate: () => void
}) {
  const onUpdateRef = useRef<() => void>(() => 0)
  onUpdateRef.current = onUpdate
  useLayoutEffect(() => {
    onUpdateRef.current()
  }, [ast.children])

  const scopeClass = `fs-msg-scope-${scopeId}`

  return useMemo(
    () => (
      <div className={clsx('ds-markdown', scopeClass, className)}>
        {/* 解析器在根节点下产出块级内容。 */}
        <MarkdownBlockContentOrDefinitionContent
          nodes={ast.children as Array<BlockContent | DefinitionContent>}
          loading={loading}
          scopeClass={scopeClass}
        />
      </div>
    ),
    [className, scopeClass, ast.children, loading]
  )
})
