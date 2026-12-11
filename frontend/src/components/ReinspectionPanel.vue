<template>
  <section class="desk-panel reread-panel" aria-labelledby="reread-title" data-testid="reread-panel">
    <h3 id="reread-title">
      再查阅检索
      <span class="reread-title-sub">可查验资格 · 按合同号或对方身份查找实际签发记录</span>
    </h3>

    <div class="reread-search-bar">
      <label class="desk-field reread-query-field">
        <span>合同号 / 对方身份 / 签发编号</span>
        <input
          v-model="query"
          data-testid="reread-search-input"
          type="search"
          maxlength="120"
          placeholder="例如 HT-041 或 北岭设备合作方"
          @keydown.enter.prevent="runSearch"
        />
      </label>
      <button class="btn primary" type="button" data-testid="reread-search-btn" @click="runSearch">
        搜索可办理再查阅记录
      </button>
      <label class="reread-only-eligible">
        <input v-model="onlyEligible" type="checkbox" data-testid="reread-only-eligible" />
        仅看可办理
      </label>
      <button class="btn" type="button" data-testid="seed-acceptance" :disabled="seeding" @click="seedScenario">
        {{ seeding ? '正在载入…' : '载入 R1/R2/R3 验收场景' }}
      </button>
    </div>

    <p v-if="message" class="desk-feedback" :class="{ 'reread-error': isError }" role="status" data-testid="reread-message">
      {{ message }}
    </p>

    <div v-if="results.length" class="reread-results" aria-label="检索结果">
      <div
        v-for="row in visibleResults"
        :key="row.reference"
        class="reread-result"
        :class="{ 'reread-result-disabled': !row.eligible }"
        data-testid="reread-result-row"
        :data-reference="row.reference"
        :data-eligible="row.eligible ? 'true' : 'false'"
      >
        <div class="reread-result-main">
          <p class="reread-result-head">
            <strong data-testid="reread-result-reference">{{ row.reference }}</strong>
            <span class="reread-badge" :class="row.eligible ? 'badge-ok' : 'badge-off'">{{ row.eligibilityLabel }}</span>
            <span class="reread-badge" :class="row.acknowledgedAt ? 'badge-ok' : 'badge-off'">
              {{ row.acknowledgedAt ? '已签收' : '尚未收件' }}
            </span>
            <span class="reread-badge" :class="row.archivedAt ? 'badge-ok' : 'badge-off'">
              {{ row.archivedAt ? '已归档' : '未归档' }}
            </span>
          </p>
          <p class="reread-result-meta">
            合同号 {{ row.documentId }} · 版本 {{ row.revision }} · 交付对象：{{ row.counterparty }}
            · 签发正文 {{ row.sectionCount }} 段
          </p>
          <p class="reread-result-reason">{{ row.reason }}</p>
        </div>
        <div class="reread-result-actions">
          <button
            v-if="row.eligible"
            class="btn primary"
            type="button"
            :data-testid="`reread-select-${row.reference.replace(/\//g, '-')}`"
            @click="selectResult(row)"
          >
            选中并核对阅览范围
          </button>
          <button v-else class="btn" type="button" disabled>不可办理再查阅</button>
        </div>
      </div>
      <p v-if="onlyEligible && !visibleResults.length" class="empty-state">当前关键词下没有可办理再查阅的已归档签发记录。</p>
    </div>
    <p v-else-if="searched" class="empty-state">没有匹配的实际签发记录；待审阅材料（如 R3）不是签发记录，不会出现在这里。</p>

    <article v-if="selectedReference" ref="scopeEl" class="reread-scope" aria-labelledby="scope-title" data-testid="reread-scope">
      <h4 id="scope-title">核对本次阅览范围 · {{ selectedReference }}</h4>
      <p class="reread-scope-sub">
        交付对象 {{ selectedDelivery?.copy.counterparty }}；下列段落取自该签发记录的实际交付正文，
        授权状态按主管撤回记录实时计算，撤回只影响此后的交阅。
      </p>
      <ul class="reread-scope-list">
        <li
          v-for="row in scopeRows"
          :key="row.section.id"
          class="reread-scope-row"
          :data-testid="'scope-row'"
          :data-section-id="row.section.id"
          :data-allowed="row.allowed ? 'true' : 'false'"
        >
          <ContractSections :sections="[row.section]" />
          <p class="reread-scope-state">
            <span class="reread-badge" :class="row.allowed ? 'badge-ok' : 'badge-revoke'">
              {{ row.allowed ? '当前获准再阅' : '再阅授权已撤回' }}
            </span>
            <button
              v-if="row.allowed"
              class="btn"
              type="button"
              data-testid="withdraw-grant"
              @click="withdraw(row.section.id)"
            >
              主管撤回该段再阅授权
            </button>
            <span v-else class="reread-grant-meta">
              撤回时间 {{ fmt(row.entry?.updatedAt) }}<template v-if="row.entry?.reason">；{{ row.entry.reason }}</template>
            </span>
          </p>
        </li>
      </ul>
      <div class="desk-actions">
        <button class="btn primary" type="button" data-testid="handover-copy" :disabled="busy || allowedScopeCount === 0" @click="handOver">
          按当前授权交阅可独立查验正文（{{ allowedScopeCount }} 段）
        </button>
        <span class="reread-hint">下载的 JSON 即独立交付件，可在「交付件查验」页打开并生成收件回执。</span>
      </div>
    </article>

    <section v-if="cases.length || searches.length" class="reread-records" aria-labelledby="records-title">
      <h4 id="records-title">这次搜索留下的再阅记录</h4>
      <ul class="reread-case-list">
        <li
          v-for="item in cases"
          :key="item.id"
          class="reread-case-item"
          :class="{ 'reread-case-active': item.id === activeCaseId }"
          :data-testid="'reread-case-row'"
          :data-case-id="item.id"
          :data-status="item.status"
        >
          <button class="link reread-case-open" type="button" :data-testid="`reread-open-${item.id}`" @click="openCase(item.id)">
            <strong>{{ item.id }}</strong> · {{ item.reference }} · {{ item.title }} ·
            <span :class="caseStatusClass(item.status)">{{ item.status }}</span>
            <span v-if="item.receipt"> · 回执已核对</span>
            <span v-if="item.parentCaseId"> · 续办自 {{ item.parentCaseId }}</span>
          </button>
        </li>
      </ul>
      <details v-if="searches.length" class="reread-search-trace">
        <summary>搜索留痕（{{ searches.length }}）</summary>
        <ul>
          <li v-for="trace in [...searches].reverse().slice(0, 10)" :key="trace.id">
            {{ fmt(trace.at) }} · 关键词「{{ trace.query || '（空）' }}」· 命中 {{ trace.matchedReferences.join('、') || '无' }}
            <template v-if="trace.selectedReference"> · 选中 {{ trace.selectedReference }}</template>
          </li>
        </ul>
      </details>
    </section>

    <article v-if="activeCase" class="reread-case-detail" aria-labelledby="case-detail-title" data-testid="reread-case-detail" :data-case-id="activeCase.id">
      <h4 id="case-detail-title">
        再阅记录 {{ activeCase.id }} · {{ activeCase.reference }}
        <span class="reread-badge" :class="caseStatusBadgeClass(activeCase.status)">{{ activeCase.status }}</span>
      </h4>
      <p class="reread-provenance">
        实际交付来历：{{ activeCase.title }}；交阅时间 {{ fmt(activeCase.deliveredAt) }}；
        交阅时范围快照 {{ activeCase.scopeSnapshot.length }} 段（其中获准
        {{ activeCase.scopeSnapshot.filter(entry => entry.allowed).length }} 段）。
        <button v-if="activeCase.parentCaseId" class="link" type="button" @click="openCase(activeCase.parentCaseId!)">
          打开原记录 {{ activeCase.parentCaseId }}
        </button>
      </p>
      <ContractSections :sections="activeCase.copy.sections" />
      <p v-if="activeCase.receipt" class="reread-receipt-ok" data-testid="case-receipt-state">
        已载入并核对收件回执：{{ fmt(activeCase.receipt.acknowledgedAt) }}；
        回执摘要与本副本（{{ activeCase.copy.sections.length }} 段）一致。
      </p>
      <p v-if="activeCase.closure" class="reread-closure" data-testid="case-closure">
        已结案（{{ activeCase.closure.mode === 'delivery-time' ? '按交付时授权' : '主管复核确认' }}）
        · {{ fmt(activeCase.closure.closedAt) }} · {{ activeCase.closure.note }}
      </p>
      <p v-if="activeCase.review.status !== 'none'" class="reread-review-state" data-testid="case-review-state">
        复核状态：{{ activeCase.review.status }}<template v-if="activeCase.review.requestedAt">
          （申请于 {{ fmt(activeCase.review.requestedAt) }}<template v-if="activeCase.review.by">，主管 {{ activeCase.review.by }}</template>）</template>
        ；意见：{{ activeCase.review.reason }}
      </p>

      <div class="desk-actions">
        <button class="btn" type="button" data-testid="download-case-copy" @click="downloadActiveCopy">下载这份副本（可独立查验）</button>
        <label class="reread-receipt-file">
          载入本副本的收件回执文件
          <input
            ref="receiptInputEl"
            type="file"
            accept="application/json,.json"
            data-testid="case-receipt-input"
            @change="loadReceiptFile"
          />
        </label>
      </div>

      <div v-if="activeCase.receipt && activeCase.status !== '已结案' && activeCase.status !== '复核驳回'" class="desk-actions reread-close-actions">
        <button class="btn primary" type="button" data-testid="reread-close" @click="closeNow">办理结案</button>
        <button
          v-if="activeCase.status === '可结案' && activeCase.review.status === 'none'"
          class="btn"
          type="button"
          data-testid="escalate-review"
          @click="escalate"
        >
          原副本转待复核
        </button>
      </div>

      <div v-if="activeCase.status === '待复核'" class="reread-review-box" data-testid="review-box">
        <p class="error-text">原两段副本已转待复核：主管确认前拒绝结案。此时可先用下方「另出新副本」办理仍获准段落。</p>
        <label class="desk-field reread-review-reason">复核意见
          <input v-model="reviewReason" maxlength="1000" placeholder="例如：迟到回执真实，按交付时授权确认结案" />
        </label>
        <div class="desk-actions">
          <button class="btn primary" type="button" data-testid="supervisor-confirm" @click="supervisorDecide('confirm')">主管确认</button>
          <button class="btn" type="button" data-testid="supervisor-reject" @click="supervisorDecide('reject')">主管驳回</button>
        </div>
      </div>

      <div v-if="activeCase.status === '已结案'" class="desk-actions">
        <button class="btn" type="button" data-testid="reopen-record" @click="reopen">重开查看记录</button>
      </div>

      <div class="reread-followup">
        <button class="btn" type="button" data-testid="issue-followup" :disabled="busy || currentAllowedCountForActive === 0" @click="issueFollowup">
          另出仍获准段落的新副本（当前 {{ currentAllowedCountForActive }} 段）
        </button>
        <span class="reread-hint">新下载只包含当前授权仍获准的 R1 段落；旧回执摘要与新件不同，不能替单段新件结案。</span>
      </div>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import ContractSections from '@/components/ContractSections.vue'
import { downloadJson, updateDocket, verifyReceipt } from '@/domain/material-circulation'
import type { Receipt } from '@/domain/material-circulation'
import {
  attachCaseReceipt,
  closeReReadCase,
  createReReadCase,
  ensureReread,
  escalateCaseToReview,
  loadReReadDocket,
  recordSearch,
  scopeRowsFor,
  searchReReadable,
  seedAcceptanceScenario,
  supervisorReviewCase,
  withdrawSectionGrant,
} from '@/domain/reinspection'
import type { ReReadCase, ReReadDocket, ScopeRow, SearchResult } from '@/domain/reinspection'

const docket = ref<ReReadDocket>(loadReReadDocket(localStorage))
const query = ref('')
const onlyEligible = ref(false)
const searched = ref(false)
const results = ref<SearchResult[]>([])
const selectedReference = ref('')
const activeCaseId = ref('')
const message = ref('')
const isError = ref(false)
const busy = ref(false)
const seeding = ref(false)
const reviewReason = ref('迟到回执与早先两段副本的摘要一致，请主管核对交付时授权')
const scopeEl = ref<HTMLElement | null>(null)
const receiptInputEl = ref<HTMLInputElement | null>(null)

const cases = computed<ReReadCase[]>(() => docket.value.reread?.cases ?? [])
const searches = computed(() => docket.value.reread?.searches ?? [])
const activeCase = computed<ReReadCase | null>(
  () => cases.value.find(item => item.id === activeCaseId.value) ?? null,
)
const selectedDelivery = computed(
  () => docket.value.deliveries.find(item => item.copy.reference === selectedReference.value) ?? null,
)
const scopeRows = computed<ScopeRow[]>(() =>
  selectedReference.value ? scopeRowsFor(docket.value, selectedReference.value) : [],
)
const allowedScopeCount = computed(() => scopeRows.value.filter(row => row.allowed).length)
const currentAllowedCountForActive = computed(() => {
  if (!activeCase.value) return 0
  return scopeRowsFor(docket.value, activeCase.value.reference).filter(row => row.allowed).length
})
const visibleResults = computed(() => (onlyEligible.value ? results.value.filter(row => row.eligible) : results.value))

function refresh() {
  try {
    docket.value = loadReReadDocket(localStorage)
  } catch {
    message.value = '本地再阅记录无法读取，请保留原台账以备核查。'
    isError.value = true
  }
}

function notify(text: string, error = false) {
  message.value = text
  isError.value = error
}

function dispatchChanged() {
  window.dispatchEvent(new Event('circulation:docket-changed'))
}

function commit(action: (data: ReReadDocket) => void, feedback: string): boolean {
  try {
    const next = updateDocket(localStorage, current => {
      const data = current as ReReadDocket
      ensureReread(data)
      action(data)
    }) as ReReadDocket
    docket.value = next
    notify(feedback)
    dispatchChanged()
    return true
  } catch (error) {
    notify(error instanceof Error ? error.message : '再阅办理失败', true)
    return false
  }
}

function fmt(value: string | null | undefined): string {
  if (!value) return '—'
  return value.replace('T', ' ').replace(/\.\d{3}Z$/, 'Z')
}

function caseStatusClass(status: ReReadCase['status']): string {
  if (status === '已结案') return 'reread-status-closed'
  if (status === '待复核') return 'reread-status-review'
  if (status === '复核驳回') return 'reread-status-reject'
  if (status === '可结案') return 'reread-status-ready'
  return 'reread-status-waiting'
}
function caseStatusBadgeClass(status: ReReadCase['status']): string {
  return `badge-${status === '已结案' ? 'ok' : status === '待复核' ? 'revoke' : status === '复核驳回' ? 'off' : 'info'}`
}

function onExternalChange() {
  refresh()
}

onMounted(() => {
  refresh()
  window.addEventListener('storage', onExternalChange)
  window.addEventListener('circulation:docket-changed', onExternalChange)
})
onUnmounted(() => {
  window.removeEventListener('storage', onExternalChange)
  window.removeEventListener('circulation:docket-changed', onExternalChange)
})

async function seedScenario() {
  seeding.value = true
  try {
    await seedAcceptanceScenario(localStorage)
    refresh()
    results.value = []
    searched.value = false
    selectedReference.value = ''
    activeCaseId.value = ''
    notify('验收场景已载入：HT-041 的 R1 已归档（两段对方可阅）、R2 已签发尚未收件、R3 待审阅仅经办可见。请输入合同号或对方身份检索。')
    dispatchChanged()
  } catch (error) {
    notify(error instanceof Error ? error.message : '验收场景载入失败', true)
  } finally {
    seeding.value = false
  }
}

function runSearch() {
  refresh()
  const keyword = query.value.trim()
  const found = searchReReadable(docket.value, keyword)
  results.value = found
  searched.value = true
  commit(
    data => recordSearch(data, keyword, found.map(row => row.reference), selectedReference.value || null),
    `检索完成：命中 ${found.length} 条实际签发记录，其中 ${found.filter(row => row.eligible).length} 条可办理再查阅；待审阅的 R3 不在检索范围。`,
  )
}

function selectResult(row: SearchResult) {
  selectedReference.value = row.reference
  commit(
    data => recordSearch(data, query.value.trim(), results.value.map(item => item.reference), row.reference),
    `已选中 ${row.reference}，请核对它本次具备的阅览范围，再交阅可独立查验正文。`,
  )
  scopeEl.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function withdraw(sectionId: string) {
  const reference = selectedReference.value
  if (!reference) return
  const ok = commit(
    data => withdrawSectionGrant(data, reference, sectionId, new Date().toISOString()),
    '主管已撤回该段的再阅授权：此后新交阅不再包含该段；此前已交付副本的内容与来历保持不变。',
  )
  if (ok) refresh()
}

async function handOver() {
  const reference = selectedReference.value
  if (!reference || busy.value) return
  busy.value = true
  try {
    const record = await createReReadCase(localStorage, {
      reference,
      query: query.value.trim(),
    })
    activeCaseId.value = record.id
    refresh()
    const fileBase = `${record.copy.documentId}-${record.copy.reference.replace(/\//g, '-')}`
    downloadJson(record.copy, `${fileBase}-reread-${record.id}.json`)
    notify(`已按当时授权交出 ${record.copy.sections.length} 段正文，可独立查验的交付件已下载；请收件人在查验页生成回执后载入本记录。`)
    dispatchChanged()
  } catch (error) {
    notify(error instanceof Error ? error.message : '交阅失败', true)
  } finally {
    busy.value = false
  }
}

async function loadReceiptFile(event: Event) {
  const target = event.target as HTMLInputElement
  const file = target.files?.[0]
  const record = activeCase.value
  if (!file || !record) return
  try {
    if (file.size > 8192) throw new Error('收件回执文件超过 8 KiB')
    const receipt: Receipt = await verifyReceipt(await file.text(), record.copy)
    if (activeCaseId.value !== record.id) throw new Error('当前记录已切换，请重新选择回执文件')
    commit(data => attachCaseReceipt(data, record.id, receipt), '回执已核对：签发编号与 SHA-256 摘要均匹配这份再阅副本，可办理结案。')
  } catch (error) {
    notify(error instanceof Error ? error.message : '收件回执无法核对', true)
  } finally {
    target.value = ''
  }
}

function closeNow() {
  const id = activeCaseId.value
  if (!id) return
  const ok = commit(
    data => closeReReadCase(data, id, new Date().toISOString()),
    '已凭核对一致的回执实际办理结案，原副本的实际交付来历与授权快照已保留。',
  )
  if (ok) refresh()
}

function escalate() {
  const id = activeCaseId.value
  if (!id) return
  const ok = commit(
    data => escalateCaseToReview(data, id, reviewReason.value, new Date().toISOString()),
    '原两段副本已转待复核：主管确认前结案将被拒绝；可同时另出仍获准段落的新副本继续办理。',
  )
  if (ok) refresh()
}

function supervisorDecide(decision: 'confirm' | 'reject') {
  const id = activeCaseId.value
  if (!id) return
  const ok = commit(
    data => supervisorReviewCase(data, id, decision, new Date().toISOString(), '主管', reviewReason.value),
    decision === 'confirm' ? '主管已确认复核，现在可以办理结案。' : '主管已驳回该复核，记录不能结案。',
  )
  if (ok) refresh()
}

async function issueFollowup() {
  const parent = activeCase.value
  if (!parent || busy.value) return
  busy.value = true
  try {
    const record = await createReReadCase(localStorage, {
      reference: parent.reference,
      parentCaseId: parent.id,
      query: query.value.trim(),
    })
    activeCaseId.value = record.id
    refresh()
    const fileBase = `${record.copy.documentId}-${record.copy.reference.replace(/\//g, '-')}`
    downloadJson(record.copy, `${fileBase}-reread-followup-${record.id}.json`)
    notify(`已按当前授权另出新副本，仅含仍获准的 ${record.copy.sections.length} 段并已下载；请用这份新件自己的回执继续办理，旧回执不能替它结案。`)
    dispatchChanged()
  } catch (error) {
    notify(error instanceof Error ? error.message : '新副本出具失败', true)
  } finally {
    busy.value = false
  }
}

function downloadActiveCopy() {
  const record = activeCase.value
  if (!record) return
  try {
    const fileBase = `${record.copy.documentId}-${record.copy.reference.replace(/\//g, '-')}`
    downloadJson(record.copy, `${fileBase}-reread-${record.id}.json`)
  } catch (error) {
    notify(error instanceof Error ? error.message : '副本无法下载', true)
  }
}

function openCase(id: string) {
  activeCaseId.value = id
  const record = cases.value.find(item => item.id === id)
  if (record) selectedReference.value = record.reference
  refresh()
  notify(`已打开再阅记录 ${id}，可核对交付来历、回执与结案状态。`)
  scopeEl.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function reopen() {
  refresh()
  const record = activeCase.value
  if (!record) return
  const allowedNow = scopeRowsFor(docket.value, record.reference).filter(row => row.allowed).length
  notify(`已重开查看记录 ${record.id}：当前状态「${record.status}」；${record.reference} 此刻仍获准再阅 ${allowedNow} 段。`)
}
</script>

<style scoped>
.reread-panel { max-width: 76rem; }
.reread-title-sub { display: block; margin-top: .25rem; font-size: .82rem; font-weight: 400; color: var(--muted, #50665e); }
.reread-search-bar { display: flex; align-items: flex-end; flex-wrap: wrap; gap: .75rem; margin-block: .75rem; }
.reread-query-field { margin: 0; min-width: 18rem; flex: 1 1 22rem; }
.reread-query-field input { width: 100%; font: inherit; padding: .5rem; border: 1px solid #9eafa4; border-radius: .3rem; }
.reread-only-eligible { display: inline-flex; align-items: center; gap: .35rem; font-size: .86rem; white-space: nowrap; padding-bottom: .55rem; }
.reread-error { background: #fdeceb; color: #b42318; }
.reread-results { display: grid; gap: .6rem; margin-block: .9rem; }
.reread-result { display: flex; justify-content: space-between; gap: 1rem; align-items: center; flex-wrap: wrap; border: 1px solid var(--border, #cfdbd5); border-radius: .5rem; padding: .75rem .9rem; background: #fbfdfc; }
.reread-result-disabled { background: #f4f6f4; opacity: .92; }
.reread-result-head { display: flex; align-items: center; flex-wrap: wrap; gap: .45rem; margin: 0 0 .3rem; }
.reread-result-meta { margin: 0 0 .25rem; font-size: .88rem; color: #344e40; }
.reread-result-reason { margin: 0; font-size: .8rem; color: var(--muted, #50665e); }
.reread-result-actions { flex-shrink: 0; }
.reread-badge { display: inline-block; border-radius: 999px; padding: .1rem .6rem; font-size: .75rem; line-height: 1.5; border: 1px solid transparent; white-space: nowrap; }
.badge-ok { background: #e3f3e8; color: #1d6b3a; border-color: #bfe3cc; }
.badge-off { background: #eef1ef; color: #5b6b63; border-color: #d7dfda; }
.badge-revoke { background: #fdeceb; color: #b42318; border-color: #f3c6c2; }
.badge-info { background: #e8f0fe; color: #1f4fb0; border-color: #c4d6f7; }
.reread-scope, .reread-case-detail, .reread-records { margin-block: 1rem; padding: .9rem 1rem; border: 1px solid var(--border, #cfdbd5); border-radius: .5rem; background: #f8faf8; }
.reread-scope h4, .reread-case-detail h4, .reread-records h4 { margin: 0 0 .5rem; }
.reread-scope-sub, .reread-provenance { font-size: .85rem; color: var(--muted, #50665e); margin: .2rem 0 .7rem; line-height: 1.6; }
.reread-scope-list { list-style: none; margin: 0; padding: 0; display: grid; gap: .5rem; }
.reread-scope-row { border: 1px solid var(--border, #cfdbd5); border-radius: .4rem; padding: .55rem .7rem; background: #fff; }
.reread-scope-row :deep(.contract-sections) { margin: 0 0 .35rem; }
.reread-scope-state { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem; margin: 0; }
.reread-grant-meta { font-size: .78rem; color: #b42318; }
.reread-hint { font-size: .8rem; color: var(--muted, #50665e); }
.reread-case-list { list-style: none; margin: 0; padding: 0; display: grid; gap: .35rem; }
.reread-case-item { border-radius: .4rem; }
.reread-case-active { background: #e6ede7; outline: 2px solid #708c70; }
.reread-case-open { text-align: left; font-size: .88rem; line-height: 1.6; padding: .35rem .5rem; width: 100%; }
.reread-status-closed { color: #1d6b3a; font-weight: 700; }
.reread-status-review { color: #b45309; font-weight: 700; }
.reread-status-reject { color: #b42318; font-weight: 700; }
.reread-status-ready { color: #1f4fb0; font-weight: 700; }
.reread-status-waiting { color: #5b6b63; font-weight: 700; }
.reread-search-trace { margin-top: .6rem; font-size: .8rem; color: var(--muted, #50665e); }
.reread-search-trace ul { margin: .4rem 0 0; padding-inline-start: 1.2rem; }
.reread-receipt-ok { color: #1d6b3a; font-size: .88rem; }
.reread-closure { background: #e3f3e8; border: 1px solid #bfe3cc; border-radius: .4rem; padding: .55rem .7rem; font-size: .85rem; line-height: 1.6; }
.reread-review-state { background: #fef6e7; border: 1px solid #f0d9a8; border-radius: .4rem; padding: .55rem .7rem; font-size: .85rem; line-height: 1.6; }
.reread-review-box { margin-top: .8rem; padding: .8rem; border: 1px dashed #d99a8f; border-radius: .5rem; background: #fff7f5; }
.reread-review-reason { max-width: 44rem; margin-block: .5rem; }
.reread-review-reason input { width: 100%; font: inherit; padding: .5rem; border: 1px solid #aab5c3; border-radius: .3rem; }
.reread-followup { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem; margin-top: .9rem; padding-top: .8rem; border-top: 1px dashed var(--border, #cfdbd5); }
.reread-receipt-file { display: inline-flex; align-items: center; gap: .5rem; font-size: .86rem; flex-wrap: wrap; }
.reread-receipt-file input[type='file'] { font-size: .82rem; max-width: 100%; }
</style>
