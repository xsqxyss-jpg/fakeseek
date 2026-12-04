/**
 * 产物落盘：把网页里生成的 ZIP / 图片存到用户能找到的地方。
 *
 * 背景：Android WebView 里 `<a download href="blob:...">` 这种写法不会触发任何下载。
 * WebView 需要宿主设置 DownloadListener，而即便设了，blob: URL 的字节也拿不到，
 * 结果就是「点导出备份完全没反应、也不报错」。这里统一走原生 __fakeseekSave 桥：
 * 把 Blob 切成块推给原生，由原生写进系统「下载」目录。
 * 浏览器（非 App）里没有这个桥，退回标准 <a download>，行为不变。
 */

type SaveNative = {
  begin: (fileName: string, mime: string) => string
  write: (token: string, base64: string) => boolean
  finish: (token: string) => string
  abort: (token: string) => void
}

/** 单块字节数：40 万字节 base64 后约 54 万字符，远小于 JS 接口字符串上限，也不至于太多来回 */
const CHUNK_BYTES = 400_000

const native = (): SaveNative | null => {
  const w = window as unknown as { __fakeseekSave?: SaveNative }
  return w.__fakeseekSave ?? null
}

/** Blob 转 base64（分块读，避免一次把大文件整体读成字符串） */
const readChunk = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result ?? '')
      // data:application/zip;base64,xxxx → 取逗号后的纯 base64
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : '')
    }
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'))
    reader.readAsDataURL(blob)
  })

export type SaveResult = {
  /** 实际走的是原生桥还是浏览器下载 */
  via: 'native' | 'browser'
  /** 原生桥返回的落盘位置；浏览器下载时为空 */
  location: string
}

/**
 * 保存一个 Blob。返回落盘信息；失败抛错，调用方负责提示。
 * @param fileName 建议的文件名（含扩展名）
 */
export const saveBlob = async (blob: Blob, fileName: string): Promise<SaveResult> => {
  const bridge = native()
  const mime = blob.type || 'application/octet-stream'

  if (!bridge) {
    // 浏览器环境：保持原样
    const url = URL.createObjectURL(blob)
    try {
      const link = document.createElement('a')
      link.href = url
      link.download = fileName
      link.click()
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    }
    return { via: 'browser', location: '' }
  }

  const token = bridge.begin(fileName, mime)
  if (!token) {
    throw new Error('save-begin-failed')
  }
  let wrote = 0
  try {
    for (let offset = 0; offset < blob.size; offset += CHUNK_BYTES) {
      const chunk = blob.slice(offset, Math.min(offset + CHUNK_BYTES, blob.size))
      const base64 = await readChunk(chunk)
      if (!bridge.write(token, base64)) {
        throw new Error('save-write-failed')
      }
      wrote += chunk.size
    }
    // 空文件也允许通过（begin 已建好条目）
    if (blob.size > 0 && wrote !== blob.size) {
      throw new Error(`save-incomplete ${wrote}/${blob.size}`)
    }
    const location = bridge.finish(token)
    if (!location) {
      throw new Error('save-finish-failed')
    }
    return { via: 'native', location }
  } catch (error) {
    try {
      bridge.abort(token)
    } catch {
      // 放弃清理失败不掩盖原始错误
    }
    throw error
  }
}

/** 当前是否运行在带落盘桥的 App 里（UI 可据此调整提示文案） */
export const hasNativeSave = (): boolean => native() !== null
