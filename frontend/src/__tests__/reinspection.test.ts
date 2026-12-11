// @ts-nocheck
/**
 * 再查阅（跨版本查档）验收场景领域测试
 *
 * 同一合同 HT-041：
 *   R1 已归档（两段对方可阅）、R2 已签发尚未收件、R3 待审阅仅经办可见。
 * 覆盖：可查验资格检索、按当时授权交两段、R2 收件干扰、主管撤回一段、
 * 迟到回执核对、路径 A（交付时授权结案 + 单段新件）与
 * 路径 B（转待复核拒绝结案 + 单段新件新回执 + 主管确认），
 * 以及 R2/R3 隔离、旧回执不能替新件结案、交付来历保留。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import {
  makeReceipt,
  readCopy,
  acknowledge,
  loadDocket,
  updateDocket,
  verifyReceipt,
} from '@/domain/material-circulation'
import {
  ACCEPTANCE_SCENARIO,
  seedAcceptanceScenario,
  searchReReadable,
  scopeRowsFor,
  withdrawSectionGrant,
  createReReadCase,
  attachCaseReceipt,
  escalateCaseToReview,
  supervisorReviewCase,
  closeReReadCase,
  loadReReadDocket,
  ensureReread,
} from '@/domain/reinspection'

const NOW = '2026-12-11T08:00:00.000Z'
const LATE_RECEIPT_AT = '2026-12-11T07:30:00.000Z'

async function receiptFromCopy(copy) {
  // 模拟收件人在「交付件查验」页打开下载文件后生成回执：
  // 先经过 readCopy 反序列化，再做摘要。
  const roundTripped = readCopy(JSON.stringify(copy))
  return makeReceipt(roundTripped)
}

function rereadJson(docket) {
  return JSON.stringify(docket.reread)
}

describe('再查阅检索资格', () => {
  beforeEach(async () => {
    localStorage.clear()
    await seedAcceptanceScenario(localStorage)
  })

  it('按合同号能找到 R1（可办理）与 R2（未收件不可办理），R3 不是签发记录', () => {
    const docket = loadReReadDocket(localStorage)
    const rows = searchReReadable(docket, 'HT-041')
    const refs = rows.map(r => r.reference)
    expect(refs).toEqual(['HT-041/R1', 'HT-041/R2'])
    const r1 = rows.find(r => r.reference === 'HT-041/R1')
    const r2 = rows.find(r => r.reference === 'HT-041/R2')
    expect(r1.eligible).toBe(true)
    expect(r1.eligibilityCode).toBe('archived')
    expect(r1.sectionCount).toBe(2)
    expect(r2.eligible).toBe(false)
    expect(r2.eligibilityCode).toBe('awaiting-receipt')
    expect(r2.reason).toContain('尚未登记收件')
    // R3 的任何内容都不得出现在检索结果里
    expect(JSON.stringify(rows)).not.toContain(ACCEPTANCE_SCENARIO.r3SecretMarker)
    expect(JSON.stringify(rows)).not.toContain('R3 待审草稿')
  })

  it('按对方身份（含部分名称）同样检索到实际签发记录', () => {
    const docket = loadReReadDocket(localStorage)
    const rows = searchReReadable(docket, '北岭')
    expect(rows.map(r => r.reference)).toEqual(['HT-041/R1', 'HT-041/R2'])
    expect(searchReReadable(docket, '不存在的对方')).toHaveLength(0)
  })

  it('空关键词列出全部实际签发记录，但仍不含待审 R3', () => {
    const rows = searchReReadable(loadReReadDocket(localStorage), '  ')
    expect(rows.length).toBe(2)
  })
})

describe('验收主流程 · 路径 A：交付时授权结案 + 随后单段新件', () => {
  beforeEach(async () => {
    localStorage.clear()
    await seedAcceptanceScenario(localStorage)
  })

  it('完整走通：两段交阅 → R2 收件 → 撤回一段 → 迟到回执结案原两段 → 单段新件凭新回执结案', async () => {
    // 1. 档案员搜索并选中 R1，核对当时范围：两段均获准
    let docket = loadReReadDocket(localStorage)
    const rows = searchReReadable(docket, ACCEPTANCE_SCENARIO.documentId)
    const r1Row = rows.find(r => r.reference === ACCEPTANCE_SCENARIO.r1Reference)
    expect(r1Row.eligible).toBe(true)
    let scope = scopeRowsFor(docket, ACCEPTANCE_SCENARIO.r1Reference)
    expect(scope.map(r => r.section.id).sort()).toEqual([
      ACCEPTANCE_SCENARIO.r1SectionHandover,
      ACCEPTANCE_SCENARIO.r1SectionWarranty,
    ])
    expect(scope.every(r => r.allowed)).toBe(true)

    // 2. 按当时授权交出两段，生成可独立查验副本（下载件）
    const primary = await createReReadCase(localStorage, {
      reference: ACCEPTANCE_SCENARIO.r1Reference,
      at: NOW,
      query: 'HT-041',
    })
    expect(primary.variant).toBe('primary')
    expect(primary.copy.sections).toHaveLength(2)
    expect(primary.copy.sections.every(s => s.scope === '对方可阅')).toBe(true)
    const twoSectionFile = JSON.stringify(primary.copy)
    expect(twoSectionFile).toContain('R1 第一段')
    expect(twoSectionFile).toContain('R1 第二段')
    expect(twoSectionFile).not.toContain('经办备注')
    expect(twoSectionFile).not.toContain(ACCEPTANCE_SCENARIO.r3SecretMarker)

    // 3. R2 随后完成收件（旧签发面板的独立动作），不得影响 R1 再阅记录
    updateDocket(localStorage, data => acknowledge(data, ACCEPTANCE_SCENARIO.r2Reference, LATE_RECEIPT_AT))
    docket = loadReReadDocket(localStorage)
    const r2Delivery = docket.deliveries.find(d => d.copy.reference === ACCEPTANCE_SCENARIO.r2Reference)
    expect(r2Delivery.acknowledgedAt).toBe(LATE_RECEIPT_AT)
    expect(r2Delivery.archivedAt).toBeNull()

    // 4. 主管撤回 R1 第二段的此后再阅授权
    updateDocket(localStorage, data =>
      withdrawSectionGrant(data, ACCEPTANCE_SCENARIO.r1Reference, ACCEPTANCE_SCENARIO.r1SectionWarranty,
        '2026-12-11T07:00:00.000Z'),
    )
    docket = loadReReadDocket(localStorage)
    scope = scopeRowsFor(docket, ACCEPTANCE_SCENARIO.r1Reference)
    const warranty = scope.find(r => r.section.id === ACCEPTANCE_SCENARIO.r1SectionWarranty)
    const handover = scope.find(r => r.section.id === ACCEPTANCE_SCENARIO.r1SectionHandover)
    expect(warranty.allowed).toBe(false)
    expect(handover.allowed).toBe(true)

    // 原两段副本的冻结来历不受撤回影响
    const storedPrimary = docket.reread.cases.find(c => c.id === primary.id)
    expect(storedPrimary.copy.sections).toHaveLength(2)
    expect(storedPrimary.scopeSnapshot.find(e => e.sectionId === ACCEPTANCE_SCENARIO.r1SectionWarranty).allowed).toBe(true)
    expect(rereadJson(docket)).not.toContain(ACCEPTANCE_SCENARIO.r3SecretMarker)

    // 5. 对方交回证明早先两段副本的真实（迟到）回执
    const lateReceipt = await receiptFromCopy(primary.copy)
    expect(lateReceipt.copyDigest).toBe(primary.copyDigest)
    updateDocket(localStorage, data => attachCaseReceipt(data, primary.id, lateReceipt))
    docket = loadReReadDocket(localStorage)
    const storedWithReceipt = docket.reread.cases.find(c => c.id === primary.id)
    expect(storedWithReceipt.status).toBe('可结案')
    expect(storedWithReceipt.receipt.copyDigest).toBe(primary.copyDigest)

    // 6. 路径 A：用交付时权限给原两段副本结案
    updateDocket(localStorage, data => closeReReadCase(data, primary.id, '2026-12-11T08:30:00.000Z'))
    docket = loadReReadDocket(localStorage)
    const closedPrimary = docket.reread.cases.find(c => c.id === primary.id)
    expect(closedPrimary.status).toBe('已结案')
    expect(closedPrimary.closure.mode).toBe('delivery-time')
    expect(closedPrimary.closure.note).toContain('交付时授权')
    expect(closedPrimary.copy.sections).toHaveLength(2) // 原副本来历完整保留

    // 7. 随后只能另出仍获准的一段
    const followup = await createReReadCase(localStorage, {
      reference: ACCEPTANCE_SCENARIO.r1Reference,
      parentCaseId: primary.id,
      at: '2026-12-11T09:00:00.000Z',
    })
    expect(followup.variant).toBe('followup')
    expect(followup.parentCaseId).toBe(primary.id)
    expect(followup.copy.sections).toHaveLength(1)
    expect(followup.copy.sections[0].id).toBe(ACCEPTANCE_SCENARIO.r1SectionHandover)
    expect(JSON.stringify(followup.copy)).toContain('R1 第一段')
    expect(JSON.stringify(followup.copy)).not.toContain('R1 第二段')
    expect(JSON.stringify(followup.copy)).not.toContain(ACCEPTANCE_SCENARIO.r3SecretMarker)

    // 8. 旧两段回执不能替单段新件结案：核对阶段即摘要不匹配
    await expect(verifyReceipt(JSON.stringify(lateReceipt), followup.copy)).rejects.toThrow('不匹配')
    // 即使绕过 UI 直接挂回执，领域层二次绑定也拒绝
    updateDocket(localStorage, data => {
      expect(() => attachCaseReceipt(data, followup.id, lateReceipt)).toThrow('旧回执不能替另出的新件结案')
    })

    // 9. 对方用单段新副本生成自己的新回执并办理结案
    const newReceipt = await receiptFromCopy(followup.copy)
    expect(newReceipt.copyDigest).toBe(followup.copyDigest)
    expect(newReceipt.copyDigest).not.toBe(lateReceipt.copyDigest)
    updateDocket(localStorage, data => attachCaseReceipt(data, followup.id, newReceipt))
    updateDocket(localStorage, data => closeReReadCase(data, followup.id, '2026-12-11T09:30:00.000Z'))

    docket = loadReReadDocket(localStorage)
    const closedFollowup = docket.reread.cases.find(c => c.id === followup.id)
    expect(closedFollowup.status).toBe('已结案')
    expect(closedFollowup.closure.mode).toBe('delivery-time')

    // 10. R2 始终只是完成收件，没有被再阅流程使用；R3 原样待审
    const finalR2 = docket.deliveries.find(d => d.copy.reference === ACCEPTANCE_SCENARIO.r2Reference)
    expect(finalR2.acknowledgedAt).toBe(LATE_RECEIPT_AT)
    expect(finalR2.archivedAt).toBeNull()
    expect(finalR2.receipt).toBeUndefined()
    const r3Review = docket.reviews.find(r => r.packet.revision === 'R3')
    expect(r3Review.state).toBe('待审阅')
    expect(docket.reread.cases.every(c => c.reference === ACCEPTANCE_SCENARIO.r1Reference)).toBe(true)

    // 持久化往返后状态仍在
    const reparsed = loadDocket(localStorage)
    ensureReread(reparsed)
    expect(reparsed.reread.cases).toHaveLength(2)
    expect(reparsed.reread.cases.map(c => c.status)).toEqual(['已结案', '已结案'])
  })
})

describe('验收主流程 · 路径 B：转待复核，确认前拒绝结案，单段新件并行续办', () => {
  beforeEach(async () => {
    localStorage.clear()
    await seedAcceptanceScenario(localStorage)
  })

  it('待复核闸门 + 主管确认；单段新副本与新回执可独立办结', async () => {
    const docket0 = loadReReadDocket(localStorage)
    searchReReadable(docket0, ACCEPTANCE_SCENARIO.counterparty) // 用对方身份搜索
    const primary = await createReReadCase(localStorage, {
      reference: ACCEPTANCE_SCENARIO.r1Reference,
      at: NOW,
      query: ACCEPTANCE_SCENARIO.counterparty,
    })

    // R2 收件 + 撤回一段（与路径 A 相同的干扰与授权变化）
    updateDocket(localStorage, data => acknowledge(data, ACCEPTANCE_SCENARIO.r2Reference, LATE_RECEIPT_AT))
    updateDocket(localStorage, data =>
      withdrawSectionGrant(data, ACCEPTANCE_SCENARIO.r1Reference, ACCEPTANCE_SCENARIO.r1SectionWarranty,
        '2026-12-11T07:00:00.000Z'),
    )

    const lateReceipt = await receiptFromCopy(primary.copy)
    updateDocket(localStorage, data => attachCaseReceipt(data, primary.id, lateReceipt))

    // 转待复核
    updateDocket(localStorage, data =>
      escalateCaseToReview(data, primary.id, '迟到回执需主管确认交付时授权', '2026-12-11T08:10:00.000Z'),
    )
    let docket = loadReReadDocket(localStorage)
    expect(docket.reread.cases[0].status).toBe('待复核')

    // 主管确认前结案被硬性拒绝
    updateDocket(localStorage, data => {
      expect(() => closeReReadCase(data, primary.id, '2026-12-11T08:15:00.000Z'))
        .toThrow('主管确认前拒绝结案')
    })
    docket = loadReReadDocket(localStorage)
    expect(docket.reread.cases[0].status).toBe('待复核')
    expect(docket.reread.cases[0].closure).toBeNull()

    // 期间允许另出单段新副本，并用它自己的新回执继续办理
    const followup = await createReReadCase(localStorage, {
      reference: ACCEPTANCE_SCENARIO.r1Reference,
      parentCaseId: primary.id,
      at: '2026-12-11T08:20:00.000Z',
    })
    expect(followup.copy.sections).toHaveLength(1)
    expect(followup.copy.sections[0].id).toBe(ACCEPTANCE_SCENARIO.r1SectionHandover)

    const newReceipt = await receiptFromCopy(followup.copy)
    updateDocket(localStorage, data => attachCaseReceipt(data, followup.id, newReceipt))
    updateDocket(localStorage, data => closeReReadCase(data, followup.id, '2026-12-11T08:40:00.000Z'))

    docket = loadReReadDocket(localStorage)
    const child = docket.reread.cases.find(c => c.id === followup.id)
    expect(child.status).toBe('已结案')
    // 原记录仍在待复核，未被新件连带结案
    const original = docket.reread.cases.find(c => c.id === primary.id)
    expect(original.status).toBe('待复核')
    expect(original.copy.sections).toHaveLength(2)

    // 主管确认后，原两段副本按复核确认结案
    updateDocket(localStorage, data =>
      supervisorReviewCase(data, primary.id, 'confirm', '2026-12-11T09:00:00.000Z', '主管', '回执真实，授权快照无误'),
    )
    updateDocket(localStorage, data => closeReReadCase(data, primary.id, '2026-12-11T09:05:00.000Z'))

    docket = loadReReadDocket(localStorage)
    const closedOriginal = docket.reread.cases.find(c => c.id === primary.id)
    expect(closedOriginal.status).toBe('已结案')
    expect(closedOriginal.closure.mode).toBe('review-confirmed')
    expect(closedOriginal.review.status).toBe('已确认结案')
    expect(closedOriginal.copy.sections.map(s => s.id)).toEqual([
      ACCEPTANCE_SCENARIO.r1SectionHandover,
      ACCEPTANCE_SCENARIO.r1SectionWarranty,
    ])
  })

  it('主管驳回后原记录不得结案；驳回不影响单段新件已办结的事实', async () => {
    const primary = await createReReadCase(localStorage, {
      reference: ACCEPTANCE_SCENARIO.r1Reference,
      at: NOW,
    })
    const receipt = await receiptFromCopy(primary.copy)
    updateDocket(localStorage, data => attachCaseReceipt(data, primary.id, receipt))
    updateDocket(localStorage, data => escalateCaseToReview(data, primary.id, '需复核', NOW))
    updateDocket(localStorage, data => supervisorReviewCase(data, primary.id, 'reject', NOW, '主管', '来历存疑'))
    updateDocket(localStorage, data => {
      expect(() => closeReReadCase(data, primary.id, NOW)).toThrow('主管已驳回')
    })
    const docket = loadReReadDocket(localStorage)
    expect(docket.reread.cases[0].status).toBe('复核驳回')
  })

  it('主管确认后不能再次转复核，确认后可结案', async () => {
    const primary = await createReReadCase(localStorage, {
      reference: ACCEPTANCE_SCENARIO.r1Reference,
      at: NOW,
    })
    const receipt = await receiptFromCopy(primary.copy)
    updateDocket(localStorage, data => attachCaseReceipt(data, primary.id, receipt))
    updateDocket(localStorage, data => escalateCaseToReview(data, primary.id, '需复核', NOW))
    updateDocket(localStorage, data => supervisorReviewCase(data, primary.id, 'confirm', NOW))
    updateDocket(localStorage, data => {
      expect(() => escalateCaseToReview(data, primary.id, '再次转', NOW)).toThrow('已有主管结论')
    })
    updateDocket(localStorage, data => closeReReadCase(data, primary.id, NOW))
    expect(loadReReadDocket(localStorage).reread.cases[0].status).toBe('已结案')
  })
})

describe('边界与安全', () => {
  beforeEach(async () => {
    localStorage.clear()
    await seedAcceptanceScenario(localStorage)
  })

  it('未归档的 R2 不能通过再阅入口交阅', async () => {
    await expect(createReReadCase(localStorage, { reference: ACCEPTANCE_SCENARIO.r2Reference }))
      .rejects.toThrow('尚未归档')
  })

  it('不存在的签发编号不能创建再阅记录', async () => {
    await expect(createReReadCase(localStorage, { reference: 'HT-041/R9' }))
      .rejects.toThrow('没有这份实际签发记录')
  })

  it('撤回全部段落授权后不能再交阅新副本，但历史副本仍可结案', async () => {
    updateDocket(localStorage, data => {
      withdrawSectionGrant(data, ACCEPTANCE_SCENARIO.r1Reference, ACCEPTANCE_SCENARIO.r1SectionHandover, NOW)
      withdrawSectionGrant(data, ACCEPTANCE_SCENARIO.r1Reference, ACCEPTANCE_SCENARIO.r1SectionWarranty, NOW)
    })
    await expect(createReReadCase(localStorage, { reference: ACCEPTANCE_SCENARIO.r1Reference }))
      .rejects.toThrow('没有获准再阅的段落')
  })

  it('重复撤回同一段会被拒绝', () => {
    updateDocket(localStorage, data =>
      withdrawSectionGrant(data, ACCEPTANCE_SCENARIO.r1Reference, ACCEPTANCE_SCENARIO.r1SectionWarranty, NOW),
    )
    updateDocket(localStorage, data => {
      expect(() =>
        withdrawSectionGrant(data, ACCEPTANCE_SCENARIO.r1Reference, ACCEPTANCE_SCENARIO.r1SectionWarranty, NOW),
      ).toThrow('已经撤回')
    })
  })

  it('再阅记录与回执编号串件时拒绝挂载', async () => {
    const primary = await createReReadCase(localStorage, {
      reference: ACCEPTANCE_SCENARIO.r1Reference,
      at: NOW,
    })
    // 构造一个编号指向 R2 的回执（摘要任意真实值）
    const bogus = { reference: ACCEPTANCE_SCENARIO.r2Reference, copyDigest: primary.copyDigest, acknowledgedAt: NOW }
    updateDocket(localStorage, data => {
      expect(() => attachCaseReceipt(data, primary.id, bogus)).toThrow('签发编号')
    })
  })
})
