import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { isDeepSeekSearchConfigured } from '../../services/search/index.js'
import { refreshModels } from '../../services/api/models.js'
import { probeThinkingSupport } from '../../services/api/thinking.js'
import {
  DEFAULT_API_ORIGIN,
  setAllowChatThemeTools,
  setApiFormat,
  setApiOrigin,
  setRegexEnabled,
  setSearchApiKey,
  setSearchProvider,
  useSettings,
  type ApiFormat,
  type SearchProvider,
} from '../../services/settings.js'
import {
  removeRegexRule,
  toggleRegexRule,
  useRegexHooks,
} from '../../services/markdown/regexHooks.js'
import { openWorkshopSession } from '../../services/chat/store.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import styles from './Settings.module.css'

/** API 地址、协议格式与 DeepSeek 独立搜索设置（模型列表从接口热加载，无需手输） */
export const ProviderSettings = () => {
  const t = useTranslate()
  const apiOrigin = useSettings((state) => state.apiOrigin)
  const apiFormat = useSettings((state) => state.apiFormat)
  const apiKey = useSettings((state) => state.apiKey)
  const searchProvider = useSettings((state) => state.searchProvider)
  const searchApiKey = useSettings((state) => state.searchApiKey)
  const searchReady =
    searchProvider !== 'none' &&
    (Boolean(searchApiKey?.trim()) || (apiOrigin.includes('deepseek') && Boolean(apiKey?.trim())))

  const [originDraft, setOriginDraft] = useState(apiOrigin)
  const [searchKeyDraft, setSearchKeyDraft] = useState(searchApiKey ?? '')
  const [probing, setProbing] = useState(false)
  const [probeTip, setProbeTip] = useState<string | null>(null)

  /**
   * 保存地址后自动探一次：
   * 先 GET /v1/models 验证地址与 Key（零 token），通了再拿前几个模型试思考写法。
   * 用 ref 去重，避免 onBlur 与回车各触发一次、连打两遍请求。
   */
  const lastProbedRef = useRef('')
  const runProbe = useCallback(
    async (origin: string, key: string | null, format: ApiFormat) => {
      const fingerprint = `${origin}::${key ?? ''}::${format}`
      if (lastProbedRef.current === fingerprint) {
        return
      }
      lastProbedRef.current = fingerprint
      if (!key?.trim()) {
        setProbeTip(t('settingsProbeNoKey'))
        return
      }
      setProbing(true)
      setProbeTip(null)
      try {
        const modelIds = (await refreshModels(key, true, origin).catch(() => [])).map((item) => item.id)
        const outcome = await probeThinkingSupport(origin, key, modelIds)
        setProbeTip(
          outcome.modelsOk
            ? `${t('settingsProbeSummary', { count: outcome.modelCount })} · ${outcome.message}`
            : outcome.message
        )
      } finally {
        setProbing(false)
      }
    },
    [t]
  )

  useEffect(() => {
    if (apiKey?.trim() && probeTip === t('settingsProbeNoKey')) {
      void runProbe(apiOrigin, apiKey, apiFormat)
    }
  }, [apiKey, apiOrigin, apiFormat, probeTip, runProbe, t])

  const commitOrigin = () => {
    setApiOrigin(originDraft)
    const nextOrigin = useSettings.getState().apiOrigin
    setOriginDraft(nextOrigin)
    const key = useSettings.getState().apiKey
    if (!key) {
      void refreshModels(undefined, true, nextOrigin)
    }
    void runProbe(nextOrigin, key, useSettings.getState().apiFormat)
  }

  return (
    <>
      <div className={styles.cell} data-fs-area="settings-cell">
        <div className={styles.apiKey}>
          <div className={styles.label}>{t('settingsApiOrigin')}</div>
          <div className={styles.apiKeyInput}>
            <input
              type="url"
              placeholder={DEFAULT_API_ORIGIN}
              autoComplete="off"
              spellCheck={false}
              value={originDraft}
              onChange={(event) => setOriginDraft(event.target.value)}
              onBlur={commitOrigin}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  commitOrigin()
                  showToast({ key: 'settingsSavedToast' })
                }
              }}
            />
            {originDraft !== apiOrigin ? (
              <>
                <span className={styles.divider} />
                <button
                  type="button"
                  className={styles.confirm}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    commitOrigin()
                    showToast({ key: 'settingsSavedToast' })
                  }}
                >
                  {t('confirm')}
                </button>
              </>
            ) : null}
          </div>
          {probeTip || probing ? (
            <div className={styles.probeTip} data-fs-area="settings-probe-tip">
              {probing ? t('settingsProbeRunning') : probeTip}
            </div>
          ) : null}
        </div>
      </div>

      <div className={styles.cell} data-fs-area="settings-cell">
        <div className={styles.row}>
          <div className={styles.text}>
            <div className={styles.label}>{t('settingsApiFormat')}</div>
          </div>
          <Select
            ariaLabel={t('settingsApiFormat')}
            className={styles.select}
            value={apiFormat}
            options={[
              { value: 'openai', label: t('settingsApiFormatOpenAI') },
              { value: 'anthropic', label: t('settingsApiFormatAnthropic') },
            ]}
            onChange={(val) => setApiFormat(val as ApiFormat)}
          />
        </div>
      </div>

      <div className={styles.cell} data-fs-area="settings-cell">
        <div className={styles.row}>
          <div className={styles.text}>
            <div className={styles.label}>{t('settingsSearchProvider')}</div>
            <div className={styles.description}>{t('settingsSearchDeepSeekDesc')}</div>
          </div>
          <Select
            ariaLabel={t('settingsSearchProvider')}
            className={styles.select}
            value={searchProvider}
            options={[
              { value: 'deepseek', label: t('settingsSearchDeepSeek') },
              { value: 'none', label: t('settingsSearchNone') },
            ]}
            onChange={(val) => setSearchProvider(val as SearchProvider)}
          />
        </div>
      </div>

      {searchProvider === 'deepseek' ? (
        <div className={styles.cell} data-fs-area="settings-cell">
          <div className={styles.apiKey}>
            <div className={styles.label}>{t('settingsSearchKey')}</div>
            <div className={styles.apiKeyInput}>
              <input
                type="password"
                placeholder={t('settingsSearchKeyPlaceholder')}
                autoComplete="off"
                spellCheck={false}
                value={searchKeyDraft}
                onChange={(event) => {
                  const val = event.target.value
                  setSearchKeyDraft(val)
                  setSearchApiKey(val)
                }}
              />
            </div>
            {!searchReady && !isDeepSeekSearchConfigured() ? (
              <div className={styles.description}>{t('settingsSearchInactiveHint')}</div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  )
}

/** 外观子页：仅保留「创意工坊」入口（与上方已保存皮肤切换器专注视觉，不被对话规则打扰） */
export const StudioAppearanceSettings = ({ onCloseSettings }: { onCloseSettings: () => void }) => {
  const t = useTranslate()

  return (
    <div className={styles.cell} data-fs-area="settings-cell">
      <div className={styles.row}>
        <div className={styles.text}>
          <div className={styles.label}>{t('themeWorkshopTitle')}</div>
          <div className={styles.description}>{t('themeWorkshopDesc')}</div>
        </div>
        <Button
          size="m"
          onClick={() => {
            openWorkshopSession()
            onCloseSettings()
          }}
        >
          {t('themeOpenWorkshop')}
        </Button>
      </div>
    </div>
  )
}

/** 个性化子页：对话级换肤能力开关 + 持久化 HTML/Regex 渲染模板管理 */
export const PersonalizeExtensions = () => {
  const t = useTranslate()
  const allowChatThemeTools = useSettings((state) => state.allowChatThemeTools)
  const regexEnabled = useSettings((state) => state.regexEnabled)
  const rules = useRegexHooks((state) => state.rules)

  return (
    <>
      <div className={styles.cell} data-fs-area="settings-cell">
        <div className={styles.row}>
          <div className={styles.text}>
            <div className={styles.label}>{t('themeAllowInChat')}</div>
            <div className={styles.description}>{t('themeAllowInChatDesc')}</div>
          </div>
          <Select
            ariaLabel={t('themeAllowInChat')}
            className={styles.select}
            value={allowChatThemeTools ? 'on' : 'off'}
            options={[
              { value: 'on', label: t('switchOn') },
              { value: 'off', label: t('switchOff') },
            ]}
            onChange={(val) => setAllowChatThemeTools(val === 'on')}
          />
        </div>
      </div>

      <div className={styles.cell} data-fs-area="settings-cell">
        <div className={styles.row}>
          <div className={styles.text}>
            <div className={styles.label}>{t('regexHookTitle')}</div>
            <div className={styles.description}>
              {t('regexHookDesc', { count: rules.length })}
            </div>
          </div>
          <Select
            ariaLabel={t('regexHookTitle')}
            className={styles.select}
            value={regexEnabled ? 'on' : 'off'}
            options={[
              { value: 'on', label: t('switchOn') },
              { value: 'off', label: t('switchOff') },
            ]}
            onChange={(val) => setRegexEnabled(val === 'on')}
          />
        </div>
        {rules.length === 0 ? (
          <div className={styles.description} style={{ marginTop: 8 }}>
            {t('renderTemplateEmptyHint')}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
            {rules.map((rule) => (
              <div
                key={rule.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: '1px solid var(--fs-border-color, var(--dsw-alias-border-l2))',
                  background: 'var(--fs-card-bg, var(--dsw-alias-bg-layer-2))',
                }}
              >
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className={styles.label} style={{ fontSize: 13 }}>
                    {rule.name}{' '}
                    {rule.tagName ? (
                      <span style={{ opacity: 0.65, fontSize: 12 }}>{`<${rule.tagName}>`}</span>
                    ) : null}
                  </div>
                  {rule.description || rule.promptHint ? (
                    <div className={styles.description} style={{ fontSize: 12 }}>
                      {rule.description || rule.promptHint}
                    </div>
                  ) : null}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  <Button
                    size="s"
                    variant={rule.enabled ? 'primary' : 'outlined'}
                    onClick={() => toggleRegexRule(rule.id)}
                  >
                    {t(rule.enabled ? 'renderTemplateEnabled' : 'renderTemplateDisabled')}
                  </Button>
                  <Button
                    size="s"
                    variant="dangerOutlined"
                    onClick={() => removeRegexRule(rule.id)}
                  >
                    {t('delete')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
