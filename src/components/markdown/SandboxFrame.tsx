import { memo, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTheme } from '../../app/theme.js'
import { useTranslate } from '../../i18n/index.js'
import styles from './SandboxFrame.module.css'

const THEME_VAR_NAMES = [
  '--dsw-alias-bg-base',
  '--dsw-alias-bg-layer-2',
  '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary',
  '--dsw-alias-brand-primary',
  '--dsw-alias-border-l2',
  '--dsw-specific-bubble',
  '--dsw-font-family',
  '--fs-chat-bg',
  '--fs-user-bubble-bg',
  '--fs-user-bubble-color',
  '--fs-assistant-bubble-bg',
  '--fs-assistant-bubble-color',
  '--fs-accent-color',
] as const

const readThemeCssVars = (): string => {
  if (typeof document === 'undefined') {
    return ''
  }
  const computed = getComputedStyle(document.body)
  return THEME_VAR_NAMES.map((name) => {
    const val = computed.getPropertyValue(name).trim()
    return val ? `${name}: ${val};` : ''
  })
    .filter(Boolean)
    .join('\n')
}

const buildSandboxDoc = (code: string, isSvg: boolean, theme: 'light' | 'dark', frameId: string) => {
  const vars = readThemeCssVars()
  const bodyHtml = isSvg ? `<div class="fs-svg-wrap">${code}</div>` : code
  const looksLikeFullDoc = !isSvg && /<!doctype|<html[\s>]/i.test(code)

  const bridgeScript = `<script>
(function(){
  var fid = ${JSON.stringify(frameId)};
  function report(){
    var h = Math.max(document.documentElement.scrollHeight || 0, document.body ? document.body.scrollHeight : 0);
    if (h > 0 && window.parent) {
      window.parent.postMessage({ type: 'fs-sandbox-height', id: fid, height: Math.min(Math.max(h + 4, 84), 560) }, '*');
    }
  }
  if (typeof ResizeObserver !== 'undefined') {
    var ro = new ResizeObserver(report);
    ro.observe(document.documentElement);
    if (document.body) ro.observe(document.body);
  }
  window.addEventListener('load', report);
  setTimeout(report, 60);
  setTimeout(report, 300);
})();
</script>`

  const baseHead = `<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
:root { color-scheme: ${theme}; ${vars} }
html, body {
  margin: 0;
  padding: 0;
  font-family: var(--dsw-font-family, system-ui, sans-serif);
  color: var(--dsw-alias-label-primary, #111);
  background: transparent;
  overflow-x: auto;
}
.fs-svg-wrap { display: flex; justify-content: center; padding: 10px; }
.fs-svg-wrap svg { max-width: 100%; height: auto; }
</style>`

  if (looksLikeFullDoc) {
    // 完整 HTML 文档：注入主题变量与高度回传脚本，依然受 iframe sandbox 隔离（无 allow-same-origin）
    const injected = `${baseHead}${bridgeScript}`
    if (/<\/head>/i.test(code)) {
      return code.replace(/<\/head>/i, `${injected}</head>`)
    }
    return `${injected}${code}`
  }

  return `<!DOCTYPE html>
<html class="${theme}"${theme === 'dark' ? ' data-ds-dark-theme="dark"' : ''}>
<head>${baseHead}</head>
<body>${bodyHtml}${bridgeScript}</body>
</html>`
}

/**
 * 隔离沙盒交互围栏渲染器：
 * 使用 <iframe sandbox="allow-scripts">（严格不给 allow-same-origin），
 * 模型输出的 HTML/UI/JS 卡片或整区重绘代码可安全运行交互逻辑，绝不触碰主域 localStorage 里的 API Key。
 */
export const SandboxFrame = memo(function SandboxFrame({
  code,
  kind,
  loading = false,
}: {
  code: string
  kind: 'html' | 'ui' | 'svg'
  loading?: boolean
}) {
  const t = useTranslate()
  const theme = useTheme()
  const frameId = useId()
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(180)

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) {
        return
      }
      const data = event.data as { type?: unknown; id?: unknown; height?: unknown } | null
      if (
        data &&
        data.type === 'fs-sandbox-height' &&
        data.id === frameId &&
        typeof data.height === 'number' &&
        Number.isFinite(data.height)
      ) {
        setHeight(Math.min(Math.max(Math.ceil(data.height), 84), 560))
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [frameId])

  const srcDoc = useMemo(
    () => (loading ? '' : buildSandboxDoc(code, kind === 'svg', theme, frameId)),
    [code, kind, theme, frameId, loading]
  )

  if (loading) {
    return <div className={styles.streamingHint}>{t('sandboxStreamingHint')}</div>
  }

  return (
    <div className={styles.container} data-fs-area="sandbox-frame">
      <iframe
        ref={iframeRef}
        className={styles.frame}
        style={{ height: `${height}px` }}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        title={`sandbox-${kind}`}
        srcDoc={srcDoc}
      />
    </div>
  )
})
