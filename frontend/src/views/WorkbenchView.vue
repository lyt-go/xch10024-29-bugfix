<template>
  <section class="page" :data-module="meta.key">
    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <div
      v-if="isSite && showRecoveryBanner && recovery"
      class="recovery-banner"
      data-testid="recovery-banner"
      :data-shape="recovery.shape"
      :data-review="recovery.review"
      :data-beipo="recovery.beipo"
    >
      <div class="recovery-banner-body">
        <strong>旧资料恢复与核对</strong>
        <span>
          已从本机旧资料恢复 {{ recovery.total }} 条观察点位：可识别 {{ recovery.recognized }} 条<template v-if="recovery.beipo">（含北坡 {{ recovery.beipo }} 条）</template>，
          待负责人核对 {{ recovery.review }} 条；恢复后的规范清单已写回同一份本机资料。
        </span>
        <ul v-if="recovery.messages.length" class="recovery-messages">
          <li v-for="(message, index) in recovery.messages.slice(0, 3)" :key="index">{{ message }}</li>
        </ul>
      </div>
      <button
        class="btn"
        data-testid="recovery-rescan"
        type="button"
        :disabled="recoveryBusy"
        @click="rescanRecovery"
      >
        {{ recoveryBusy ? '恢复中…' : '重新扫描恢复' }}
      </button>
    </div>

    <p v-if="noticeMessage" class="notice-text" data-testid="action-notice" role="status">
      {{ noticeMessage }}
    </p>

    <form class="filter-bar" @submit.prevent="reload">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>
            {{ row.status }}
            <span
              v-if="isSite && row._review === true"
              class="recovery-tag review"
              :data-testid="`review-tag-${row.id}`"
            >旧记录待核对</span>
            <span v-else-if="isSite && row._recovered === true" class="recovery-tag ok">已恢复</span>
            <span v-if="isRoute && row['采用原编号']" class="recovery-tag ok" data-testid="route-adopted-tag">
              采用原编号 {{ String(row['采用原编号']) }}
            </span>
          </td>
          <td class="row-actions">
            <button
              v-if="isSite"
              class="link recovery-link"
              type="button"
              :data-testid="`review-${row.id}`"
              @click="openReview(row)"
            >
              核对补录
            </button>
            <button
              v-if="isRoute"
              class="link recovery-link"
              type="button"
              :data-testid="`route-check-${row.id}`"
              @click="openRouteCheck(row)"
            >
              核对起止
            </button>
            <button
              v-for="action in meta.actions"
              :key="action"
              class="link"
              type="button"
              :data-testid="`action-${row.id}-${action}`"
              @click="runAction(action, row)"
            >
              {{ action }}
            </button>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <div v-if="showReview" class="modal-backdrop" data-testid="site-review-modal">
      <form class="modal" @submit.prevent="submitReview(false)">
        <h3>核对{{ meta.entity }} · 原记录 #{{ reviewRow ? reviewRow.id : '' }}</h3>
        <p class="modal-hint">
          补上缺少的内容（尤其是路径编号）后，可在原编号下重新确认；若填写的路径编号已被另一条点位使用，
          会保留本次核对并提示重新选择，两条旧记录不会合并成一条。
        </p>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="reviewValues[field]" :data-testid="`review-field-${field}`" />
        </label>
        <p v-if="reviewError" class="error-text modal-error" role="alert" data-testid="review-error">
          {{ reviewError }}
        </p>
        <div class="page-actions">
          <button class="btn" type="button" data-testid="review-cancel" @click="closeReview">取消</button>
          <button class="btn" data-testid="save-review" type="submit" :disabled="reviewSaving">
            {{ reviewSaving ? '保存中…' : '保存核对' }}
          </button>
          <button
            class="btn primary"
            data-testid="save-review-confirm"
            type="button"
            :disabled="reviewSaving"
            @click="submitReview(true)"
          >
            保存并在原编号下确认
          </button>
        </div>
      </form>
    </div>

    <div v-if="showRouteCheck" class="modal-backdrop" data-testid="route-reconcile-modal">
      <div class="modal" role="dialog" aria-label="按原路径编号核对步行路线">
        <h3>按原路径编号核对{{ meta.entity }}</h3>
        <p class="modal-hint" data-testid="route-check-context">
          路线 #{{ routeCheckRow ? routeCheckRow.id : '' }}：起始「{{ routeCheckRow ? routeCheckRow['起始点位'] : '' }}」→
          终止「{{ routeCheckRow ? routeCheckRow['终止点位'] : '' }}」
        </p>
        <label class="create-field">
          <span>原路径编号（点位路径编号）</span>
          <input v-model="routeCode" data-testid="route-code-input" placeholder="例如：BP-01" />
        </label>
        <p v-if="routeCheckResult" class="notice-text modal-notice" data-testid="route-reconcile-result">
          {{ routeCheckResult }}
        </p>
        <p v-if="routeCheckError" class="error-text modal-error" role="alert" data-testid="route-reconcile-error">
          {{ routeCheckError }}
        </p>
        <div class="page-actions">
          <button class="btn" type="button" data-testid="route-reconcile-cancel" @click="closeRouteCheck">关闭</button>
          <button class="btn" type="button" data-testid="route-check" :disabled="routeChecking" @click="runRouteCheck">
            {{ routeChecking ? '核对中…' : '核对起止地点' }}
          </button>
          <button class="btn primary" type="button" data-testid="route-confirm" :disabled="routeConfirming" @click="confirmRouteFromModal">
            核对无误，确认路线
          </button>
        </div>
      </div>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text" data-testid="page-error">{{ errorMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  checkRouteReferences,
  confirmRouteEntry,
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  rescanEntries,
  runAction as applyAction,
  saveSiteReview,
  siteRecoveryReport,
} from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import type { ModuleRecoveryReport } from '@/data/recovery'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const isSite = meta.key === 'site'
const isRoute = meta.key === 'route'

const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const noticeMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})

const recovery = ref<ModuleRecoveryReport | null>(null)
const recoveryBusy = ref(false)
const showRecoveryBanner = computed(() => {
  const report = recovery.value
  if (!report) return false
  return (
    report.recovered > 0 ||
    report.review > 0 ||
    report.shape === 'single-object' ||
    report.shape === 'object-map' ||
    report.shape === 'json-string' ||
    report.shape === 'invalid'
  )
})

const showReview = ref(false)
const reviewRow = ref<EntryRow | null>(null)
const reviewValues = ref<Record<string, string>>({})
const reviewError = ref('')
const reviewSaving = ref(false)

const showRouteCheck = ref(false)
const routeCheckRow = ref<EntryRow | null>(null)
const routeCode = ref('')
const routeCheckResult = ref('')
const routeCheckError = ref('')
const routeChecking = ref(false)
const routeConfirming = ref(false)

let noticeTimer: ReturnType<typeof setTimeout> | null = null
function setNotice(message: string) {
  noticeMessage.value = message
  if (noticeTimer) clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => {
    noticeMessage.value = ''
  }, 8000)
}

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function resetFilters() {
  filters.value = {}
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
    setNotice(`已导出${meta.name}清单（${total.value} 条），请在下载文件中核对`)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '导出失败'
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    setNotice(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '登记失败'
  } finally {
    creating.value = false
  }
}

async function runAction(action: string, row: EntryRow) {
  errorMessage.value = ''
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    if (!result.ok) throw new Error(result.message)
    setNotice(result.message)
    await reload()
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败'
  }
}

async function rescanRecovery() {
  recoveryBusy.value = true
  errorMessage.value = ''
  try {
    const reports = rescanEntries()
    recovery.value = reports['site'] ?? null
    await reload()
    const report = recovery.value
    setNotice(
      report
        ? `恢复扫描完成：共 ${report.total} 条点位，可识别 ${report.recognized} 条（北坡 ${report.beipo} 条），待核对 ${report.review} 条`
        : '恢复扫描完成',
    )
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '恢复扫描失败'
  } finally {
    recoveryBusy.value = false
  }
}

function openReview(row: EntryRow) {
  reviewRow.value = row
  reviewValues.value = Object.fromEntries(meta.fields.map((field) => [field, String(row[field] ?? '')]))
  reviewError.value = ''
  errorMessage.value = ''
  showReview.value = true
}

function closeReview() {
  showReview.value = false
  reviewRow.value = null
  reviewError.value = ''
}

async function submitReview(andConfirm: boolean) {
  if (!reviewRow.value) return
  reviewSaving.value = true
  reviewError.value = ''
  errorMessage.value = ''
  try {
    const result = saveSiteReview(Number(reviewRow.value.id), reviewValues.value)
    if (!result.ok) {
      // 冲突或校验失败：保留弹窗与本次填写内容，提示用户重新选择，不关闭、不合并。
      reviewError.value = result.message
      errorMessage.value = result.message
      return
    }
    setNotice(result.message)
    if (andConfirm) {
      const confirm = applyAction('site', Number(reviewRow.value.id), '确认点位')
      if (!confirm.ok) {
        reviewError.value = confirm.message
        errorMessage.value = confirm.message
        await reload()
        return
      }
      setNotice(confirm.message)
    }
    closeReview()
    await reload()
  } catch (error) {
    reviewError.value = error instanceof Error ? error.message : '核对保存失败'
  } finally {
    reviewSaving.value = false
  }
}

function detectRouteCode(row: EntryRow): string {
  const text = meta.fields.map((field) => String(row[field] ?? '')).join(' ')
  // 优先取真正的编号形态（BP-01 / ROUTE-BP-01 / 北坡-01），不要把裸词「北坡」当编号。
  const patterns = [
    /[A-Za-z]{1,6}[-_]?\d{1,4}/,
    /北坡[\s\-_：:]*[A-Za-z]{0,4}[-_]?\d{1,4}/,
    /(?:路径编号|原编号|原路径编号)[：: ]*([A-Za-z0-9\-_]{2,20})/,
  ]
  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match && /\d/.test(match[0])) return match[0]
  }
  return ''
}

function openRouteCheck(row: EntryRow) {
  routeCheckRow.value = row
  routeCode.value = detectRouteCode(row)
  routeCheckResult.value = ''
  routeCheckError.value = ''
  errorMessage.value = ''
  showRouteCheck.value = true
}

function closeRouteCheck() {
  showRouteCheck.value = false
  routeCheckRow.value = null
  routeCheckResult.value = ''
  routeCheckError.value = ''
}

async function runRouteCheck() {
  if (!routeCheckRow.value) return
  routeChecking.value = true
  routeCheckError.value = ''
  routeCheckResult.value = ''
  try {
    const result = checkRouteReferences(Number(routeCheckRow.value.id), routeCode.value)
    if (result.ok) {
      routeCheckResult.value = result.message
    } else {
      routeCheckError.value = result.message
      errorMessage.value = result.message
    }
  } catch (error) {
    routeCheckError.value = error instanceof Error ? error.message : '路线核对失败'
  } finally {
    routeChecking.value = false
  }
}

async function confirmRouteFromModal() {
  if (!routeCheckRow.value) return
  routeConfirming.value = true
  routeCheckError.value = ''
  errorMessage.value = ''
  try {
    const result = confirmRouteEntry(Number(routeCheckRow.value.id), routeCode.value)
    if (!result.ok) {
      routeCheckError.value = result.message
      errorMessage.value = result.message
      return
    }
    setNotice(result.message)
    closeRouteCheck()
    await reload()
  } catch (error) {
    routeCheckError.value = error instanceof Error ? error.message : '路线确认失败'
  } finally {
    routeConfirming.value = false
  }
}

let requestNumber = 0
async function reload() {
  const current = ++requestNumber
  errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    if (isSite) recovery.value = siteRecoveryReport()
  } catch (error) {
    if (current === requestNumber) errorMessage.value = error instanceof Error ? error.message : '业务列表读取失败'
  }
}

onMounted(reload)
</script>
