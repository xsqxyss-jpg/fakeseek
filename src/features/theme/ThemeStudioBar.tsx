import { useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import {
  exitWorkshopSession,
  openWorkshopSession,
  useChatStore,
} from '../../services/chat/store.js'
import { IconChevronRightOutline14 } from '../../components/base/icons.js'
import { IconMoreCircleOutline24 } from '../../components/base/iconsExtra.js'
import { toggleMorePanel, useMorePanel } from '../../components/chatInput/morePanelState.js'
import { showToast } from '../../components/base/toastState.js'
import {
  deleteThemeSnapshot,
  getSavedThemes,
  restoreDefaultTheme,
  saveActiveTheme,
  switchThemeVersion,
  useThemeStudio,
} from './apply.js'
import styles from './ThemeStudioBar.module.css'

/**
 * 双模式主题工作台组件：
 * - mode="workshop"：渲染在创意工坊顶部的高质感 Studio 工作台（返回按钮 + 皮肤下拉切会话 + 保存成品 + 模型快捷开关 + 草稿回退）
 * - mode="settings"：渲染在「设置 → 外观」里的极简已保存皮肤切换器（无草稿杂音，一键换肤或点进工坊精修）
 */
export const ThemeStudioBar = ({
  mode = 'settings',
  onCloseSettings,
}: {
  mode?: 'workshop' | 'settings'
  onCloseSettings?: () => void
}) => {
  const t = useTranslate()
  const versions = useThemeStudio((state) => state.versions)
  const activeId = useThemeStudio((state) => state.activeId)
  const activeSessionId = useChatStore((state) => state.activeId)
  const moreOpen = useMorePanel((state) => state.open)

  const [savingName, setSavingName] = useState('')
  const [namingOpen, setNamingOpen] = useState(false)

  const savedThemes = getSavedThemes(versions)
  const drafts = versions.filter((item) => item.id !== 'default' && item.saved === false)
  const active = versions.find((item) => item.id === activeId) ?? savedThemes[0]
  const isUnsavedDraft = Boolean(active && active.id !== 'default' && active.saved === false)

  const handleOpenSave = () => {
    setSavingName(active && active.id !== 'default' ? active.name : '')
    setNamingOpen((prev) => !prev)
  }

  const handleConfirmSave = () => {
    const saved = saveActiveTheme({
      name: savingName.trim() || active?.name,
      workshopSessionId: mode === 'workshop' && activeSessionId ? activeSessionId : undefined,
    })
    if (saved) {
      setNamingOpen(false)
      showToast({ key: 'themeSavedToast', params: { name: saved.name } })
    }
  }

  if (mode === 'workshop') {
    return (
      <header className={styles.studioBar} data-fs-area="workshop-header">
        <div className={styles.studioTopRow}>
          <button
            type="button"
            className={styles.studioBackBtn}
            onClick={() => exitWorkshopSession()}
          >
            <span style={{ display: 'inline-flex', transform: 'rotate(180deg)' }}>
              <IconChevronRightOutline14 />
            </span>
            <span>{t('back')}</span>
          </button>

          <div className={styles.studioTitleWrap}>
            <span className={styles.studioEyebrow}>{t('themeWorkshopBadge')}</span>
            <select
              aria-label={t('themeSwitchSkinLabel')}
              className={styles.studioSelect}
              value={isUnsavedDraft ? '__draft__' : active?.id ?? 'default'}
              onChange={(event) => {
                const val = event.target.value
                if (val === '__new__') {
                  openWorkshopSession(undefined, true)
                } else if (val !== '__draft__') {
                  openWorkshopSession(val, false)
                }
              }}
            >
              {isUnsavedDraft ? (
                <option value="__draft__">
                  {t('themeDraftPrefix')} · {active?.name}
                </option>
              ) : null}
              {savedThemes.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.id === 'default' ? t('themeDefaultName') : `${item.name} (v${item.version})`}
                </option>
              ))}
              <option value="__new__">+ {t('themeNewSkinOption')}</option>
            </select>
          </div>

          <div className={styles.studioActions}>
            {active && active.id !== 'default' ? (
              <button
                type="button"
                className={clsx(styles.studioSaveBtn, isUnsavedDraft && styles.studioSavePulse)}
                onClick={handleOpenSave}
              >
                <span>{isUnsavedDraft ? t('themeSaveBtn') : t('themeRenameSaveBtn')}</span>
              </button>
            ) : null}
            <button
              type="button"
              className={styles.studioIconBtn}
              aria-label={t('moreOptions')}
              aria-expanded={moreOpen}
              onClick={toggleMorePanel}
            >
              <IconMoreCircleOutline24 />
            </button>
          </div>
        </div>

        {namingOpen ? (
          <div className={styles.savePromptRow}>
            <input
              type="text"
              className={styles.saveNameInput}
              value={savingName}
              placeholder={t('themeSaveNamePlaceholder')}
              onChange={(event) => setSavingName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  handleConfirmSave()
                }
              }}
            />
            <button type="button" className={styles.studioSaveBtn} onClick={handleConfirmSave}>
              {t('confirm')}
            </button>
            <button
              type="button"
              className={styles.resetBtn}
              onClick={() => setNamingOpen(false)}
            >
              {t('cancel')}
            </button>
          </div>
        ) : null}

        <div className={styles.studioMetaRow} data-fs-area="theme-studio-bar">
          <div className={styles.titleGroup}>
            <span className={styles.badge}>
              {isUnsavedDraft ? t('themeDraftBadge') : `v${active?.version ?? 1}`}
            </span>
            <span className={styles.title}>
              {active?.id === 'default' ? t('themeDefaultName') : active?.name}
            </span>
          </div>
          <div className={styles.metaBtns}>
            <button
              type="button"
              className={styles.resetBtn}
              onClick={() => openWorkshopSession(undefined, true)}
            >
              <span>+ {t('themeNewSkinOption')}</span>
            </button>
            <button
              type="button"
              className={styles.resetBtn}
              disabled={activeId === 'default'}
              onClick={() => restoreDefaultTheme()}
            >
              {t('themeRestoreDefault')}
            </button>
          </div>
        </div>

        {drafts.length > 0 ? (
          <div className={styles.chips}>
            {drafts.map((item) => {
              const isCurrent = item.id === activeId
              return (
                <div
                  key={item.id}
                  className={clsx(styles.chip, isCurrent && styles.chipActive)}
                  role="button"
                  tabIndex={0}
                  onClick={() => switchThemeVersion(item.id)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      switchThemeVersion(item.id)
                    }
                  }}
                >
                  <span>
                    {t('themeDraftPrefix')} v{item.version} · {item.name}
                  </span>
                  <button
                    type="button"
                    className={styles.chipDelete}
                    aria-label={t('delete')}
                    onClick={(event) => {
                      event.stopPropagation()
                      deleteThemeSnapshot(item.id)
                    }}
                  >
                    ×
                  </button>
                </div>
              )
            })}
          </div>
        ) : null}
      </header>
    )
  }

  return (
    <div className={styles.bar} data-fs-area="theme-studio-bar">
      <div className={styles.header}>
        <div className={styles.titleGroup}>
          <span className={styles.badge}>v{active?.version ?? 1}</span>
          <span className={styles.title}>
            {t('themeActiveLabel')}:{' '}
            {active?.id === 'default' ? t('themeDefaultName') : (active?.name ?? t('themeDefaultName'))}
          </span>
        </div>
        <div className={styles.metaBtns}>
          {isUnsavedDraft ? (
            <button type="button" className={styles.studioSaveBtn} onClick={handleOpenSave}>
              {t('themeSaveBtn')}
            </button>
          ) : null}
          <button
            type="button"
            className={styles.resetBtn}
            disabled={activeId === 'default'}
            onClick={() => restoreDefaultTheme()}
          >
            {t('themeRestoreDefault')}
          </button>
        </div>
      </div>

      {namingOpen && isUnsavedDraft ? (
        <div className={styles.savePromptRow}>
          <input
            type="text"
            className={styles.saveNameInput}
            value={savingName}
            placeholder={t('themeSaveNamePlaceholder')}
            onChange={(event) => setSavingName(event.target.value)}
          />
          <button type="button" className={styles.studioSaveBtn} onClick={handleConfirmSave}>
            {t('confirm')}
          </button>
        </div>
      ) : null}

      <div className={styles.chips}>
        {savedThemes.map((item) => {
          const isCurrent = item.id === activeId
          return (
            <div
              key={item.id}
              className={clsx(styles.chip, isCurrent && styles.chipActive)}
              role="button"
              tabIndex={0}
              title={item.summary || item.name}
              onClick={() => switchThemeVersion(item.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  switchThemeVersion(item.id)
                }
              }}
            >
              <span>
                {item.id === 'default' ? t('themeDefaultName') : `${item.name} · v${item.version}`}
              </span>
              {item.id !== 'default' ? (
                <>
                  <button
                    type="button"
                    className={styles.chipEdit}
                    title={t('themeEditInWorkshop')}
                    aria-label={t('themeEditInWorkshop')}
                    onClick={(event) => {
                      event.stopPropagation()
                      openWorkshopSession(item.id, false)
                      onCloseSettings?.()
                    }}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    className={styles.chipDelete}
                    aria-label={t('delete')}
                    onClick={(event) => {
                      event.stopPropagation()
                      deleteThemeSnapshot(item.id)
                    }}
                  >
                    ×
                  </button>
                </>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}
