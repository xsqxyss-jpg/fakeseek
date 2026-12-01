import { create } from 'zustand'

export type AccountProfile = {
  id: string
  name: string
  createdAt: number
  nickname?: string | null
  avatar?: string | null
  hasKey?: boolean
}

const ACCOUNTS_KEY = 'fakeseek:accounts'
const ACTIVE_ACCOUNT_KEY = 'fakeseek:active-account-id'
const LAST_ERROR_KEY = 'fakeseek:lastError'
const DISCLAIMER_KEY = 'chat-demo:disclaimer-accepted'
const LOCALE_KEY = 'chat-demo:locale'

const DEFAULT_ACCOUNT: AccountProfile = {
  id: 'default',
  name: '默认账号',
  createdAt: 0,
}

// 保存未经过代理的原生 Storage 方法，避免读写元数据时发生嵌套前缀
const rawStorage = typeof window !== 'undefined' ? window.localStorage : null
const rawGet = rawStorage ? Storage.prototype.getItem : null
const rawSet = rawStorage ? Storage.prototype.setItem : null
const rawRemove = rawStorage ? Storage.prototype.removeItem : null
const rawClear = rawStorage ? Storage.prototype.clear : null
const rawKey = rawStorage ? Storage.prototype.key : null

const safeRawGet = (k: string): string | null => {
  if (!rawStorage || !rawGet) return null
  try {
    return rawGet.call(rawStorage, k)
  } catch {
    return null
  }
}

const safeRawSet = (k: string, v: string) => {
  if (!rawStorage || !rawSet) return
  try {
    rawSet.call(rawStorage, k, v)
  } catch {
    // ignore
  }
}

const safeRawRemove = (k: string) => {
  if (!rawStorage || !rawRemove) return
  try {
    rawRemove.call(rawStorage, k)
  } catch {
    // ignore
  }
}

const readAccountList = (): AccountProfile[] => {
  try {
    const raw = safeRawGet(ACCOUNTS_KEY)
    if (!raw) {
      return [DEFAULT_ACCOUNT]
    }
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) {
      return [DEFAULT_ACCOUNT]
    }
    const valid = parsed.filter(
      (item): item is AccountProfile =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as AccountProfile).id === 'string' &&
        typeof (item as AccountProfile).name === 'string'
    )
    if (!valid.some((item) => item.id === 'default')) {
      return [DEFAULT_ACCOUNT, ...valid]
    }
    return valid
  } catch {
    return [DEFAULT_ACCOUNT]
  }
}

const writeAccountList = (accounts: AccountProfile[]) => {
  try {
    safeRawSet(ACCOUNTS_KEY, JSON.stringify(accounts))
  } catch {
    // ignore
  }
}

const readActiveAccountId = (accounts: AccountProfile[]): string => {
  const saved = safeRawGet(ACTIVE_ACCOUNT_KEY)
  if (saved && accounts.some((item) => item.id === saved)) {
    return saved
  }
  return 'default'
}

const initialAccounts = readAccountList()
const initialActiveId = readActiveAccountId(initialAccounts)

// 在模块加载最早期（任何 Zustand store 读取前）安装 localStorage 隔离层
let shimInstalled = false
const installStorageIsolation = () => {
  if (shimInstalled || !rawStorage || !rawGet || !rawSet || !rawRemove || !rawClear || !rawKey) {
    return
  }
  shimInstalled = true
  const activeId = initialActiveId

  const isGlobalMetaKey = (k: string) =>
    k === ACCOUNTS_KEY ||
    k === ACTIVE_ACCOUNT_KEY ||
    k === LAST_ERROR_KEY ||
    k.startsWith('fakeseek:') ||
    k.startsWith('acc:')

  const scopeKey = (k: string): string => {
    if (activeId === 'default' || isGlobalMetaKey(k)) {
      return k
    }
    return `acc:${activeId}:${k}`
  }

  Storage.prototype.getItem = function (key: string): string | null {
    if (this === rawStorage) {
      return rawGet.call(this, scopeKey(String(key)))
    }
    return rawGet.call(this, key)
  }

  Storage.prototype.setItem = function (key: string, value: string): void {
    if (this === rawStorage) {
      rawSet.call(this, scopeKey(String(key)), String(value))
      return
    }
    rawSet.call(this, key, value)
  }

  Storage.prototype.removeItem = function (key: string): void {
    if (this === rawStorage) {
      rawRemove.call(this, scopeKey(String(key)))
      return
    }
    rawRemove.call(this, key)
  }

  Storage.prototype.clear = function (): void {
    if (this !== rawStorage) {
      rawClear.call(this)
      return
    }
    // 仅清理当前隔离账号的数据，绝不误删其他账号或全局账号索引
    const toDelete: string[] = []
    for (let i = 0; i < rawStorage.length; i += 1) {
      const k = rawKey.call(rawStorage, i)
      if (!k) continue
      if (activeId === 'default') {
        if (!isGlobalMetaKey(k)) {
          toDelete.push(k)
        }
      } else if (k.startsWith(`acc:${activeId}:`)) {
        toDelete.push(k)
      }
    }
    for (const k of toDelete) {
      rawRemove.call(rawStorage, k)
    }
  }
}

installStorageIsolation()

/** 返回当前账号专属的 IndexedDB 数据库名（default 沿用 chat-demo 保持向后兼容） */
export const getAccountDbName = (): string =>
  initialActiveId === 'default' ? 'chat-demo' : `chat-demo:${initialActiveId}`

type AccountState = {
  accounts: AccountProfile[]
  activeAccountId: string
  modalOpen: boolean
}

export const useAccounts = create<AccountState>(() => ({
  accounts: initialAccounts,
  activeAccountId: initialActiveId,
  modalOpen: false,
}))

export const openAccountSwitcher = () => useAccounts.setState({ modalOpen: true })
export const closeAccountSwitcher = () => useAccounts.setState({ modalOpen: false })

/** 同步当前账号的显示摘要（昵称 / 头像 / 是否已配 Key），供切换列表展示 */
export const syncCurrentAccountMeta = (meta: {
  nickname?: string | null
  avatar?: string | null
  hasKey?: boolean
}) => {
  const { accounts, activeAccountId } = useAccounts.getState()
  const idx = accounts.findIndex((item) => item.id === activeAccountId)
  if (idx < 0) return
  const cur = accounts[idx]
  if (
    cur.nickname === meta.nickname &&
    cur.avatar === meta.avatar &&
    cur.hasKey === meta.hasKey
  ) {
    return
  }
  const next = accounts.map((item) =>
    item.id === activeAccountId
      ? {
          ...item,
          nickname: meta.nickname ?? null,
          avatar: meta.avatar ?? null,
          hasKey: Boolean(meta.hasKey),
        }
      : item
  )
  writeAccountList(next)
  useAccounts.setState({ accounts: next })
}

/** 切换到另一个隔离账号并刷新页面重新挂载全套独立状态 */
export const switchAccount = (targetId: string) => {
  const { accounts, activeAccountId } = useAccounts.getState()
  if (targetId === activeAccountId) {
    closeAccountSwitcher()
    return
  }
  if (!accounts.some((item) => item.id === targetId)) {
    return
  }
  safeRawSet(ACTIVE_ACCOUNT_KEY, targetId)
  window.location.reload()
}

/** 新建一个全隔离空白账号并立即切换过去 */
export const createAndSwitchAccount = (name?: string) => {
  const { accounts } = useAccounts.getState()
  const nextIndex = accounts.length + 1
  const cleanName = name?.trim().slice(0, 32) || `账号 ${nextIndex}`
  const newId = `acc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const profile: AccountProfile = {
    id: newId,
    name: cleanName,
    createdAt: Date.now(),
    hasKey: false,
  }
  const nextAccounts = [...accounts, profile]
  writeAccountList(nextAccounts)

  // 新账号仅继承“已同意免责声明”与界面语言（避免每次新开还要再点弹窗），其余设置/Key/对话全部空白隔离
  try {
    if (localStorage.getItem(DISCLAIMER_KEY) === 'true') {
      safeRawSet(`acc:${newId}:${DISCLAIMER_KEY}`, 'true')
    }
    const curLocale = localStorage.getItem(LOCALE_KEY)
    if (curLocale) {
      safeRawSet(`acc:${newId}:${LOCALE_KEY}`, curLocale)
    }
  } catch {
    // ignore
  }

  safeRawSet(ACTIVE_ACCOUNT_KEY, newId)
  window.location.reload()
}

/** 删除非默认隔离账号（清 localStorage + IndexedDB 数据库） */
export const deleteAccount = (targetId: string) => {
  if (targetId === 'default') {
    return
  }
  const { accounts, activeAccountId } = useAccounts.getState()
  const nextAccounts = accounts.filter((item) => item.id !== targetId)
  writeAccountList(nextAccounts)

  if (rawStorage && rawKey) {
    const prefix = `acc:${targetId}:`
    const keysToDelete: string[] = []
    for (let i = 0; i < rawStorage.length; i += 1) {
      const k = rawKey.call(rawStorage, i)
      if (k && k.startsWith(prefix)) {
        keysToDelete.push(k)
      }
    }
    for (const k of keysToDelete) {
      safeRawRemove(k)
    }
  }

  try {
    indexedDB.deleteDatabase(`chat-demo:${targetId}`)
  } catch {
    // ignore
  }

  if (targetId === activeAccountId) {
    safeRawSet(ACTIVE_ACCOUNT_KEY, 'default')
    window.location.reload()
    return
  }
  useAccounts.setState({ accounts: nextAccounts })
}
