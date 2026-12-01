import clsx from 'clsx'
import { useIsMobile } from '../../app/viewport.js'
import { useThemeStudio } from '../../features/theme/apply.js'
import { resolveThemeLayout } from '../../features/theme/layout.js'
import { ThemeStudioBar } from '../../features/theme/ThemeStudioBar.js'
import { useTranslate } from '../../i18n/index.js'
import type { Session } from '../../services/chat/types.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './SessionView.module.css'

/** 会话页：工坊模式下展示高质感 Studio 工作台顶栏；普通会话支持声明式输入栏置顶/吸底 */
export const SessionView = ({
  session,
  streaming,
  siderCollapsed,
}: {
  session: Session
  streaming: boolean
  siderCollapsed: boolean
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const isWorkshop = session.kind === 'workshop'
  const rawLayout = useThemeStudio(
    (state) => state.versions.find((v) => v.id === state.activeId)?.layout
  )
  const { inputDock } = resolveThemeLayout(rawLayout)
  const dockTop = !isWorkshop && inputDock === 'top'
  const title = session.title || t('untitledChat')

  const inputBox = (
    <div
      className={clsx(styles.inputContainer, dockTop && styles.inputContainerTop)}
      data-fs-area="input-container"
    >
      <ChatInput sessionId={session.id} />
    </div>
  )

  return (
    <div className={styles.view}>
      {isWorkshop ? (
        <ThemeStudioBar mode="workshop" />
      ) : isMobile ? (
        <MobileHeader title={title} />
      ) : (
        <div className={styles.header} data-fs-area="desktop-header">
          <div
            className={clsx(styles.title, siderCollapsed && styles.withCollapsedSider)}
            data-fs-area="header-title"
          >
            {title}
          </div>
        </div>
      )}
      {dockTop ? inputBox : null}
      <MessageList session={session} streaming={streaming} footer={dockTop ? null : inputBox} />
    </div>
  )
}
