/**
 * 合同档案 · 再查阅（跨版本查档）领域逻辑
 *
 * 与 material-circulation 的关系：
 * - 检索对象只来自 docket.deliveries（已经签发的实际签发记录）。
 *   docket.reviews 中仍处于「待审阅」的 R3 一类材料没有签发件，
 *   永远不会成为检索结果，其段落正文也不会进入再阅副本。
 * - 再阅流程拥有独立的再阅记录（ReReadCase）与再阅授权（ReReadGrant），
 *   挂在同一份 localStorage 台账的 reread 字段下。
 * - 每次交阅都冻结当时的段落与授权快照，生成一份可被交付件查验页
 *   独立打开、生成回执的 Copy；回执按 SHA-256 摘要绑定到具体副本。
 * - 主管撤回只影响「此后」的新交阅（currentScope），不溯及已经交付的副本。
 * - 结案有两条都被支持的路径：
 *   A. 凭迟到回执，按交付时授权给原两段副本结案（delivery-time）；
 *      之后新出副本只能包含当前仍获准的段落。
 *   B. 原两段副本转「待复核」，主管确认前 closeCase 一律拒绝；
 *      期间可另出单段新副本，并用它自己的新回执继续办理。
 *   旧回执的摘要与单段新件不同，verifyReceipt / attachCaseReceipt 都会拒绝。
 */
import {
  circulationStorageKey,
  copyDigest,
  loadDocket,
  updateDocket,
} from './material-circulation'
import type { Copy, Delivery, Docket, Receipt, Section } from './material-circulation'

export type ReReadGrantEntry = {
  sectionId: string
  /** 当前是否获准再阅；主管撤回后为 false，且只影响此后的交阅 */
  allowed: boolean
  updatedAt: string
  reason: string
  updatedBy: string
}

export type ReReadGrant = {
  reference: string
  /** 每个段落保留最新一条授权状态 */
  entries: ReReadGrantEntry[]
}

export type SearchTrace = {
  id: string
  at: string
  query: string
  matchedReferences: string[]
  selectedReference: string | null
}

export type ReReadCaseStatus = '待回执' | '可结案' | '待复核' | '已结案' | '复核驳回'

export type ReviewState = {
  status: 'none' | '待主管确认' | '已确认结案' | '已驳回'
  requestedAt: string | null
  reason: string
  resolvedAt: string | null
  by: string
}

export type ClosureMode = 'delivery-time' | 'review-confirmed'

export type ReReadClosure = {
  mode: ClosureMode
  closedAt: string
  note: string
}

/** 交阅当时的阅览范围快照（证明原副本的实际交付来历） */
export type ScopeSnapshotEntry = {
  sectionId: string
  allowed: boolean
  text: string
}

export type ReReadCase = {
  id: string
  /** 绑定的实际签发编号，例如 HT-041/R1；续办也绝不允许跳到别的版本 */
  reference: string
  documentId: string
  revision: string
  counterparty: string
  /** primary = 搜索选中后首次交阅；followup = 撤回后另出的后续副本 */
  variant: 'primary' | 'followup'
  parentCaseId: string | null
  title: string
  /** 实际交给收件人的可独立查验正文（冻结，不随后续授权变化） */
  copy: Copy
  /** copy 的稳定摘要，回执必须与它一致才能挂到本记录 */
  copyDigest: string
  deliveredAt: string
  scopeSnapshot: ScopeSnapshotEntry[]
  receipt: Receipt | null
  status: ReReadCaseStatus
  closure: ReReadClosure | null
  review: ReviewState
  searchQuery: string
  createdAt: string
}

export type ReReadStore = {
  cases: ReReadCase[]
  grants: ReReadGrant[]
  searches: SearchTrace[]
}

export type ReReadDocket = Docket & { reread?: ReReadStore }

export type EligibilityCode = 'archived' | 'awaiting-receipt' | 'issued-not-archived'

export type SearchResult = {
  reference: string
  documentId: string
  revision: string
  counterparty: string
  issuedAt: string
  acknowledgedAt: string | null
  archivedAt: string | null
  sectionCount: number
  readableSectionIds: string[]
  eligible: boolean
  eligibilityCode: EligibilityCode
  eligibilityLabel: string
  reason: string
  delivery: Delivery
}

export type ScopeRow = {
  section: Section
  allowed: boolean
  entry: ReReadGrantEntry | null
}

export type CreateCaseParams = {
  reference: string
  at?: string
  parentCaseId?: string | null
  query?: string
}

export const REREAD_STORAGE_KEY = circulationStorageKey

export function emptyReReadStore(): ReReadStore {
  return { cases: [], grants: [], searches: [] }
}

export function asReReadDocket(docket: Docket): ReReadDocket {
  return docket as ReReadDocket
}

/** 确保台账上存在再阅子状态；旧版台账 / 外部种子数据都能兼容 */
export function ensureReread(docket: Docket): ReReadStore {
  const typed = asReReadDocket(docket)
  if (
    !typed.reread ||
    !Array.isArray(typed.reread.cases) ||
    !Array.isArray(typed.reread.grants) ||
    !Array.isArray(typed.reread.searches)
  ) {
    typed.reread = {
      cases: Array.isArray(typed.reread?.cases) ? typed.reread!.cases : [],
      grants: Array.isArray(typed.reread?.grants) ? typed.reread!.grants : [],
      searches: Array.isArray(typed.reread?.searches) ? typed.reread!.searches : [],
    }
  }
  return typed.reread
}

export function loadReReadDocket(storage: Storage): ReReadDocket {
  const docket = loadDocket(storage)
  ensureReread(docket)
  return asReReadDocket(docket)
}

function findDelivery(docket: Docket, reference: string): Delivery {
  const delivery = docket.deliveries.find(item => item.copy.reference === reference)
  if (!delivery) throw new Error('没有这份实际签发记录，请从再查阅检索结果中重新选中')
  return delivery
}

export function getReReadCase(docket: Docket, caseId: string): ReReadCase {
  const store = ensureReread(docket)
  const record = store.cases.find(item => item.id === caseId)
  if (!record) throw new Error('再阅记录不存在，请从本次搜索留下的记录中重新打开')
  return record
}

/**
 * 计算某签发记录「这次」具备的阅览范围。
 * 基线是签发副本里明确标为「对方可阅」的段落（签发时已过滤仅供经办段）；
 * 主管撤回记录覆盖基线，撤回只改变当前状态。
 */
export function scopeRowsFor(docket: Docket, reference: string): ScopeRow[] {
  const delivery = findDelivery(docket, reference)
  const store = ensureReread(docket)
  const grant = store.grants.find(item => item.reference === reference)
  return delivery.copy.sections.map(section => {
    const entry = grant?.entries.find(item => item.sectionId === section.id) ?? null
    return { section, allowed: entry ? entry.allowed : true, entry }
  })
}

function eligibilityOf(delivery: Delivery): Omit<SearchResult, 'reference' | 'documentId' | 'revision' | 'counterparty' | 'issuedAt' | 'sectionCount' | 'readableSectionIds' | 'delivery'> {
  if (!delivery.acknowledgedAt) {
    return {
      acknowledgedAt: delivery.acknowledgedAt,
      archivedAt: delivery.archivedAt,
      eligible: false,
      eligibilityCode: 'awaiting-receipt',
      eligibilityLabel: '尚未收件',
      reason: '该签发件尚未登记收件，不属于已归档档案，不能从再查阅入口办理',
    }
  }
  if (!delivery.archivedAt) {
    return {
      acknowledgedAt: delivery.acknowledgedAt,
      archivedAt: delivery.archivedAt,
      eligible: false,
      eligibilityCode: 'issued-not-archived',
      eligibilityLabel: '已收件未归档',
      reason: '该签发件已完成收件但尚未归档，暂不能办理档案再查阅',
    }
  }
  return {
    acknowledgedAt: delivery.acknowledgedAt,
    archivedAt: delivery.archivedAt,
    eligible: true,
    eligibilityCode: 'archived',
    eligibilityLabel: '已归档 · 可办理再查阅',
    reason: '已归档的实际签发记录，可核对本次阅览范围并交阅可查验正文',
  }
}

/**
 * 按合同号或对方身份检索可办理再查阅的「实际签发记录」。
 * 匹配 documentId / counterparty / reference / revision 的包含子串；
 * 待审阅 review（R3）不是签发记录，天然不参与。
 */
export function searchReReadable(docket: Docket, query: string): SearchResult[] {
  ensureReread(docket)
  const keyword = query.trim().toLowerCase()
  const rows = docket.deliveries.map(delivery => {
    const base = eligibilityOf(delivery)
    return {
      reference: delivery.copy.reference,
      documentId: delivery.copy.documentId,
      revision: delivery.copy.revision,
      counterparty: delivery.copy.counterparty,
      issuedAt: delivery.copy.issuedAt,
      sectionCount: delivery.copy.sections.length,
      readableSectionIds: delivery.copy.sections.map(section => section.id),
      delivery,
      ...base,
    } satisfies SearchResult
  })
  const matched = keyword
    ? rows.filter(row =>
      [row.documentId, row.counterparty, row.reference, row.revision]
        .some(field => field.toLowerCase().includes(keyword)),
    )
    : rows
  return matched.sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1
    return a.reference.localeCompare(b.reference)
  })
}

/** 记录一次搜索留痕（搜索入口留下的轨迹），最多保留 50 条 */
export function recordSearch(
  docket: Docket,
  query: string,
  matchedReferences: string[],
  selectedReference: string | null = null,
  at: string = new Date().toISOString(),
): SearchTrace {
  const store = ensureReread(docket)
  const seq = store.searches.length + 1
  const trace: SearchTrace = {
    id: `SEARCH-${String(seq).padStart(3, '0')}`,
    at,
    query: query.trim(),
    matchedReferences,
    selectedReference,
  }
  store.searches.push(trace)
  if (store.searches.length > 50) store.searches = store.searches.slice(-50)
  return trace
}

/** 主管撤回某一段「此后」的再阅授权；不修改任何已交付副本 */
export function withdrawSectionGrant(
  docket: Docket,
  reference: string,
  sectionId: string,
  at: string,
  reason = '主管撤回该段此后的再阅授权',
  updatedBy = '主管',
): ReReadGrantEntry {
  const rows = scopeRowsFor(docket, reference)
  const row = rows.find(item => item.section.id === sectionId)
  if (!row) throw new Error('该签发记录中没有这个段落，无法撤回其再阅授权')
  if (row.entry && !row.entry.allowed) throw new Error('该段落的再阅授权已经撤回，无需重复操作')
  const store = ensureReread(docket)
  let grant = store.grants.find(item => item.reference === reference)
  if (!grant) {
    grant = { reference, entries: [] }
    store.grants.push(grant)
  }
  const entry: ReReadGrantEntry = {
    sectionId,
    allowed: false,
    updatedAt: at,
    reason: reason.trim() || '主管撤回该段此后的再阅授权',
    updatedBy: updatedBy.trim() || '主管',
  }
  const index = grant.entries.findIndex(item => item.sectionId === sectionId)
  if (index >= 0) grant.entries[index] = entry
  else grant.entries.push(entry)
  return entry
}

function nextCaseId(store: ReReadStore): string {
  let max = 0
  for (const item of store.cases) {
    const match = /^RR-(\d+)$/.exec(item.id)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return `RR-${String(max + 1).padStart(3, '0')}`
}

function buildClosureNote(record: ReReadCase, mode: ClosureMode): string {
  if (mode === 'review-confirmed') {
    return `经主管复核确认后结案：${record.copy.sections.length} 段副本的实际交付来历与回执摘要均已核对，授权撤回不溯及此前交付。`
  }
  if (record.variant === 'followup') {
    return `按当前仍获准的 ${record.copy.sections.length} 段出件，并以本单段新件自己的回执结案；旧两段副本回执不替代本件回执。`
  }
  return `按交付时授权结案：交阅当时 ${record.copy.sections.length} 段均在阅览范围内，迟到回执摘要与该两段副本一致；此后主管撤回一段授权不改变该副本的交付效力。`
}

/**
 * 从选中的签发记录交阅一份可独立查验的正文，生成再阅记录。
 * 副本段落取「当前仍获准」的范围并冻结；parentCaseId 用于撤回后的续办新件。
 */
export async function createReReadCase(
  storage: Storage,
  params: CreateCaseParams,
): Promise<ReReadCase> {
  const at = params.at ?? new Date().toISOString()
  const base = loadReReadDocket(storage)
  const delivery = findDelivery(base, params.reference)
  if (!delivery.archivedAt) {
    throw new Error('该签发记录尚未归档，不能从档案再查阅入口交阅')
  }
  if (params.parentCaseId) getReReadCase(base, params.parentCaseId)
  const rows = scopeRowsFor(base, params.reference)
  const allowedRows = rows.filter(row => row.allowed)
  if (!allowedRows.length) {
    throw new Error('该签发记录当前没有获准再阅的段落，无法交阅正文')
  }
  const sections: Section[] = allowedRows.map(row => ({ ...row.section }))
  const copy: Copy = {
    reference: delivery.copy.reference,
    documentId: delivery.copy.documentId,
    revision: delivery.copy.revision,
    counterparty: delivery.copy.counterparty,
    sections,
    issuedAt: at,
  }
  const digest = await copyDigest(copy)
  const store = ensureReread(base)
  const record: ReReadCase = {
    id: nextCaseId(store),
    reference: params.reference,
    documentId: copy.documentId,
    revision: copy.revision,
    counterparty: copy.counterparty,
    variant: params.parentCaseId ? 'followup' : 'primary',
    parentCaseId: params.parentCaseId ?? null,
    title: params.parentCaseId
      ? `撤回后续办新副本（${sections.length} 段）`
      : `搜索交阅副本（${sections.length} 段）`,
    copy,
    copyDigest: digest,
    deliveredAt: at,
    scopeSnapshot: rows.map(row => ({
      sectionId: row.section.id,
      allowed: row.allowed,
      text: row.section.text,
    })),
    receipt: null,
    status: '待回执',
    closure: null,
    review: { status: 'none', requestedAt: null, reason: '', resolvedAt: null, by: '' },
    searchQuery: params.query ?? '',
    createdAt: at,
  }
  updateDocket(storage, current => {
    ensureReread(current).cases.push(record)
  })
  return record
}

/** 把已通过 verifyReceipt 核对的回执挂到具体再阅记录，并做摘要二次绑定 */
export function attachCaseReceipt(docket: Docket, caseId: string, receipt: Receipt): ReReadCase {
  const record = getReReadCase(docket, caseId)
  if (record.status === '已结案') throw new Error('该再阅记录已经结案，不能再登记回执')
  if (receipt.reference !== record.reference) {
    throw new Error('回执的签发编号与这条再阅记录不一致，不能串件办理')
  }
  if (receipt.copyDigest !== record.copyDigest) {
    throw new Error('回执摘要与这份再阅副本不匹配：旧回执不能替另出的新件结案')
  }
  if (record.receipt && record.receipt.acknowledgedAt !== receipt.acknowledgedAt) {
    throw new Error('该再阅副本已经登记过不同时间的收件回执')
  }
  record.receipt = receipt
  if (record.status === '待回执') record.status = '可结案'
  return record
}

/** 路径 B：把原两段副本转待复核；此后结案会被拒绝，直到主管确认 */
export function escalateCaseToReview(
  docket: Docket,
  caseId: string,
  reason: string,
  at: string,
): ReReadCase {
  const record = getReReadCase(docket, caseId)
  if (record.status === '已结案') throw new Error('该再阅记录已经结案，无需转复核')
  if (record.status === '复核驳回') throw new Error('该记录已被主管驳回')
  if (record.review.status === '已确认结案' || record.review.status === '已驳回') {
    throw new Error('该记录的复核已有主管结论，不能再次转待复核')
  }
  if (!record.receipt) throw new Error('请先载入能证明原两段副本的真实回执，再转待复核')
  if (record.status === '待复核') throw new Error('该原两段副本已经处于待复核状态')
  record.status = '待复核'
  record.review = {
    status: '待主管确认',
    requestedAt: at,
    reason: reason.trim() || '迟到回执与交付时授权需主管复核确认',
    resolvedAt: null,
    by: '',
  }
  return record
}

/** 主管对待复核记录作出确认 / 驳回 */
export function supervisorReviewCase(
  docket: Docket,
  caseId: string,
  decision: 'confirm' | 'reject',
  at: string,
  by = '主管',
  note = '',
): ReReadCase {
  const record = getReReadCase(docket, caseId)
  if (record.status !== '待复核' || record.review.status !== '待主管确认') {
    throw new Error('只有待主管确认的复核记录才能作出主管决定')
  }
  record.review.by = by.trim() || '主管'
  record.review.resolvedAt = at
  if (decision === 'confirm') {
    record.review.status = '已确认结案'
    if (note.trim()) record.review.reason = `${record.review.reason}｜主管意见：${note.trim()}`
    record.status = '可结案'
  } else {
    record.review.status = '已驳回'
    if (note.trim()) record.review.reason = `${record.review.reason}｜主管驳回：${note.trim()}`
    record.status = '复核驳回'
  }
  return record
}

/**
 * 实际办理结案。
 * - 待复核且主管未确认：硬性拒绝（路径 B 的闸门）。
 * - 必须持有与本副本摘要一致的回执（迟到回执 / 新单段件自己的新回执）。
 * - mode 缺省时按记录状态选择交付时授权或主管确认。
 */
export function closeReReadCase(
  docket: Docket,
  caseId: string,
  at: string,
  mode?: ClosureMode,
): ReReadCase {
  const record = getReReadCase(docket, caseId)
  if (record.status === '已结案') throw new Error('该再阅记录已经结案')
  if (record.status === '复核驳回') throw new Error('主管已驳回该复核，不能结案')
  if (record.status === '待复核') {
    throw new Error('原两段副本已转待复核，主管确认前拒绝结案')
  }
  if (!record.receipt) throw new Error('尚未载入与本副本匹配的收件回执，不能结案')
  if (record.receipt.copyDigest !== record.copyDigest) {
    throw new Error('回执摘要与本副本不一致，不能用别的副本回执结案')
  }
  const resolvedMode: ClosureMode = mode ?? (
    record.review.status === '已确认结案' ? 'review-confirmed' : 'delivery-time'
  )
  if (resolvedMode === 'review-confirmed' && record.review.status !== '已确认结案') {
    throw new Error('主管尚未确认复核，不能按复核确认结案')
  }
  record.status = '已结案'
  record.closure = { mode: resolvedMode, closedAt: at, note: buildClosureNote(record, resolvedMode) }
  return record
}

/** 重开查看记录：返回刷新后的记录（UI 重新读取台账并定位） */
export function reopenReReadCase(storage: Storage, caseId: string): ReReadCase {
  return getReReadCase(loadReReadDocket(storage), caseId)
}

// ────────────────────────────────────────────────────────────────
// 验收场景种子：同一合同 HT-041 的 R1（已归档，两段可阅）、
// R2（已签发尚未收件）、R3（待审阅，仅经办可见）。
// ────────────────────────────────────────────────────────────────

export const ACCEPTANCE_SCENARIO = {
  documentId: 'HT-041',
  counterparty: '北岭设备合作方',
  r1Reference: 'HT-041/R1',
  r2Reference: 'HT-041/R2',
  r3Reference: 'HT-041/R3',
  r1SectionHandover: 'r1-handover',
  r1SectionWarranty: 'r1-warranty',
  r1InternalSection: 'r1-internal-note',
  r3SecretMarker: 'R3-待审秘密-MARKER-R3-SECRET-7Q',
  timestamps: {
    r1Issued: '2026-12-08T09:00:00.000Z',
    r1Received: '2026-12-08T10:30:00.000Z',
    r1Archived: '2026-12-09T08:00:00.000Z',
    r2Issued: '2026-12-10T09:00:00.000Z',
    r3Registered: '2026-12-11T01:00:00.000Z',
  },
} as const

export async function buildAcceptanceDocket(): Promise<ReReadDocket> {
  const t = ACCEPTANCE_SCENARIO.timestamps
  const r1Sections: Section[] = [
    {
      id: ACCEPTANCE_SCENARIO.r1SectionHandover,
      text: 'R1 第一段：验收件于周五 16 时在三号库交接，双方现场清点并签署交接单。',
      format: '重点',
      scope: '对方可阅',
    },
    {
      id: ACCEPTANCE_SCENARIO.r1SectionWarranty,
      text: 'R1 第二段：设备质保期十二个月，随机备件随首批货物一并交付。',
      format: '正文',
      scope: '对方可阅',
    },
    {
      id: ACCEPTANCE_SCENARIO.r1InternalSection,
      text: 'R1 经办备注：备用验收人由经办律师另行确认，不对外交付。',
      format: '强调',
      scope: '仅供经办',
    },
  ]
  const r1CopySections = r1Sections.filter(section => section.scope === '对方可阅')
  const r1Copy: Copy = {
    reference: ACCEPTANCE_SCENARIO.r1Reference,
    documentId: ACCEPTANCE_SCENARIO.documentId,
    revision: 'R1',
    counterparty: ACCEPTANCE_SCENARIO.counterparty,
    sections: r1CopySections.map(section => ({ ...section })),
    issuedAt: t.r1Issued,
  }
  const r1Digest = await copyDigest(r1Copy)

  const r2Sections: Section[] = [
    {
      id: 'r2-payment',
      text: 'R2 第一段：付款方式调整为验收合格后三十日内电汇。',
      format: '正文',
      scope: '对方可阅',
    },
    {
      id: 'r2-site',
      text: 'R2 第二段：交货地点改为东港二号仓。',
      format: '强调',
      scope: '对方可阅',
    },
    { id: 'r2-internal', text: 'R2 经办备注：付款账户变更需财务复核。', format: '正文', scope: '仅供经办' },
  ]
  const r2Copy: Copy = {
    reference: ACCEPTANCE_SCENARIO.r2Reference,
    documentId: ACCEPTANCE_SCENARIO.documentId,
    revision: 'R2',
    counterparty: ACCEPTANCE_SCENARIO.counterparty,
    sections: r2Sections.filter(section => section.scope === '对方可阅').map(section => ({ ...section })),
    issuedAt: t.r2Issued,
  }

  const r3Sections: Section[] = [
    {
      id: 'r3-secret',
      text: `${ACCEPTANCE_SCENARIO.r3SecretMarker}：尚未核准的调价底线与内部审批意见，仅经办可见。`,
      format: '删除线',
      scope: '仅供经办',
    },
    {
      id: 'r3-draft-clause',
      text: 'R3 待审草稿：拟增加逾期交货违约金条款，仍在内部审阅。',
      format: '正文',
      scope: '对方可阅',
    },
  ]

  return {
    reviews: [
      {
        packet: {
          documentId: ACCEPTANCE_SCENARIO.documentId,
          revision: 'R1',
          counterparty: ACCEPTANCE_SCENARIO.counterparty,
          sections: r1Sections,
        },
        state: '已签发',
        reason: '',
      },
      {
        packet: {
          documentId: ACCEPTANCE_SCENARIO.documentId,
          revision: 'R2',
          counterparty: ACCEPTANCE_SCENARIO.counterparty,
          sections: r2Sections,
        },
        state: '已签发',
        reason: '',
      },
      {
        packet: {
          documentId: ACCEPTANCE_SCENARIO.documentId,
          revision: 'R3',
          counterparty: ACCEPTANCE_SCENARIO.counterparty,
          sections: r3Sections,
        },
        state: '待审阅',
        reason: '',
      },
    ],
    deliveries: [
      {
        copy: r1Copy,
        acknowledgedAt: t.r1Received,
        archivedAt: t.r1Archived,
        receipt: { reference: r1Copy.reference, copyDigest: r1Digest, acknowledgedAt: t.r1Received },
      },
      { copy: r2Copy, acknowledgedAt: null, archivedAt: null },
    ],
    replies: [],
    dispatches: [],
    reread: emptyReReadStore(),
  }
}

/** 写入 R1/R2/R3 验收场景（覆盖当前流转台账），返回写入的台账 */
export async function seedAcceptanceScenario(storage: Storage): Promise<ReReadDocket> {
  const docket = await buildAcceptanceDocket()
  storage.setItem(REREAD_STORAGE_KEY, JSON.stringify(docket))
  return docket
}
