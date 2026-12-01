import { useTranslate } from '../../i18n/index.js'
import { memo, useEffect, useMemo, useReducer, useState } from 'react'
import Prism from 'prismjs'
import {
  getHighlightLang,
  isHighlightLoaded,
  loadHighlight,
} from '../../services/markdown/highlight.js'
import { IconCheckOutline16, IconCopyOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import { copyText } from '../../utils/clipboard.js'
import { applyThemeSnapshot } from '../../features/theme/apply.js'
import { saveCodeBlockAsTemplate } from '../../services/markdown/regexHooks.js'
import { MermaidDiagram } from './MermaidDiagram.js'
import { SandboxFrame } from './SandboxFrame.js'
import styles from './CodeBlock.module.css'

/** 代码块标题栏：左侧语言名/视图切换，右侧复制/一键应用主题 */
const CodeInfoRow = ({
  code,
  infostring,
  showPreview,
  onTogglePreview,
  isThemeCss,
  sandboxKind,
}: {
  code: string
  infostring: string
  showPreview: boolean
  onTogglePreview?: () => void
  isThemeCss?: boolean
  sandboxKind?: 'html' | 'ui' | 'svg' | null
}) => {
  const t = useTranslate()
  const [copied, setCopied] = useState(false)
  return (
    <div className={styles.container}>
      {onTogglePreview ? (
        <div className="md-code-block-switch" aria-label={t('mermaidSwitchLabel')}>
          <button
            type="button"
            className={styles.button}
            aria-pressed={showPreview}
            onClick={() => !showPreview && onTogglePreview()}
          >
            {t('codePreviewTab')}
          </button>
          <button
            type="button"
            className={styles.button}
            aria-pressed={!showPreview}
            onClick={() => showPreview && onTogglePreview()}
          >
            {t('mermaidCode')}
          </button>
        </div>
      ) : (
        <span className={styles.name}>{infostring}</span>
      )}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        {isThemeCss ? (
          <button
            type="button"
            className={styles.button}
            onClick={() => {
              const res = applyThemeSnapshot({ name: t('themeFenceDefaultName'), css: code })
              if (res.ok && res.snapshot) {
                showToast({
                  key: 'themeAppliedToast',
                  params: { name: res.snapshot.name, version: res.snapshot.version },
                })
              }
            }}
          >
            <span>{t('themeApplyAction')}</span>
          </button>
        ) : null}
        {sandboxKind ? (
          <button
            type="button"
            className={styles.button}
            data-fs-area="btn-save-template"
            onClick={() => {
              const saved = saveCodeBlockAsTemplate({ code, kind: sandboxKind })
              showToast({
                key: 'templateSavedToast',
                params: { name: saved.name },
              })
            }}
          >
            <span>{t('templateSaveAction')}</span>
          </button>
        ) : null}
        <button
          type="button"
          className={styles.button}
          onClick={async () => {
            if (!(await copyText(code))) {
              showToast({ key: 'copyFailed' })
              return
            }
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          }}
        >
          {copied ? <IconCheckOutline16 /> : <IconCopyOutline16 />}
          <span>{t(copied ? 'copied' : 'copy')}</span>
        </button>
      </div>
    </div>
  )
}

/** 代码块：支持 Mermaid 图表、html/ui/svg 隔离沙盒交互围栏及 theme-css 一键换肤 */
export const CodeBlock = memo(function CodeBlock({
  code,
  infostring,
  loading = false,
}: {
  code: string
  infostring: string
  loading?: boolean
}) {
  const lower = infostring.toLowerCase()
  const isMermaid = lower === 'mermaid'
  const sandboxKind: 'html' | 'ui' | 'svg' | null =
    lower === 'html'
      ? 'html'
      : lower === 'ui' || lower === 'fakeseek-ui'
        ? 'ui'
        : lower === 'svg'
          ? 'svg'
          : null
  const isThemeCss = lower === 'theme-css' || lower === 'fakeseek-theme'
  const supportsPreview = isMermaid || sandboxKind !== null
  const [showPreview, setShowPreview] = useState(true)
  // 语言包注册在全局 Prism 上，每次渲染直接判断；加载完成后触发一次重渲染
  const rerender = useReducer((n: number) => n + 1, 0)[1]
  const lang = getHighlightLang(infostring)
  const loaded = lang !== null && isHighlightLoaded(lang)
  useEffect(() => {
    if (lang === null || loaded) {
      return
    }
    let unmounted = false
    loadHighlight(lang).then(() => {
      if (!unmounted) {
        rerender()
      }
    })
    return () => {
      unmounted = true
    }
  }, [lang, loaded, rerender])
  const renderedHtml = useMemo(() => {
    const name = lang !== null && loaded ? lang : 'plaintext'
    return Prism.highlight(code, Prism.languages[name], name)
  }, [code, lang, loaded])
  return (
    <div className="md-code-block" data-fs-area="code-block">
      <div className="md-code-block-banner">
        <CodeInfoRow
          code={code}
          infostring={infostring}
          showPreview={showPreview}
          onTogglePreview={supportsPreview ? () => setShowPreview((show) => !show) : undefined}
          isThemeCss={isThemeCss}
          sandboxKind={sandboxKind}
        />
      </div>
      {isMermaid && showPreview ? (
        <MermaidDiagram code={code} loading={loading} />
      ) : sandboxKind && showPreview ? (
        <SandboxFrame code={code} kind={sandboxKind} loading={loading} />
      ) : (
        <pre dangerouslySetInnerHTML={{ __html: renderedHtml }}></pre>
      )}
    </div>
  )
})
