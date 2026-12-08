import type {
  Allocation,
  Dataset,
  FailureStage,
  Shard,
  ShardPlacement,
  Strategy,
  UnplacedShard,
  Validation,
} from './domain.ts'
import { checkpointDigest, mappingDigest, shardLoad, targetVersion } from './domain.ts'

type Pending = Shard & { load: number }

type Draft = {
  nodes: { id: string; capacity: number; items: Pending[] }[]
  unplaced: UnplacedShard[]
}

function workerId(index: number): string {
  return `worker-${String(index + 1).padStart(2, '0')}`
}

/**
 * Sequential strategy: original shard ids are consumed strictly in ascending
 * ordinal and fill one node until the next shard would exceed capacity, then
 * the next node starts. Groups are contiguous runs of the original numbering.
 */
function planSequential(shards: Pending[], nodeCount: number, capacity: number): Draft {
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    id: workerId(index),
    capacity,
    items: [] as Pending[],
  }))
  const unplaced: UnplacedShard[] = []
  let cursor = 0

  for (const shard of shards) {
    if (shard.load > capacity) {
      unplaced.push({
        originId: shard.id,
        load: shard.load,
        reason: `单片 ${shard.load} GB 超过节点容量 ${capacity} GB`,
      })
      continue
    }
    while (cursor < nodeCount) {
      const node = nodes[cursor]
      const used = node.items.reduce((sum, item) => sum + item.load, 0)
      if (used + shard.load <= capacity) {
        node.items.push(shard)
        break
      }
      cursor += 1
    }
    if (cursor >= nodeCount) {
      unplaced.push({
        originId: shard.id,
        load: shard.load,
        reason: `连续分组用尽 ${nodeCount} 个节点，剩余容量不足`,
      })
    }
  }

  return { nodes, unplaced }
}

/**
 * Balanced strategy: highest load first, each shard to the least-loaded node
 * that can still hold it. Tensor and optimizer bytes are moved as one shard,
 * so pairing can never be split.
 */
function planBalanced(shards: Pending[], nodeCount: number, capacity: number): Draft {
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    id: workerId(index),
    capacity,
    items: [] as Pending[],
  }))
  const unplaced: UnplacedShard[] = []

  for (const shard of [...shards].sort((a, b) => b.load - a.load || a.ordinal - b.ordinal)) {
    let chosen: (typeof nodes)[number] | null = null
    let chosenLoad = Infinity
    for (const node of nodes) {
      const used = node.items.reduce((sum, item) => sum + item.load, 0)
      if (used + shard.load <= capacity && used < chosenLoad) {
        chosen = node
        chosenLoad = used
      }
    }
    if (!chosen) {
      unplaced.push({
        originId: shard.id,
        load: shard.load,
        reason: `所有节点剩余容量不足以容纳 ${shard.load} GB`,
      })
      continue
    }
    chosen.items.push(shard)
  }

  return { nodes, unplaced }
}

function materialise(
  dataset: Dataset,
  draft: Draft,
  strategy: Strategy,
  nodeCount: number,
  capacity: number,
): Allocation {
  const placements: ShardPlacement[] = []
  const slots = draft.nodes.map((node, nodeIndex) => {
    const ordered = [...node.items].sort((a, b) => a.ordinal - b.ordinal)
    const mapped = ordered.map((item, ordinalInNode) => {
      const newId = `${node.id}/shard-${String(ordinalInNode).padStart(2, '0')}`
      const placement: ShardPlacement = {
        newId,
        ordinal: item.ordinal,
        originId: item.id,
        nodeId: node.id,
        nodeIndex,
        bytes: item.bytes,
        optimizerBytes: item.optimizerBytes,
        tensorHash: item.tensorHash,
        optimizerHash: item.optimizerHash,
      }
      placements.push(placement)
      return placement
    })
    return {
      id: node.id,
      capacity,
      load: mapped.reduce((sum, item) => sum + item.bytes + item.optimizerBytes, 0),
      placements: mapped,
    }
  })

  const loads = slots.map((slot) => slot.load)
  const maxLoad = Math.max(...loads, 0)
  const meanLoad = loads.reduce((sum, load) => sum + load, 0) / Math.max(1, loads.length)
  const spread = maxLoad - Math.min(...loads, Infinity)
  const overflows = slots
    .filter((slot) => slot.load > slot.capacity)
    .map((slot) => ({ nodeId: slot.id, load: slot.load, capacity: slot.capacity }))
  const trace = [...placements]
    .sort((a, b) => a.ordinal - b.ordinal)
    .map((placement) => ({
      originId: placement.originId,
      newId: placement.newId,
      nodeId: placement.nodeId,
    }))

  const tensorTotal = dataset.shards.reduce((sum, shard) => sum + shard.bytes, 0)
  const optimizerTotal = dataset.shards.reduce((sum, shard) => sum + shard.optimizerBytes, 0)
  const restoredDigest = mappingDigest(placements)
  const feasible =
    draft.unplaced.length === 0 &&
    overflows.length === 0 &&
    placements.length === dataset.shards.length

  const target = targetVersion(strategy, nodeCount, capacity)

  return {
    dataset,
    strategy,
    nodeCount,
    capacity,
    slots,
    placements,
    unplaced: draft.unplaced,
    feasible,
    overflows,
    maxLoad,
    meanLoad,
    spread,
    spreadPct: meanLoad > 0 ? (spread / meanLoad) * 100 : 0,
    tensorTotal,
    optimizerTotal,
    inputDigest: checkpointDigest(dataset.shards),
    restoredDigest,
    trace,
    source: dataset.source,
    target,
  }
}

export function allocate(
  dataset: Dataset,
  strategy: Strategy,
  nodeCount: number,
  capacity: number,
): Allocation {
  const pending: Pending[] = dataset.shards.map((shard) => ({ ...shard, load: shardLoad(shard) }))
  const draft =
    strategy === 'sequential'
      ? planSequential(pending, nodeCount, capacity)
      : planBalanced(pending, nodeCount, capacity)
  return materialise(dataset, draft, strategy, nodeCount, capacity)
}

export function validate(allocation: Allocation, confirmedOrigins: string[]): Validation {
  const problems: string[] = []
  const placementOrigins = allocation.placements.map((placement) => placement.originId)
  const originSet = new Set(placementOrigins)
  const unique = originSet.size === placementOrigins.length

  const pairingOk =
    allocation.placements.every(
      (placement) =>
        placement.bytes + placement.optimizerBytes ===
        shardLoad(allocation.dataset.shards[placement.ordinal]),
    ) && unique

  const traceOrigins = allocation.trace.map((entry) => entry.originId).sort()
  const expectedOrigins = allocation.dataset.shards.map((shard) => shard.id).sort()
  const traceOk =
    traceOrigins.length === expectedOrigins.length &&
    traceOrigins.every((id, index) => id === expectedOrigins[index])

  const capacityOk = allocation.overflows.length === 0 && allocation.unplaced.length === 0
  const complete = allocation.placements.length === allocation.dataset.shards.length

  if (!capacityOk) {
    for (const shard of allocation.unplaced) {
      problems.push(`${shard.originId} 无法放置：${shard.reason}`)
    }
    for (const overflow of allocation.overflows) {
      problems.push(`${overflow.nodeId} 负载 ${overflow.load} GB 超过容量 ${overflow.capacity} GB`)
    }
  }
  if (!complete) problems.push('并非所有源分片都有目标位置')
  if (!pairingOk) problems.push('张量与优化器配对不完整或出现重复映射')
  if (!traceOk) problems.push('原编号与新编号不能一一追溯')

  const confirmedSet = new Set(confirmedOrigins)
  const digestMatch =
    complete &&
    capacityOk &&
    allocation.dataset.shards.every((shard) => confirmedSet.has(shard.id)) &&
    confirmedOrigins.length === allocation.dataset.shards.length

  if (!digestMatch && capacityOk && complete) {
    problems.push('尚有分片未确认，恢复摘要不完整')
  }

  let failureStage: FailureStage = null
  if (!capacityOk) failureStage = 'capacity'
  else if (!complete || !pairingOk || !traceOk) failureStage = 'digest'
  else if (!digestMatch) failureStage = 'unconfirmed'

  return {
    capacityOk,
    complete,
    pairingOk,
    traceOk,
    digestMatch,
    failureStage,
    problems,
  }
}

export function recommendation(allocation: Allocation): {
  strategy: Strategy
  passed: boolean
  detail: string
} {
  const strategy = allocation.dataset.kind === 'skewed' ? 'balanced' : 'sequential'
  const sameStrategy = allocation.strategy === strategy
  const passed = sameStrategy && allocation.feasible
  return {
    strategy,
    passed,
    detail: passed
      ? `推荐方案 ${strategy} 在 ${allocation.nodeCount} 节点 / ${allocation.capacity} GB 下通过容量与状态校验。`
      : sameStrategy
        ? `推荐方案 ${strategy} 在该拓扑下未通过，不能声明迁移成功。`
        : `当前查看的是 ${allocation.strategy}，推荐方案 ${strategy} 的结论以该方案自身的运行记录为准。`,
  }
}
