import clsx from 'clsx'
import { useThemeStudio } from '../../features/theme/apply.js'
import { useTranslate } from '../../i18n/index.js'
import { openAccountSwitcher } from '../../services/accounts.js'
import { useSettings } from '../../services/settings.js'
import styles from './Avatar.module.css'

/** 消息头像：优先显示设置里上传的自定义图片；点击用户头像可打开账号切换/隔离空间弹窗 */
export function Avatar({ role }: { role: 'user' | 'assistant' }) {
  const t = useTranslate()
  const isUser = role === 'user'
  const custom = useSettings((state) => (isUser ? state.userAvatar : state.assistantAvatar))
  const avatarPlacement = useThemeStudio(
    (state) => state.versions.find((v) => v.id === state.activeId)?.layout?.avatarPlacement
  )
  if (avatarPlacement === 'hidden') {
    return null
  }
  return (
    <div
      className={clsx(styles.avatar, isUser ? styles.user : styles.assistant)}
      data-fs-area={isUser ? 'avatar-user' : 'avatar-assistant'}
      role={isUser ? 'button' : undefined}
      tabIndex={isUser ? 0 : undefined}
      title={isUser ? t('accountSwitchTitle') : undefined}
      style={isUser ? { cursor: 'pointer' } : undefined}
      aria-hidden={isUser ? undefined : 'true'}
      aria-label={isUser ? t('accountSwitchTitle') : undefined}
      onClick={isUser ? () => openAccountSwitcher() : undefined}
      onKeyDown={
        isUser
          ? (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                openAccountSwitcher()
              }
            }
          : undefined
      }
    >
      {custom ? <img className={styles.image} src={custom} alt="" /> : isUser ? '你' : 'D'}
    </div>
  )
}
