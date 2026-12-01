/**
 * 酒馆式安全 HTML + 作用域 <style> 净化器：
 * 1. 剥离 <script>、<iframe>、<object>、<embed> 等高危节点及所有 on* 事件 / javascript: 协议；
 * 2. 将消息内 <style> 的选择器全部限定到 .${scopeClass} 下，防止样式泄露污染软件外壳。
 */

const FORBIDDEN_TAGS = new Set([
  'SCRIPT',
  'IFRAME',
  'FRAME',
  'FRAMESET',
  'OBJECT',
  'EMBED',
  'APPLET',
  'BASE',
  'META',
  'LINK',
  'NOSCRIPT',
])

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster'])

const isUnsafeUrl = (value: string): boolean => {
  const normalized = value.replace(/[\u0000-\u0020]+/g, '').toLowerCase()
  return (
    normalized.startsWith('javascript:') ||
    normalized.startsWith('vbscript:') ||
    normalized.startsWith('data:text/html')
  )
}

const cleanInlineCss = (raw: string): string =>
  raw
    .replace(/@import\b[^;]*;?/gi, '')
    .replace(/@charset\b[^;]*;?/gi, '')
    .replace(/expression\s*\([^)]*\)/gi, '')
    .replace(/-moz-binding\s*:[^;]*(;|$)/gi, '')
    .replace(/behavior\s*:[^;]*(;|$)/gi, '')
    .replace(/url\s*\(\s*['"]?\s*(?:javascript|vbscript|data:text\/html)[^)]*\)/gi, 'none')

/**
 * 轻量 CSS 作用域前缀器：把 selector { ... } 改写为 .scopeClass selector { ... }，
 * 同时正确处理 @media / @supports 嵌套和 @keyframes。
 */
export const scopeCssRules = (css: string, scopeClass: string): string => {
  const cleaned = cleanInlineCss(css)
  if (!cleaned.trim()) {
    return ''
  }
  const scopePrefix = `.${scopeClass}`

  const scopeSelectorList = (selectorText: string): string =>
    selectorText
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((sel) => {
        if (/^(from|to|\d+%)$/i.test(sel)) {
          return sel
        }
        if (/^(:root|html|body)$/i.test(sel)) {
          return scopePrefix
        }
        if (/^(:root|html|body)\b/i.test(sel)) {
          return sel.replace(/^(:root|html|body)\b/i, scopePrefix)
        }
        if (sel.includes(scopePrefix)) {
          return sel
        }
        return `${scopePrefix} ${sel}`
      })
      .join(', ')

  // 使用递归下降块扫描，保留注释外层结构，无需依赖浏览器对复杂规则的吞吐限制
  let i = 0
  const len = cleaned.length

  const parseBlock = (): string => {
    let out = ''
    let headerStart = i
    while (i < len) {
      const ch = cleaned[i]
      if (ch === '/' && cleaned[i + 1] === '*') {
        const end = cleaned.indexOf('*/', i + 2)
        i = end === -1 ? len : end + 2
        continue
      }
      if (ch === '}') {
        i += 1
        return out
      }
      if (ch === '{') {
        const header = cleaned.slice(headerStart, i).trim()
        i += 1
        if (/^@(?:media|supports|layer|container)\b/i.test(header)) {
          const inner = parseBlock()
          out += `${header} {\n${inner}\n}\n`
        } else if (/^@(?:-\w+-)?keyframes\b|^@font-face\b/i.test(header)) {
          // keyframes / font-face 内部不加类名前缀，读取到配对 } 为止
          let depth = 1
          const bodyStart = i
          while (i < len && depth > 0) {
            if (cleaned[i] === '{') depth += 1
            else if (cleaned[i] === '}') depth -= 1
            i += 1
          }
          const body = cleaned.slice(bodyStart, i - 1)
          out += `${header} {${body}}\n`
        } else {
          // 普通样式规则：读取声明体
          let depth = 1
          const bodyStart = i
          while (i < len && depth > 0) {
            if (cleaned[i] === '{') depth += 1
            else if (cleaned[i] === '}') depth -= 1
            i += 1
          }
          const body = cleaned.slice(bodyStart, i - 1)
          const scopedSel = scopeSelectorList(header)
          if (scopedSel) {
            out += `${scopedSel} {${body}}\n`
          }
        }
        headerStart = i
        continue
      }
      i += 1
    }
    return out
  }

  return parseBlock()
}

const sanitizeNode = (node: Node, scopeClass: string) => {
  if (node.nodeType === Node.COMMENT_NODE) {
    node.parentNode?.removeChild(node)
    return
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return
  }
  const el = node as Element
  const tag = el.tagName.toUpperCase()
  if (FORBIDDEN_TAGS.has(tag)) {
    el.parentNode?.removeChild(el)
    return
  }
  if (tag === 'STYLE') {
    el.textContent = scopeCssRules(el.textContent ?? '', scopeClass)
    return
  }
  // 清洗危险属性
  for (const attr of Array.from(el.attributes)) {
    const name = attr.name.toLowerCase()
    if (name.startsWith('on') || name === 'srcdoc') {
      el.removeAttribute(attr.name)
      continue
    }
    if (URL_ATTRS.has(name) && isUnsafeUrl(attr.value)) {
      el.removeAttribute(attr.name)
      continue
    }
    if (name === 'style') {
      el.setAttribute('style', cleanInlineCss(attr.value))
    }
  }
  for (const child of Array.from(el.childNodes)) {
    sanitizeNode(child, scopeClass)
  }
}

/** 将模型输出的 HTML + <style> 净化并作用域化，使其可安全渲染在消息气泡内 */
export const sanitizeScopedHtml = (html: string, scopeClass: string): string => {
  if (!html || typeof document === 'undefined') {
    return ''
  }
  const tpl = document.createElement('template')
  tpl.innerHTML = html
  for (const child of Array.from(tpl.content.childNodes)) {
    sanitizeNode(child, scopeClass)
  }
  return tpl.innerHTML
}
