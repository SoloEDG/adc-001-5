import type { Allocation, Dataset, FailureStage, RunRecord, RunStatus, RunTrigger, Strategy, Validation } from './domain.ts'
import { STEP } from './domain.ts'

export type VerificationState = 'pending' | 'stale' | 'verified' | 'failed' | 'interrupted'

/** A result only counts for the exact parameters it was produced with. */
export function verificationState(
  lastKey: string | null,
  currentKey: string,
  lastStatus: RunRecord['status'] | null,
): VerificationState {
  if (lastKey === null || lastStatus === null) return 'pending'
  if (lastKey !== currentKey) return 'stale'
  if (lastStatus === 'success') return 'verified'
  if (lastStatus === 'failed') return 'failed'
  return 'interrupted'
}

export function formatTime(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

export function statusOf(validation: Validation, interrupted: boolean): RunStatus {
  // A capacity failure is a hard precondition failure even if the user asked to
  // simulate an interrupt: an infeasible plan must never be recorded as merely paused.
  if (!validation.capacityOk) return 'failed'
  if (interrupted) return 'interrupted'
  if (!validation.complete || !validation.pairingOk || !validation.traceOk) return 'failed'
  if (!validation.digestMatch) return 'validated'
  return 'success'
}

export function recoveryText(status: RunStatus, validation: Validation): string {
  if (status === 'success') return `可恢复：${STEP} 步张量、优化器与全局步均已确认`
  if (status === 'validated') return '部分确认：恢复结论待全部分片确认'
  if (status === 'interrupted') return '中断于已确认边界，未提交目标拓扑'
  return validation.failureStage === 'capacity'
    ? '不可恢复：目标容量不足，迁移在容量校验阶段失败'
    : '不可恢复：映射或配对校验失败'
}

export function buildRun(input: {
  allocation: Allocation
  validation: Validation
  confirmedOrigins: string[]
  trigger: RunTrigger
  at: Date
  revision: number
  recommendation: Strategy
  recommendationPassed: boolean
  interrupted: boolean
  id: string
}): RunRecord {
  const { allocation, validation, confirmedOrigins, interrupted } = input
  const status = statusOf(validation, interrupted)
  const failureStage: FailureStage =
    validation.failureStage === 'unconfirmed'
      ? (interrupted ? 'interrupted' : 'digest')
      : (validation.failureStage ?? (interrupted ? 'interrupted' : null))
  const confirmedNewIds = allocation.placements
    .filter((placement) => confirmedOrigins.includes(placement.originId))
    .map((placement) => placement.newId)
  return {
    id: input.id,
    revision: input.revision,
    at: formatTime(input.at),
    trigger: input.trigger,
    datasetId: allocation.dataset.id,
    datasetLabel: allocation.dataset.label,
    kind: allocation.dataset.kind,
    strategy: allocation.strategy,
    nodeCount: allocation.nodeCount,
    capacity: allocation.capacity,
    shardCount: allocation.dataset.shards.length,
    source: allocation.source,
    target: allocation.target,
    inputDigest: allocation.inputDigest,
    restoredDigest: interrupted ? '—' : allocation.restoredDigest,
    digestMatch: interrupted ? false : validation.digestMatch,
    pairingOk: validation.pairingOk,
    traceOk: validation.traceOk,
    capacityOk: validation.capacityOk,
    unplaced: allocation.unplaced.map((shard) => shard.originId),
    overflows: allocation.overflows.map((overflow) => overflow.nodeId),
    confirmedShards: confirmedOrigins,
    confirmedNewIds,
    failureStage,
    status,
    recovery: recoveryText(status, validation),
    recommendation: input.recommendation,
    recommendationPassed: input.recommendationPassed,
  }
}

/** History is append-only: a new result never rewrites an earlier record. */
export function appendRun(history: RunRecord[], record: RunRecord): RunRecord[] {
  return [...history, record]
}

export function nextRunId(history: RunRecord[]): string {
  const max = history.reduce((highest, record) => {
    const numeric = Number(record.id.replace(/^run-/, ''))
    return Number.isFinite(numeric) ? Math.max(highest, numeric) : highest
  }, 248)
  return `run-${String(max + 1).padStart(4, '0')}`
}

export function confirmedFor(dataset: Dataset, interrupted: boolean): string[] {
  if (interrupted) return dataset.shards.slice(0, 2).map((shard) => shard.id)
  return dataset.shards.map((shard) => shard.id)
}
