export type Strategy = 'sequential' | 'balanced'
export type DatasetKind = 'equal' | 'skewed'
export type RunStatus = 'success' | 'failed' | 'interrupted' | 'validated'
export type FailureStage = 'capacity' | 'digest' | 'unconfirmed' | 'interrupted' | null
export type RunTrigger = 'migration' | 'revalidation' | 'interrupt'

export type Shard = {
  id: string
  ordinal: number
  bytes: number
  optimizerBytes: number
  tensorHash: string
  optimizerHash: string
}

export type ShardPlacement = {
  newId: string
  ordinal: number
  originId: string
  nodeId: string
  nodeIndex: number
  bytes: number
  optimizerBytes: number
  tensorHash: string
  optimizerHash: string
}

export type NodeSlot = {
  id: string
  capacity: number
  load: number
  placements: ShardPlacement[]
}

export type UnplacedShard = {
  originId: string
  load: number
  reason: string
}

export type TopologyVersion = {
  version: string
  nodeCount: number
  capacity: number
  strategy: Strategy
}

export type Dataset = {
  id: DatasetKind
  label: string
  kind: DatasetKind
  shards: Shard[]
  source: TopologyVersion
  note: string
}

export type Allocation = {
  dataset: Dataset
  strategy: Strategy
  nodeCount: number
  capacity: number
  slots: NodeSlot[]
  placements: ShardPlacement[]
  unplaced: UnplacedShard[]
  feasible: boolean
  overflows: { nodeId: string; load: number; capacity: number }[]
  maxLoad: number
  meanLoad: number
  spread: number
  spreadPct: number
  tensorTotal: number
  optimizerTotal: number
  inputDigest: string
  restoredDigest: string
  trace: { originId: string; newId: string; nodeId: string }[]
  source: TopologyVersion
  target: TopologyVersion
}

export type Validation = {
  capacityOk: boolean
  complete: boolean
  pairingOk: boolean
  traceOk: boolean
  digestMatch: boolean
  failureStage: FailureStage
  problems: string[]
}

export type RunRecord = {
  id: string
  revision: number
  at: string
  trigger: RunTrigger
  datasetId: DatasetKind
  datasetLabel: string
  kind: DatasetKind
  strategy: Strategy
  nodeCount: number
  capacity: number
  shardCount: number
  source: TopologyVersion
  target: TopologyVersion
  inputDigest: string
  restoredDigest: string
  digestMatch: boolean
  pairingOk: boolean
  traceOk: boolean
  capacityOk: boolean
  unplaced: string[]
  overflows: string[]
  confirmedShards: string[]
  confirmedNewIds: string[]
  failureStage: FailureStage
  status: RunStatus
  recovery: string
  recommendation: Strategy
  recommendationPassed: boolean
}

export const STEP = 48200
export const WORKER_CAPACITIES = [72, 96, 108, 120, 144]
export const NODE_MIN = 3
export const NODE_MAX = 6
export const DEFAULT_NODE_COUNT = 4
export const DEFAULT_CAPACITY = 144

export const STRATEGIES: Strategy[] = ['sequential', 'balanced']
export const STRATEGY_LABELS: { [key in Strategy]: string } = {
  sequential: '按连续编号',
  balanced: '按节点负载分配',
}
export const STRATEGY_NOTES: { [key in Strategy]: string } = {
  sequential: '原分片按编号连续成组，便于追溯与顺序装载。',
  balanced: '每次将分片放入当前负荷最低且仍有容量的节点。',
}

function buildShards(tensors: number[]): Shard[] {
  return tensors.map((bytes, index) => ({
    id: `S${index}`,
    ordinal: index,
    bytes,
    optimizerBytes: bytes * 2,
    tensorHash: `${stableHash(`tensor:${index}:${bytes}`)}`,
    optimizerHash: `${stableHash(`optimizer:${index}:${bytes * 2}`)}`,
  }))
}

// Deterministic 32-bit FNV-1a digest so runs can be compared across sessions.
export function stableHash(input: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export const datasets: Dataset[] = [
  {
    id: 'equal',
    label: '等大小分片',
    kind: 'equal',
    shards: buildShards([18, 18, 18, 18, 18, 18]),
    source: { version: 'src-v1', nodeCount: 3, capacity: 192, strategy: 'sequential' },
    note: '6 片等大 · 每片张量 18 GB / 优化器 36 GB · 合计 324 GB',
  },
  {
    id: 'skewed',
    label: '偏斜分片',
    kind: 'skewed',
    shards: buildShards([14, 10, 16, 22, 18, 32]),
    source: { version: 'src-v2', nodeCount: 3, capacity: 192, strategy: 'balanced' },
    note: '6 片不等 · 张量 10–32 GB，优化器按 2× 配对 · 合计 336 GB',
  },
]

export function datasetById(id: DatasetKind): Dataset {
  return datasets.find((dataset) => dataset.id === id) ?? datasets[0]
}

export function shardLoad(shard: Shard): number {
  return shard.bytes + shard.optimizerBytes
}

export function checkpointDigest(shards: Shard[]): string {
  return stableHash(
    shards
      .map(
        (shard) =>
          `${shard.id}|${shard.bytes}|${shard.optimizerBytes}|${shard.tensorHash}|${shard.optimizerHash}`,
      )
      .join(';'),
  )
}

export function mappingDigest(placements: ShardPlacement[]): string {
  return stableHash(
    placements
      .map((placement) => `${placement.originId}->${placement.newId}@${placement.nodeId}`)
      .join(';'),
  )
}

export function policyFor(kind: DatasetKind): Strategy {
  return kind === 'skewed' ? 'balanced' : 'sequential'
}

export function policyRationale(kind: DatasetKind): string {
  return kind === 'skewed'
    ? '分片大小不一时，固定策略为按节点负载分配；是否可行由目标容量校验决定，不会自动切换成其他方案掩盖失败。'
    : '分片等大时，固定策略为按连续编号；连续成组便于按原编号顺序恢复。'
}

export function targetVersion(strategy: Strategy, nodeCount: number, capacity: number): TopologyVersion {
  const code = strategy === 'sequential' ? 'SEQ' : 'BAL'
  return {
    version: `${code}-n${nodeCount}-c${capacity}`,
    nodeCount,
    capacity,
    strategy,
  }
}
