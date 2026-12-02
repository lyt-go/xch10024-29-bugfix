import type { EntryRow } from '@/data/types'

export const MODULE = 'site'
export const ENTITY = '观察点位'
export const NAME = '观察点位'
export const OPERATION_TERM = "确认点位"
export const FIELDS = ["点位名称", "区域名称", "路径编号", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["点位名称", "区域名称", "路径编号"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认点位": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export const NAME_FIELD = '点位名称'
export const REGION_FIELD = '区域名称'
export const PATH_FIELD = '路径编号'
export const REGISTER_FIELD = '登记编号'

/** 北坡旧资料里可能出现的路径编号写法：北坡-01 / BP-01 / BEIPO01 等。 */
const BEIPO_CODE_PATTERNS = [
  /北坡[\s\-_：:]*[A-Za-z]?\d+/i,
  /\bBP[\s\-_]*\d{1,4}\b/i,
  /\bBEIPO[\s\-_]*\d{1,4}\b/i,
]

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function fieldText(row: EntryRow, fields: string[] = FIELDS): string {
  return fields.map((field) => String(row[field] ?? '')).join(' ')
}

export function pathCodeOf(row: EntryRow): string {
  return String(row[PATH_FIELD] ?? '').trim()
}

export function isBeipoSite(row: EntryRow): boolean {
  const allText = Object.values(row)
    .map((value) => (typeof value === 'string' ? value : ''))
    .join(' ')
  if (allText.includes('北坡')) return true
  return BEIPO_CODE_PATTERNS.some((pattern) => pattern.test(pathCodeOf(row)))
}

export interface SiteLegacyClass {
  /** 具备足够信息，可以从旧资料里识别出这是哪一个点位 */
  recognizable: boolean
  /** 是否指向北坡点位 */
  beipo: boolean
  /** 缺少关键内容，必须留给负责人核对补录 */
  needsReview: boolean
  /** 缺失的必填字段名 */
  missingFields: string[]
  pathCode: string
}

/**
 * 旧点位识别规则（对应业务约定）：
 * - 已有「路径编号 + 状态」时，足以在旧资料中识别原点位（即使名称/区域字段留空），
 *   原信息保留可查、可按原编号参与路线核对；
 * - 名称/区域里出现北坡、或路径编号本身是北坡编号，也算可识别的北坡点位；
 * - 完全没有身份内容（编号/名称/区域都空）的记录无法识别，必须留给负责人核对；
 * - 有名称/区域但缺少唯一路径编号的记录，属于「待核对补录」类型
 *   （补上编号后在原编号下重新确认），不能直接按已确认使用。
 */
export function classifyLegacySite(row: EntryRow): SiteLegacyClass {
  const pathCode = pathCodeOf(row)
  const name = String(row[NAME_FIELD] ?? '').trim()
  const region = String(row[REGION_FIELD] ?? '').trim()
  const status = String(row.status ?? '').trim()
  const missingFields = REQUIRED_FIELDS.filter((field) => {
    const value = field === PATH_FIELD ? pathCode : field === NAME_FIELD ? name : region
    return !value
  })
  const beipo = isBeipoSite(row)
  const hasCodeAndStatus = Boolean(pathCode && status)
  const hasNameIdentity = Boolean(name || region)
  const recognizable = hasCodeAndStatus || hasNameIdentity
  // 无法识别，或有身份但缺唯一路径编号（需要补录后才能按原编号核对）。
  const needsReview = !recognizable || !pathCode
  return { recognizable, beipo, needsReview, missingFields, pathCode }
}

export interface SiteRecoverySummary {
  total: number
  recognized: number
  review: number
  beipo: number
}

/**
 * 把识别结论写到行上，并对「无法识别/内容缺失」的旧记录做保护性状态处理：
 * 不允许它们以「已确认」身份混进已确认清单，但行本身保留在清单里等待核对。
 * 该函数幂等：重复执行不会改变已经修复好的行。
 */
export function applySiteRecovery(rows: EntryRow[]): SiteRecoverySummary {
  const summary: SiteRecoverySummary = { total: rows.length, recognized: 0, review: 0, beipo: 0 }
  for (const row of rows) {
    const cls = classifyLegacySite(row)
    row._beipo = cls.beipo
    if (cls.beipo) summary.beipo += 1

    if (cls.needsReview) {
      row._review = true
      row._recoveryState = 'review'
      summary.review += 1
      // 旧状态若自称已确认，但关键内容缺失，不能直接进入已确认清单：
      // 回落为待确认，并把原状态留痕，负责人补全后再在原编号下重新确认。
      if (row.status === '已确认') {
        row._originalStatus = '已确认'
        row.status = '待确认'
        row.pending = true
      } else if (row.status === '草稿' || row.status === '待确认') {
        row.pending = true
      }
    } else {
      row._review = false
      row._recoveryState = 'recognized'
      summary.recognized += 1
      row.pending = row.status !== '已确认' && row.status !== '已撤回'
    }
  }
  return summary
}

/** 按原路径编号在点位清单里唯一定位点位；同名多义时返回 ambiguous。 */
export function findSiteByPathCode(
  rows: EntryRow[],
  code: string,
): { matches: EntryRow[]; exact: EntryRow[] } {
  const wanted = code.trim()
  if (!wanted) return { matches: [], exact: [] }
  const exact = rows.filter((row) => pathCodeOf(row) === wanted)
  if (exact.length) return { matches: exact, exact }
  const matches = rows.filter((row) => pathCodeOf(row).includes(wanted) || wanted.includes(pathCodeOf(row)) && pathCodeOf(row))
  return { matches, exact: [] }
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
