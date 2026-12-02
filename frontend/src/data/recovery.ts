import { MODULES, MODULE_BY_KEY } from './modules'
import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

/**
 * 旧本机资料的兼容读取层。
 *
 * 历史版本可能把某个模块的记录以「单个对象」「id 映射表」或 JSON 字符串的形式
 * 留在 `field-notebook:entries` 里，而现行结构约定每个模块都是 EntryRow 数组。
 * 这里把任意旧形态归一化成规范的数组，并在每行上保留恢复痕迹，
 * 让读取（查询/导出/看板）与保存（写回 localStorage）都不再因为形态不符而报错。
 */

export type LegacyShape =
  | 'missing' // 资料里没有这个模块，沿用播种示例
  | 'seed' // 首次打开写入的示例
  | 'array' // 规范数组
  | 'single-object' // 整个模块只有一个旧对象
  | 'object-map' // 以编号/id 为键的对象映射
  | 'json-string' // 模块值是一段 JSON 文本
  | 'invalid' // 无法识别的形态

export interface ModuleRecoveryReport {
  key: string
  name: string
  shape: LegacyShape
  total: number
  /** 从非数组旧容器里抢救出来的行数 */
  recovered: number
  /** 仍需负责人核对（缺少关键内容/无法识别）的行数 */
  review: number
  /** 具备足够身份信息、可直接识别的行数 */
  recognized: number
  /** 与北坡相关的行数 */
  beipo: number
  /** 归一化结果与磁盘原文不同，需要写回修复 */
  changed: boolean
  messages: string[]
}

export interface NormalizedBlob {
  rows: Record<string, EntryRow[]>
  reports: Record<string, ModuleRecoveryReport>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneSeed(): Record<string, EntryRow[]> {
  return JSON.parse(JSON.stringify(SEED_ROWS)) as Record<string, EntryRow[]>
}

/** 把任意一条旧记录对象 coerce 成规范 EntryRow；无法成为记录时返回 null。 */
export function coerceRow(
  key: string,
  raw: unknown,
  index: number,
  origin: 'array' | 'single-object' | 'object-map',
): EntryRow | null {
  if (!isPlainObject(raw)) return null
  const meta = MODULE_BY_KEY.get(key)
  const row = { ...raw } as unknown as EntryRow

  // id：优先保留原始数字编号；数字字符串也接受；实在没有就给一个高位稳定编号，
  // 保证行操作（按 id 查找）和 data-testid 仍然可用。
  const rawId = raw.id
  const numericId =
    typeof rawId === 'number' && Number.isFinite(rawId)
      ? rawId
      : typeof rawId === 'string' && rawId.trim() !== '' && Number.isFinite(Number(rawId))
        ? Number(rawId)
        : NaN
  if (Number.isFinite(numericId)) {
    row.id = numericId
  } else {
    row.id = 8_000_000 + index + 1
    row._legacyIdAssigned = true
  }

  // status：必须是字符串且尽量落在模块已知状态里；缺失时回落到第一个状态（通常是草稿）。
  const knownStatuses = meta?.statuses ?? []
  const status = typeof row.status === 'string' ? row.status.trim() : ''
  if (!status) {
    row.status = knownStatuses[0] ?? '草稿'
  } else if (!knownStatuses.includes(status)) {
    // 旧资料里可能出现同义/英文状态，原样保留文本，不臆造流转。
    row.status = status
  }

  const lifecycleClosed = row.status === '已确认' || row.status === '已撤回'
  if (typeof row.pending !== 'boolean') {
    row.pending = !lifecycleClosed
  }
  if (typeof row.abnormal !== 'boolean') {
    row.abnormal = false
  }

  if (origin !== 'array') {
    row._recovered = true
    row._recoveryOrigin = origin
  }
  return row
}

interface ModuleValueResult {
  list: EntryRow[]
  shape: LegacyShape
  messages: string[]
}

function normalizeModuleValue(key: string, raw: unknown, depth = 0): ModuleValueResult {
  const messages: string[] = []
  if (depth > 2) {
    return { list: [], shape: 'invalid', messages: ['旧记录嵌套过深，无法恢复'] }
  }
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return { list: [], shape: 'json-string', messages: ['模块内容是空文本，按空清单处理'] }
    try {
      const parsed = JSON.parse(text) as unknown
      const result = normalizeModuleValue(key, parsed, depth + 1)
      return { ...result, shape: 'json-string' }
    } catch {
      return { list: [], shape: 'invalid', messages: ['模块内容是无法解析的文本，已按空清单保留'] }
    }
  }
  if (Array.isArray(raw)) {
    const list = raw
      .map((item, index) => coerceRow(key, item, index, 'array'))
      .filter((item): item is EntryRow => item !== null)
    return { list, shape: 'array', messages }
  }
  if (isPlainObject(raw)) {
    const meta = MODULE_BY_KEY.get(key)
    const knownFields = new Set(meta?.fields ?? [])
    const keys = Object.keys(raw)
    const looksLikeRow = keys.some(
      (k) => k === 'status' || k === 'id' || k === 'pending' || k === 'abnormal' || knownFields.has(k),
    )
    if (looksLikeRow) {
      const row = coerceRow(key, raw, 0, 'single-object')
      return {
        list: row ? [row] : [],
        shape: 'single-object',
        messages: row ? ['旧记录以单个对象留存，已恢复为一条清单记录'] : ['单个对象不是有效记录'],
      }
    }
    const values = Object.values(raw)
    if (values.length > 0 && values.every((value) => isPlainObject(value))) {
      const list = values
        .map((item, index) => coerceRow(key, item, index, 'object-map'))
        .filter((item): item is EntryRow => item !== null)
      return {
        list,
        shape: 'object-map',
        messages: list.length ? ['旧记录以编号映射表留存，已展开为清单'] : ['映射表中没有有效记录'],
      }
    }
    // 其它对象形态：仍尝试按一条记录抢救，避免负责人看不到原数据。
    const row = coerceRow(key, raw, 0, 'single-object')
    return {
      list: row ? [row] : [],
      shape: 'single-object',
      messages: ['旧资料形态未知，已按单个对象尝试恢复'],
    }
  }
  return { list: [], shape: 'invalid', messages: ['模块内容不是记录清单'] }
}

function reportFromRows(
  key: string,
  name: string,
  shape: LegacyShape,
  list: EntryRow[],
  messages: string[],
  changed: boolean,
): ModuleRecoveryReport {
  return {
    key,
    name,
    shape,
    total: list.length,
    recovered: list.filter((row) => row._recovered === true).length,
    review: list.filter((row) => row._review === true).length,
    recognized: list.filter((row) => row._recoveryState === 'recognized').length,
    beipo: list.filter((row) => row._beipo === true).length,
    changed,
    messages,
  }
}

/**
 * 归一化整份 `field-notebook:entries` 原文。
 * 缺少的模块仍用播种示例补齐（与历史读取行为一致）；
 * 已存在的模块一律以本机原文为准（包括空数组，例如空定位列表）。
 */
export function normalizeEntriesBlob(parsed: unknown): NormalizedBlob {
  const rows = cloneSeed()
  const reports: Record<string, ModuleRecoveryReport> = {}

  // 容错：整份原文可能直接就是一条 site 旧对象（没有模块包装层）。
  let blob = parsed
  if (isPlainObject(parsed) && !MODULES.some((meta) => meta.key in parsed)) {
    const siteMeta = MODULE_BY_KEY.get('site')
    const siteFields = new Set(siteMeta?.fields ?? [])
    if (Object.keys(parsed).some((k) => k === 'status' || k === 'id' || siteFields.has(k))) {
      blob = { site: parsed }
    }
  }

  if (!isPlainObject(blob)) {
    for (const meta of MODULES) {
      reports[meta.key] = reportFromRows(meta.key, meta.name, 'invalid', rows[meta.key], ['整份资料不是对象，已回落到示例数据'], true)
    }
    return { rows, reports }
  }

  const source = blob as Record<string, unknown>
  for (const meta of MODULES) {
    const raw = source[meta.key]
    if (raw === undefined) {
      reports[meta.key] = reportFromRows(meta.key, meta.name, 'missing', rows[meta.key], [], false)
      continue
    }
    const result = normalizeModuleValue(meta.key, raw)
    rows[meta.key] = result.list
    const legacyShape = result.shape !== 'array'
    reports[meta.key] = reportFromRows(
      meta.key,
      meta.name,
      result.shape,
      result.list,
      result.messages,
      legacyShape,
    )
  }
  return { rows, reports }
}

export function emptyReports(rows: Record<string, EntryRow[]>, shape: LegacyShape): Record<string, ModuleRecoveryReport> {
  const reports: Record<string, ModuleRecoveryReport> = {}
  for (const meta of MODULES) {
    reports[meta.key] = reportFromRows(meta.key, meta.name, shape, rows[meta.key] ?? [], [], shape === 'invalid')
  }
  return reports
}
