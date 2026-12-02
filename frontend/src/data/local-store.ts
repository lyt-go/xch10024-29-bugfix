import { applySiteRecovery } from '@/domain/site'
import {
  emptyReports,
  normalizeEntriesBlob,
  type ModuleRecoveryReport,
  type NormalizedBlob,
} from './recovery'
import { SEED_ROWS } from './seed'
import type { EntryRow } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
// 读取时会把旧形态（单对象/映射表/JSON 文本）归一化并修复写回，
// 保存时按磁盘最新内容做 read-modify-write，避免另一个页面的恢复/登记被缓存覆盖。
const STORAGE_KEY = 'field-notebook:entries'
const CORRUPT_BACKUP_KEY = 'field-notebook:entries-unparseable-backup'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function hasWindowStorage(): boolean {
  return typeof window !== 'undefined' && Boolean(window.localStorage)
}

function seedRows(): Record<string, EntryRow[]> {
  return clone(SEED_ROWS)
}

/** 读取并归一化磁盘原文（不写回），同时跑完点位模块的北坡识别/待核对分类。 */
function normalizeStoredRaw(raw: string | null): NormalizedBlob & { reports: Record<string, ModuleRecoveryReport> } {
  if (raw === null) {
    const rows = seedRows()
    return { rows, reports: emptyReports(rows, 'missing') }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    // 整份资料解析失败时先备份原文，再回落示例，避免原始记录彻底丢失。
    if (hasWindowStorage()) {
      try {
        window.localStorage.setItem(CORRUPT_BACKUP_KEY, raw)
      } catch {
        // 存储空间不足等情况下忽略备份失败，下面仍回落示例。
      }
    }
    const rows = seedRows()
    return { rows, reports: emptyReports(rows, 'invalid') }
  }
  const normalized = normalizeEntriesBlob(parsed)
  const siteSummary = applySiteRecovery(normalized.rows.site ?? [])
  normalized.reports.site = {
    ...normalized.reports.site,
    total: siteSummary.total,
    recognized: siteSummary.recognized,
    review: siteSummary.review,
    beipo: siteSummary.beipo,
  }
  return normalized
}

function writeRaw(rows: Record<string, EntryRow[]>): void {
  if (!hasWindowStorage()) return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(rows))
  } catch {
    // 写入失败由上层动作的错误提示暴露；内存缓存仍保证当前会话可用。
  }
}

let cache: Record<string, EntryRow[]> | null = null
let reports: Record<string, ModuleRecoveryReport> = {}

function loadIntoCache(): Record<string, EntryRow[]> {
  if (!hasWindowStorage()) {
    cache = seedRows()
    reports = emptyReports(cache, 'seed')
    return cache
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  const normalized = normalizeStoredRaw(raw)
  reports = normalized.reports
  cache = normalized.rows
  if (raw === null) {
    // 首次打开：播种示例并落盘（保持历史行为）。
    writeRaw(cache)
  } else {
    // 修复写回：旧形态归一化或点位分类补标后，把规范清单保存回同一份资料。
    const canonical = JSON.stringify(cache)
    if (raw !== canonical) writeRaw(cache)
  }
  return cache
}

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) loadIntoCache()
  return cache as Record<string, EntryRow[]>
}

export function recoveryReports(): Record<string, ModuleRecoveryReport> {
  if (cache === null) loadIntoCache()
  return reports
}

/** 放弃内存缓存，重新扫描磁盘并执行恢复（点位页「重新扫描恢复」使用）。 */
export function rescanStorage(): Record<string, ModuleRecoveryReport> {
  cache = null
  loadIntoCache()
  return reports
}

export function listRows(key: string): EntryRow[] {
  const rows = allRows()[key]
  return Array.isArray(rows) ? rows : []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  // 以磁盘最新资料为基底合并当前模块，防止跨页面（点位恢复 vs 路线新增）互相覆盖。
  let base: Record<string, EntryRow[]>
  if (hasWindowStorage()) {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    const normalized = normalizeStoredRaw(raw)
    base = normalized.rows
    reports = normalized.reports
  } else {
    base = allRows()
  }
  const next: Record<string, EntryRow[]> = { ...base, [key]: rows }
  cache = next
  writeRaw(next)
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}

// 其它标签页/页面写入同一份资料时，刷新本页缓存，保持多页面视图一致。
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY) {
      cache = null
      if (cache === null) loadIntoCache()
    }
  })
}
