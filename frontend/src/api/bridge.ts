import {
  checkRouteReferences,
  confirmRouteEntry,
  createEntry,
  downloadEntries,
  exportEntries,
  listEntries,
  rescanEntries,
  runAction,
  saveSiteReview,
  siteRecoveryReport,
} from './local-service'
import { storageKey } from '@/data/local-store'

/**
 * 本地服务的只读/动作桥：浏览器端核对脚本（或负责人的控制台排查）
 * 可以通过 window.__fieldNotebook 直接驱动与工作台完全相同的数据逻辑。
 * 不参与界面渲染，也不改变任何业务规则。
 */
export function installFieldNotebookBridge(): void {
  if (typeof window === 'undefined') return
  const bridge = {
    storageKey: storageKey(),
    listEntries,
    createEntry,
    runAction,
    saveSiteReview,
    checkRouteReferences,
    confirmRouteEntry,
    exportEntries,
    downloadEntries,
    rescanEntries,
    siteRecoveryReport,
  }
  ;(window as unknown as Record<string, unknown>).__fieldNotebook = bridge
}
