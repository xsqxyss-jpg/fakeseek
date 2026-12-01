import type { ReactNode } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { useThemeStudio } from '../../features/theme/apply.js'
import { resolveThemeLayout, type HeaderSlotKey } from '../../features/theme/layout.js'
import { newChat } from '../../services/chat/store.js'
import { setVoiceMuted, useSettings } from '../../services/settings.js'
import { stopReadAloud } from '../../services/speech/readAloud.js'
import { ViewportDebugPanel, useViewportDebug } from '../../app/viewportDebug.js'
import { IconMenuOutline20 } from '../base/icons.js'
import {
  IconMoreCircleOutline24,
  IconPlusCircleOutline20,
  IconSpeakerMuteOutline20,
  IconSpeakerOutline20,
} from '../base/iconsExtra.js'
import { IconButton } from '../base/IconButton.js'
import { showToast } from '../base/toastState.js'
import { toggleMorePanel, useMorePanel } from '../chatInput/morePanelState.js'
import { openMobileSider } from '../sider/mobileSiderState.js'
import styles from './MobileHeader.module.css'

/** 移动端顶栏：按主题 layout.headerOrder 动态排列（菜单/更多/标题/静音/新建）。 */
export const MobileHeader = ({ title }: { title?: string }) => {
  const t = useTranslate()
  const voiceMuted = useSettings((state) => state.voiceMuted)
  const moreOpen = useMorePanel((state) => state.open)
  const rawLayout = useThemeStudio(
    (state) => state.versions.find((v) => v.id === state.activeId)?.layout
  )
  const { headerOrder } = resolveThemeLayout(rawLayout)
  // 长按顶栏 3 秒弹出键盘视口调试面板（远程排障用，平时无感）
  const { debugProps, visible, hide } = useViewportDebug()
  const toggleMute = () => {
    const next = !voiceMuted
    if (next) {
      stopReadAloud()
    }
    setVoiceMuted(next)
    showToast({ key: next ? 'voiceMuteOn' : 'voiceMuteOff' })
  }

  const slots: Record<HeaderSlotKey, ReactNode> = {
    menu: (
      <IconButton
        key="menu"
        size="xl"
        tone="primary"
        icon={<IconMenuOutline20 />}
        aria-label={t('expandSiderbarButton')}
        onClick={openMobileSider}
      />
    ),
    more: (
      <IconButton
        key="more"
        size="xl"
        tone="primary"
        icon={<IconMoreCircleOutline24 />}
        aria-label={t('moreOptions')}
        aria-expanded={moreOpen}
        onClick={toggleMorePanel}
      />
    ),
    title:
      title === undefined ? (
        <div key="title" className={styles.spacer} />
      ) : (
        <div key="title" className={styles.title} data-fs-area="header-title">
          {title}
        </div>
      ),
    mute: (
      <IconButton
        key="mute"
        size="xl"
        tone="primary"
        icon={voiceMuted ? <IconSpeakerMuteOutline20 /> : <IconSpeakerOutline20 />}
        aria-label={t(voiceMuted ? 'voiceMuteOn' : 'voiceMuteOff')}
        onClick={toggleMute}
      />
    ),
    newChat: (
      <IconButton
        key="newChat"
        size="xl"
        tone="primary"
        icon={<IconPlusCircleOutline20 />}
        aria-label={t('newChat')}
        onClick={newChat}
      />
    ),
  }

  return (
    <div className={styles.header} data-fs-area="mobile-header" {...debugProps}>
      {visible ? <ViewportDebugPanel hide={hide} /> : null}
      {headerOrder.map((key) => slots[key])}
    </div>
  )
}
