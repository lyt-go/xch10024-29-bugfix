import type { EntryRow } from '@/data/types'
import { classifyLegacySite, pathCodeOf, type SiteLegacyClass } from './site'

export const MODULE = 'route'
export const ENTITY = '步行路线'
export const NAME = '步行路线'
export const OPERATION_TERM = "确认路线"
export const FIELDS = ["起始点位", "终止点位", "路段长度", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["起始点位", "终止点位", "路段长度"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"确认路线": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export const START_FIELD = '起始点位'
export const END_FIELD = '终止点位'
export const NOTE_FIELD = '附注'
export const REGISTER_FIELD = '登记编号'
/** 办结路线时记录采用的原路径编号的持久化字段。 */
export const ADOPTED_CODE_FIELD = '采用原编号'
export const ADOPTED_TAG_PREFIX = '【采用原路径编号：'

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export interface RouteEndpointMatch {
  /** 引用来自路线的哪个位置 */
  sourceField: string
  /** 路线上的原文 */
  reference: string
  siteId: number
  siteName: string
  pathCode: string
  status: string
  beipo: boolean
  review: boolean
  classification: SiteLegacyClass
  /** path-code：按唯一路径编号命中；name：按点位名称命中（可能同名多义） */
  matchedBy: 'path-code' | 'name'
  ambiguous: boolean
}

export interface RouteReconciliation {
  /** 路线是否带有指向旧点位的引用，需要走跨模块核对 */
  triggered: boolean
  matches: RouteEndpointMatch[]
  /** 阻断确认的原因（非空时必须保留原路线草稿） */
  blockers: string[]
  /** 可用于办结记录的原路径编号（去重） */
  adoptedCodes: string[]
}

const CODE_LIKE = /[A-Za-z]{1,6}[-_]?\d{1,4}|北坡[\s\-_：:]*[A-Za-z]?\d*/i

function uniquePush(list: RouteEndpointMatch[], match: RouteEndpointMatch): void {
  const exists = list.some(
    (item) => item.siteId === match.siteId && item.sourceField === match.sourceField && item.reference === match.reference,
  )
  if (!exists) list.push(match)
}

function makeMatch(
  sourceField: string,
  reference: string,
  site: EntryRow,
  matchedBy: 'path-code' | 'name',
  ambiguous: boolean,
): RouteEndpointMatch {
  const classification = classifyLegacySite(site)
  return {
    sourceField,
    reference,
    siteId: Number(site.id),
    siteName: String(site['点位名称'] ?? site[REGISTER_FIELD] ?? site.id),
    pathCode: pathCodeOf(site),
    status: String(site.status ?? ''),
    beipo: classification.beipo,
    review: classification.needsReview,
    classification,
    matchedBy,
    ambiguous,
  }
}

/** 在一段路线文本里按路径编号 / 点位名称解析点位。 */
function resolveReference(
  sourceField: string,
  reference: string,
  sites: EntryRow[],
): { matches: RouteEndpointMatch[]; unresolvedSignal: boolean } {
  const text = reference.trim()
  const matches: RouteEndpointMatch[] = []
  if (!text) return { matches, unresolvedSignal: false }

  // 1) 按原路径编号精确/包含命中（优先，保证「按原路径编号」不被同名异地干扰）。
  const codeHits = sites.filter((site) => {
    const code = pathCodeOf(site)
    return Boolean(code) && (text === code || text.includes(code))
  })
  if (codeHits.length === 1) {
    uniquePush(matches, makeMatch(sourceField, text, codeHits[0], 'path-code', false))
  } else if (codeHits.length > 1) {
    for (const site of codeHits) {
      uniquePush(matches, makeMatch(sourceField, text, site, 'path-code', true))
    }
  }

  // 2) 按点位名称命中（编号没写在文本里时的兜底）。
  const nameHits = sites.filter((site) => {
    const name = String(site['点位名称'] ?? '').trim()
    return Boolean(name) && name.length >= 2 && text.includes(name)
  })
  if (nameHits.length === 1) {
    const already = matches.some((m) => m.siteId === Number(nameHits[0].id))
    if (!already) uniquePush(matches, makeMatch(sourceField, text, nameHits[0], 'name', false))
  } else if (nameHits.length > 1) {
    for (const site of nameHits) {
      if (!matches.some((m) => m.siteId === Number(site.id))) {
        uniquePush(matches, makeMatch(sourceField, text, site, 'name', true))
      }
    }
  }

  // 文本看起来是在引用一个点位（北坡字样或编号形态），但资料里查无此点。
  const unresolvedSignal = CODE_LIKE.test(text) || text.includes('北坡')
  return { matches, unresolvedSignal }
}

/**
 * 核对一条历史路线与其引用的观察点位。
 * 规则：
 * - 能按唯一原路径编号核实到「已确认」点位时，允许按原点位办结，并记录采用的原编号；
 * - 引用端仍在待核对/缺少内容，或同名多义、查无此点时，给出阻断原因，
 *   调用方必须保留原路线草稿，绝不能新建或改配一个同名异地点位。
 */
export function reconcileRoute(
  route: EntryRow,
  sites: EntryRow[],
  codeOverride?: string,
): RouteReconciliation {
  const matches: RouteEndpointMatch[] = []
  const blockers: string[] = []
  const endpointFields = [START_FIELD, END_FIELD]

  for (const field of endpointFields) {
    const reference = String(route[field] ?? '').trim()
    const resolved = resolveReference(field, reference, sites)
    for (const match of resolved.matches) uniquePush(matches, match)
    if (resolved.matches.length === 0 && resolved.unresolvedSignal && reference) {
      blockers.push(`「${field}」原文「${reference}」未能从本机旧点位资料中按原路径编号核实`)
    }
  }

  // 路线其它字段（登记编号/附注）里可能直接写了原路径编号，例如「引用 BP-01」。
  const extraText = [REGISTER_FIELD, NOTE_FIELD].map((f) => String(route[f] ?? '')).join(' ')
  if (extraText.trim()) {
    const resolved = resolveReference('附注/登记编号', extraText, sites)
    for (const match of resolved.matches) uniquePush(matches, match)
  }

  // 值班员在核对弹窗里手工给出的原路径编号：以它为准再解析一次。
  const override = (codeOverride ?? '').trim()
  let authoritativeMatch: RouteEndpointMatch | null = null
  if (override) {
    const resolved = resolveReference('原路径编号核对', override, sites)
    for (const match of resolved.matches) uniquePush(matches, match)
    if (resolved.matches.length === 0) {
      blockers.push(`按输入的原路径编号「${override}」在点位资料中查不到对应记录`)
    } else if (resolved.matches.length === 1 && !resolved.matches[0].ambiguous) {
      authoritativeMatch = resolved.matches[0]
    }
  }

  const triggered =
    matches.length > 0 ||
    blockers.length > 0 ||
    endpointFields.some((f) => {
      const text = String(route[f] ?? '')
      return text.includes('北坡') || CODE_LIKE.test(text)
    }) ||
    (Boolean(override) && CODE_LIKE.test(override))

  // 同名多义：没有唯一原编号裁决时才阻断；值班员已用唯一路径编号核对时，
  // 名称命中的多义结果不再挡路（但也不会被当作新点位合并）。
  const ambiguous = matches.filter((m) => m.ambiguous)
  if (!authoritativeMatch) {
    for (const match of ambiguous) {
      blockers.push(
        `路线引用的「${match.reference}」对应多个同名/同编号点位（如 #${match.siteId}「${match.siteName}」），请改用唯一路径编号核对`,
      )
    }
  }

  // 引用到的点位若仍待核对或未确认，路线不能办结。
  for (const match of matches) {
    if (match.ambiguous && !authoritativeMatch) continue
    if (authoritativeMatch && match !== authoritativeMatch && match.matchedBy === 'name') continue
    if (match.review || match.status !== '已确认') {
      const codePart = match.pathCode ? `（原路径编号 ${match.pathCode}）` : '（缺少路径编号）'
      blockers.push(
        `关联${match.beipo ? '北坡' : ''}点位「${match.siteName}」${codePart}当前为「${match.status}」、仍在待核对，需先在观察点位页完成恢复与核对`,
      )
    }
  }

  const adoptedCodes = Array.from(
    new Set(
      matches
        .filter((m) => !m.ambiguous && !m.review && m.status === '已确认' && m.pathCode)
        .map((m) => m.pathCode),
    ),
  )

  // 阻断去重（同一原因可能从端点和附注重复产生）。
  return { triggered, matches, blockers: Array.from(new Set(blockers)), adoptedCodes }
}

/** 把采用的原编号写到路线行上（附注留痕 + 专用字段），返回更新后的行。 */
export function withAdoptedCode(route: EntryRow, codes: string[]): EntryRow {
  if (codes.length === 0) return route
  const codeText = codes.join('、')
  const tag = `${ADOPTED_TAG_PREFIX}${codeText}】`
  const note = String(route[NOTE_FIELD] ?? '').trim()
  const next: EntryRow = { ...route, [ADOPTED_CODE_FIELD]: codeText }
  if (!note.includes(tag)) {
    next[NOTE_FIELD] = note ? `${note} ${tag}` : tag
  }
  next['核对依据'] = '旧资料原路径编号'
  return next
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
