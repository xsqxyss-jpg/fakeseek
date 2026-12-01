import { useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import {
  closeAccountSwitcher,
  createAndSwitchAccount,
  deleteAccount,
  switchAccount,
  useAccounts,
} from '../../services/accounts.js'
import { IconCheckOutline16, IconTrashOutline16 } from '../base/icons.js'
import { IconAccountOutline20 } from '../base/iconsExtra.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { openSettings } from './settingsDialogState.js'
import styles from './AccountSwitcherModal.module.css'

/** 切换账号 / 新建隔离账号弹窗：点头像触发，每个账号完全隔离对话、设置、Key 与外观 */
export const AccountSwitcherModal = () => {
  const t = useTranslate()
  const modalOpen = useAccounts((state) => state.modalOpen)
  const accounts = useAccounts((state) => state.accounts)
  const activeAccountId = useAccounts((state) => state.activeAccountId)
  const [newName, setNewName] = useState('')

  if (!modalOpen) {
    return null
  }

  const handleCreate = () => {
    createAndSwitchAccount(newName)
    setNewName('')
  }

  return (
    <Modal
      title={t('accountSwitchTitle')}
      closable
      className={styles.dialog}
      fsArea="modal-dialog"
      onClose={closeAccountSwitcher}
      footer={
        <Button
          variant="outlined"
          size="m"
          onClick={() => {
            closeAccountSwitcher()
            openSettings('general')
          }}
        >
          {t('accountCurrentSettings')}
        </Button>
      }
    >
      <div className={styles.desc}>{t('accountSwitchDesc')}</div>

      <div className={styles.list}>
        {accounts.map((acc) => {
          const isCurrent = acc.id === activeAccountId
          const displayName = acc.id === 'default' ? t('accountDefaultName') : acc.name
          return (
            <div
              key={acc.id}
              className={clsx(styles.item, isCurrent && styles.itemActive)}
              role="button"
              tabIndex={0}
              data-fs-area="account-switch-item"
              onClick={() => switchAccount(acc.id)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  switchAccount(acc.id)
                }
              }}
            >
              <span className={styles.avatar}>
                {acc.avatar ? <img src={acc.avatar} alt="" /> : <IconAccountOutline20 />}
              </span>
              <div className={styles.meta}>
                <div className={styles.nameRow}>
                  <span className={styles.name}>{displayName}</span>
                  {isCurrent ? (
                    <span className={styles.badge}>
                      <IconCheckOutline16 />
                      <span>{t('accountActiveBadge')}</span>
                    </span>
                  ) : null}
                </div>
                <div className={styles.sub}>
                  {acc.nickname ? `${acc.nickname} · ` : ''}
                  {t(acc.hasKey ? 'settingsAccountConfigured' : 'settingsAccountUnset')}
                </div>
              </div>
              {acc.id !== 'default' ? (
                <button
                  type="button"
                  className={styles.deleteBtn}
                  aria-label={t('accountDeleteBtn')}
                  title={t('accountDeleteBtn')}
                  onClick={(event) => {
                    event.stopPropagation()
                    deleteAccount(acc.id)
                  }}
                >
                  <IconTrashOutline16 />
                </button>
              ) : null}
            </div>
          )
        })}
      </div>

      <div className={styles.createRow}>
        <input
          type="text"
          className={styles.input}
          value={newName}
          placeholder={t('accountNewPlaceholder')}
          onChange={(event) => setNewName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              handleCreate()
            }
          }}
        />
        <Button size="m" onClick={handleCreate}>
          {t('accountCreateAndSwitch')}
        </Button>
      </div>
    </Modal>
  )
}
