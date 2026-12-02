import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, recoveryReports, rescanStorage, resetRows, saveRows } from '@/data/local-store'
import type { ModuleRecoveryReport } from '@/data/recovery'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'
import { reconcileRoute, withAdoptedCode, type RouteReconciliation } from '@/domain/route'

// 会写进数据的「往回走」动作：命中就把这条记录标成异常态，看板上能一眼看出来。
const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) {
    throw new Error(`没有登记名为 ${key} 的业务模块`)
  }
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const source = Array.isArray(rows) ? rows : []
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (pairs.length === 0) {
    return source
  }
  return source.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  return { items: matched, total: matched.length, page: 1, size: matched.length }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const missing = domainFor(key).validate(values)
  if (missing.length) {
    return { ok: false, message: `缺少必填字段：${missing.join('、')}` }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  return { ok: true, message: `${meta.entity}已登记` }
}

function transitionRow(meta: ModuleMeta, row: EntryRow, action: string, target: string): EntryRow {
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  return {
    ...row,
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
}

/**
 * 步行路线确认的跨模块核对：
 * 按原路径编号/点位名称核实引用的北坡点位。能从旧资料唯一核实到已确认点位时，
 * 按原点位办结并记录采用的原编号；否则保留原路线草稿并返回阻断原因。
 */
function confirmRouteWithSites(
  id: number,
  codeOverride?: string,
): ActionResult & { reconciliation?: RouteReconciliation } {
  const key = 'route'
  const meta = moduleMeta(key)
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的步行路线` }
  }
  const route = rows[index]
  const sites = listRows('site')
  const reconciliation = reconcileRoute(route, sites, codeOverride)

  if (reconciliation.triggered && reconciliation.blockers.length > 0) {
    // 关键：任何一端仍待核对/查无此点/同名多义时，绝不确认路线，原草稿原样保留。
    return {
      ok: false,
      reconciliation,
      message: `路线「${String(route['登记编号'] ?? route.id)}」暂不能确认：${reconciliation.blockers.join('；')}。原路线草稿已保留。`,
    }
  }

  let updated = transitionRow(meta, route, '确认路线', '已确认')
  if (reconciliation.triggered && reconciliation.adoptedCodes.length > 0) {
    updated = withAdoptedCode(updated, reconciliation.adoptedCodes)
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)

  const adopted = reconciliation.adoptedCodes.length
    ? `，办结已采用原路径编号 ${reconciliation.adoptedCodes.join('、')} 并记录在路线上`
    : ''
  return {
    ok: true,
    reconciliation,
    message: `步行路线已确认${adopted}，当前状态「已确认」`,
  }
}

/** 只做核对、不改状态：供路线页「按原路径编号核对起止地点」使用。 */
export function checkRouteReferences(
  id: number,
  codeOverride?: string,
): ActionResult & { reconciliation?: RouteReconciliation } {
  const rows = listRows('route')
  const route = rows.find((row) => Number(row.id) === id)
  if (!route) return { ok: false, message: `没有找到编号为 ${id} 的步行路线` }
  const reconciliation = reconcileRoute(route, listRows('site'), codeOverride)
  if (reconciliation.triggered && reconciliation.blockers.length > 0) {
    return {
      ok: false,
      reconciliation,
      message: reconciliation.blockers.join('；'),
    }
  }
  if (!reconciliation.triggered || reconciliation.matches.length === 0) {
    return { ok: true, reconciliation, message: '未发现需要跨点位核对的旧引用，可直接确认路线。' }
  }
  // 同一点位可能从起止字段、附注和手工编号重复命中，展示时按点位去重。
  const uniqueSites = new Map<number, (typeof reconciliation.matches)[number]>()
  for (const match of reconciliation.matches) {
    const existing = uniqueSites.get(match.siteId)
    if (!existing || (existing.matchedBy === 'name' && match.matchedBy === 'path-code')) {
      uniqueSites.set(match.siteId, match)
    }
  }
  const detail = [...uniqueSites.values()]
    .map((m) => `#${m.siteId}「${m.siteName}」（原路径编号 ${m.pathCode || '缺失'}，${m.status}）`)
    .join('；')
  return {
    ok: true,
    reconciliation,
    message: `起止地点已按原路径编号核实：${detail}。${reconciliation.adoptedCodes.length ? `确认时将采用 ${reconciliation.adoptedCodes.join('、')}。` : ''}`,
  }
}

/** 路线核对弹窗里「核对无误，确认路线」：可携带值班员输入的原路径编号。 */
export function confirmRouteEntry(
  id: number,
  codeOverride?: string,
): ActionResult & { reconciliation?: RouteReconciliation } {
  return confirmRouteWithSites(id, codeOverride)
}

/**
 * 点位核对补录：更新一条旧点位的身份字段（通常是补上缺失的路径编号）。
 * 路径编号若已被另一条点位占用，返回冲突且不写入、不合并两条记录，
 * 由 UI 保留本次核对内容并提示用户重新选择。
 */
export function saveSiteReview(id: number, values: Record<string, string>): ActionResult {
  const key = 'site'
  const meta = moduleMeta(key)
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的观察点位` }
  }
  const cleaned = Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? '']))
  const code = cleaned['路径编号'] ?? ''

  if (code) {
    const duplicate = rows.find(
      (row) => Number(row.id) !== id && String(row['路径编号'] ?? '').trim() === code,
    )
    if (duplicate) {
      return {
        ok: false,
        conflict: true,
        conflictId: Number(duplicate.id),
        message: `路径编号「${code}」已被另一条点位「${String(duplicate['点位名称'] ?? duplicate['登记编号'] ?? duplicate.id)}」（记录 #${duplicate.id}）使用。两条旧记录已分别保留、不会合并为一条，请重新选择路径编号。`,
      }
    }
  }

  const updated: EntryRow = { ...rows[index], ...cleaned }
  const missing = domainFor(key).validate(cleaned)
  if (missing.length > 0) {
    // 仍缺关键内容：继续留在待核对，不允许借补录直接变成已确认。
    updated._review = true
    updated._recoveryState = 'review'
    updated.status = '待确认'
    updated.pending = true
  } else {
    updated._review = false
    updated._recoveryState = 'recognized'
    updated.pending = updated.status !== '已确认' && updated.status !== '已撤回'
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return {
    ok: true,
    message: `观察点位 #${id} 的核对信息已保存，原编号保持不变，可在原编号下重新确认点位`,
  }
}

export function runAction(key: string, id: number, action: string): ActionResult {
  const meta = moduleMeta(key)
  const target = domainFor(key).actionTarget(action)
  if (!target) {
    return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  }

  // 路线「确认路线」走跨点位核对与原编号留痕。
  if (key === 'route' && action === '确认路线') {
    return confirmRouteWithSites(id)
  }

  // 点位直接「确认点位」时，仍待核对（缺少关键内容）的旧记录必须先补录，
  // 不能让无法识别的条目直接进入已确认清单。
  if (key === 'site' && action === '确认点位') {
    const rows = listRows(key)
    const row = rows.find((item) => Number(item.id) === id)
    if (row && row._review === true) {
      return {
        ok: false,
        message: `该旧点位仍缺少可识别内容（路径编号/名称/区域），请先点击该行的「核对补录」补齐信息，再在原编号下确认；记录已保留，不会被当作未登记。`,
      }
    }
  }

  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) {
    return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = rows[index][hold.match_field]
    if (!link || listRows(hold.source).some(row => row[hold.match_field] === link && row.status === hold.source_status)) {
      return { ok: false, message: hold.message }
    }
  }
  const updated = transitionRow(meta, rows[index], action, target)
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)
  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

/** 重新扫描本机旧资料并执行恢复，返回各模块恢复报告。 */
export function rescanEntries(): Record<string, ModuleRecoveryReport> {
  return rescanStorage()
}

export function siteRecoveryReport() {
  return recoveryReports()['site'] ?? null
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(
  key: string,
  filters: Record<string, string> = {},
): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const header = ['id', ...meta.fields, 'status']
  const lines = [header.map(csvCell).join(',')]
  for (const row of filterRows(listRows(key), filters)) {
    lines.push([row.id, ...meta.fields.map((field) => row[field] ?? ''), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = Array.isArray(rows[meta.key]) ? rows[meta.key] : []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}
