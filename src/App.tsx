import { useMemo, useState } from 'react'
import {
  Activity,
  Boxes,
  Check,
  CircleAlert,
  Clock3,
  FileStack,
  GitCompare,
  Gauge,
  History,
  Play,
  RotateCcw,
  Scale,
  ShieldCheck,
  Split,
} from 'lucide-react'
import type { DatasetKind, RunRecord, Strategy } from './domain.ts'
import {
  DEFAULT_CAPACITY,
  DEFAULT_NODE_COUNT,
  NODE_MAX,
  NODE_MIN,
  STEP,
  STRATEGIES,
  STRATEGY_LABELS,
  STRATEGY_NOTES,
  WORKER_CAPACITIES,
  datasetById,
  datasets,
  policyFor,
  policyRationale,
} from './domain.ts'
import { allocate, recommendation, validate } from './allocation.ts'
import { appendRun, buildRun, confirmedFor, nextRunId, verificationState } from './runs.ts'

const areas = [
  { id: 'topology', label: '训练拓扑', icon: Boxes },
  { id: 'validation', label: '迁移校验', icon: ShieldCheck },
  { id: 'trace', label: '编号追溯', icon: GitCompare },
  { id: 'history', label: '运行记录', icon: History },
  { id: 'compare', label: '性能对比', icon: Gauge },
]

type RunKind = 'migration' | 'interrupt' | 'revalidation'

function paramsKey(datasetId: DatasetKind, strategy: Strategy, nodes: number, capacity: number): string {
  return `${datasetId}|${strategy}|${nodes}|${capacity}`
}

export function App() {
  const [datasetId, setDatasetId] = useState<DatasetKind>('skewed')
  const [strategy, setStrategy] = useState<Strategy>('balanced')
  const [nodes, setNodes] = useState(DEFAULT_NODE_COUNT)
  const [capacity, setCapacity] = useState(DEFAULT_CAPACITY)
  const [active, setActive] = useState('topology')
  const [history, setHistory] = useState<RunRecord[]>([])
  const [lastRunKey, setLastRunKey] = useState<string | null>(null)
  const [lastRun, setLastRun] = useState<RunRecord | null>(null)
  const [pendingInterrupt, setPendingInterrupt] = useState(false)

  const dataset = datasetById(datasetId)
  const allocation = useMemo(
    () => allocate(dataset, strategy, nodes, capacity),
    [dataset, strategy, nodes, capacity],
  )
  const confirmed = confirmedFor(dataset, pendingInterrupt).filter((originId) =>
    allocation.placements.some((placement) => placement.originId === originId),
  )
  const validation = validate(allocation, confirmed)
  const policy = policyFor(datasetId)
  const verdict = recommendation(allocation)
  const key = paramsKey(datasetId, strategy, nodes, capacity)
  const state = verificationState(lastRunKey, key, lastRun?.status ?? null)
  const stale = state === 'stale'
  const verified = state === 'verified'
  const verifiedFailure = state === 'failed'
  const policyMismatch = strategy !== policy

  function recordRun(kind: RunKind) {
    const interrupted = kind === 'interrupt'
    const confirmedOrigins = confirmedFor(dataset, interrupted).filter((originId) =>
      allocation.placements.some((placement) => placement.originId === originId),
    )
    const check = validate(allocation, confirmedOrigins)
    const rec = recommendation(allocation)
    const record = buildRun({
      allocation,
      validation: check,
      confirmedOrigins,
      trigger: kind,
      at: new Date(),
      revision: history.length + 1,
      recommendation: rec.strategy,
      recommendationPassed: rec.passed,
      interrupted,
      id: nextRunId(history),
    })
    setHistory((previous) => appendRun(previous, record))
    setLastRunKey(key)
    setLastRun(record)
    setPendingInterrupt(false)
  }

  const strategyIcon = strategy === 'sequential' ? Split : Scale
  const StrategyIcon = strategyIcon
  const total = dataset.shards.reduce((sum, shard) => sum + shard.bytes + shard.optimizerBytes, 0)
  const headState =
    state === 'stale'
      ? '参数已变更 · 待重新验证'
      : verified
        ? lastRun?.recommendationPassed
          ? '推荐方案已验证'
          : '已验证 · 非推荐方案'
        : verifiedFailure
          ? '已记录失败'
          : state === 'interrupted'
            ? '已中断 · 未完成'
            : '待执行'

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="#">
          <span className="brand-mark">
            <Activity size={18} />
          </span>
          <span>
            Checkpoint Transfer Lab
            <small>TRAINING SYSTEMS / MIGRATION</small>
          </span>
        </a>
        <div className="top-meta">
          <span className="live-dot" />
          模拟集群在线 <span className="divider" />
          {lastRun?.id ?? 'run-0248'} <span className="avatar">ML</span>
        </div>
      </header>
      <div className="layout">
        <aside className="rail">
          <div className="rail-title">工作区</div>
          <nav>
            {areas.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                className={active === id ? 'nav-item selected' : 'nav-item'}
                onClick={() => {
                  setActive(id)
                  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                }}
              >
                <Icon size={17} />
                {label}
                {id === 'history' && history.length > 0 && <span className="nav-count">{history.length}</span>}
                {id === 'validation' && verified && <Check className="nav-check" size={15} />}
              </button>
            ))}
          </nav>
          <div className="rail-bottom">
            <div className="rail-title">当前任务</div>
            <div className="task-card">
              <span className="task-status">RUNNING</span>
              <b>{dataset.label}</b>
              <small>step {STEP.toLocaleString('en-US')} · optimizer AdamW</small>
              <small>{dataset.shards.length} shards · {total} GB</small>
            </div>
            <button
              className="rail-link"
              onClick={() => {
                setDatasetId('skewed')
                setStrategy(policyFor('skewed'))
                setNodes(DEFAULT_NODE_COUNT)
                setCapacity(DEFAULT_CAPACITY)
                setHistory([])
                setLastRun(null)
                setLastRunKey(null)
                setPendingInterrupt(false)
              }}
            >
              <RotateCcw size={14} />重置实验
            </button>
          </div>
        </aside>
        <section className="work-area">
          <div className="page-head">
            <div>
              <div className="crumb">TRAINING / ELASTICITY / {lastRun?.id ?? 'RUN-0248'}</div>
              <h1>弹性检查点迁移</h1>
              <p>在两种参数分片方式之间比较拓扑，校验容量、配对与恢复摘要后再声明成功。</p>
            </div>
            <button className="primary" onClick={() => recordRun('revalidation')}>
              <Play size={15} fill="currentColor" />
              运行迁移
            </button>
          </div>

          <div className="metrics">
            <div className="metric">
              <span>检查点总量</span>
              <b>
                {total}
                <i> GB</i>
              </b>
              <small>
                Tensor {allocation.tensorTotal} GB · Optimizer {allocation.optimizerTotal} GB
              </small>
            </div>
            <div className="metric">
              <span>结论状态</span>
              <b className="metric-word">{headState}</b>
              <small>
                {stale ? '当前参数尚无运行记录' : lastRun ? `记录 ${lastRun.id} · ${lastRun.target.version}` : '尚未生成运行记录'}
              </small>
            </div>
            <div className="metric">
              <span>恢复一致性</span>
              <b>
                {validation.digestMatch ? '100%' : `${Math.round((confirmed.length / dataset.shards.length) * 100)}%`}
                <i> 验证</i>
              </b>
              <small>tensor + optimizer + step（实时预览）</small>
            </div>
            <div className="metric">
              <span>失败阶段</span>
              <b className="metric-word">
                {stale ? '待重新验证' : lastRun?.failureStage ? stageLabel(lastRun.failureStage) : validation.failureStage ? stageLabel(validation.failureStage) : '无'}
              </b>
              <small>{stale ? '修改参数后必须重新运行' : '容量 → 摘要 → 恢复'}</small>
            </div>
          </div>

          <div className="content-grid">
            <article id="topology" className="panel topology-panel">
              <div className="panel-head">
                <div>
                  <h2>拓扑与分片映射</h2>
                  <p>分片方式改变后，源编号仍可逐一追溯到目标编号。</p>
                </div>
                <span className="tag">{strategy === 'sequential' ? 'SEQUENTIAL' : 'BALANCED'}</span>
              </div>
              <div className="controls">
                <div className="segmented" role="group" aria-label="参数分片方式">
                  {STRATEGIES.map((option) => (
                    <button
                      key={option}
                      className={strategy === option ? 'seg-item on' : 'seg-item'}
                      onClick={() => setStrategy(option)}
                    >
                      {option === 'sequential' ? <Split size={12} /> : <Scale size={12} />}
                      {STRATEGY_LABELS[option]}
                    </button>
                  ))}
                </div>
                <div className="stepper">
                  <span>节点容量</span>
                  <select
                    className="capacity-select"
                    value={capacity}
                    onChange={(event) => setCapacity(Number(event.target.value))}
                  >
                    {WORKER_CAPACITIES.map((option) => (
                      <option key={option} value={option}>
                        {option} GB
                      </option>
                    ))}
                  </select>
                </div>
                <div className="stepper">
                  <span>工作节点</span>
                  <button aria-label="减少节点" onClick={() => setNodes((value) => Math.max(NODE_MIN, value - 1))}>
                    −
                  </button>
                  <b>{nodes}</b>
                  <button aria-label="增加节点" onClick={() => setNodes((value) => Math.min(NODE_MAX, value + 1))}>
                    +
                  </button>
                </div>
              </div>
              <div className="strategy-row">
                <button
                  className={datasetId === 'equal' ? 'chip on' : 'chip'}
                  onClick={() => {
                    setDatasetId('equal')
                    setStrategy(policyFor('equal'))
                  }}
                >
                  等大小分片 · 6×18 GB
                </button>
                <button
                  className={datasetId === 'skewed' ? 'chip on' : 'chip'}
                  onClick={() => {
                    setDatasetId('skewed')
                    setStrategy(policyFor('skewed'))
                  }}
                >
                  偏斜分片 · 10–32 GB
                </button>
                <span className="strategy-note">
                  <StrategyIcon size={12} />
                  {STRATEGY_NOTES[strategy]} {dataset.note}
                </span>
              </div>
              <div id="shards" className="node-grid">
                {allocation.slots.map((slot) => (
                  <div className={slot.load > slot.capacity ? 'node node-over' : 'node'} key={slot.id}>
                    <div className="node-head">
                      <span>
                        <i className="node-dot" />
                        {slot.id}
                      </span>
                      <small>
                        {slot.load}/{slot.capacity} GB
                      </small>
                    </div>
                    <div className="capacity">
                      <span
                        className={slot.load > slot.capacity ? 'cap-over' : undefined}
                        style={{ width: `${Math.min(100, (slot.load / slot.capacity) * 100)}%` }}
                      />
                    </div>
                    <div className="shard-list">
                      {slot.placements.length ? (
                        slot.placements.map((placement) => (
                          <div className="shard" key={placement.newId}>
                            <b>{placement.originId}</b>
                            <span className="mapped">→ {placement.newId.split('/')[1]}</span>
                            <span>
                              {placement.bytes} + {placement.optimizerBytes} GB
                            </span>
                          </div>
                        ))
                      ) : (
                        <div className="empty-node">空闲节点，可接收迁移分片</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              {allocation.unplaced.length > 0 && (
                <div className="unplaced-list">
                  {allocation.unplaced.map((shard) => (
                    <div key={shard.originId} className="unplaced">
                      <CircleAlert size={13} />
                      <b>{shard.originId}</b>
                      <span>{shard.reason}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="legend">
                <span>
                  <i className="legend-a" />
                  张量权重
                </span>
                <span>
                  <i className="legend-b" />
                  优化器状态
                </span>
                <span className="hint">节点负载与容量实时重算，超限节点标红</span>
              </div>
            </article>

            <article id="validation" className="panel schedule-panel">
              <div className="panel-head">
                <div>
                  <h2>容量与恢复校验</h2>
                  <p>任一项失败都记录失败阶段，不得声明迁移成功。</p>
                </div>
                <span className={policyMismatch ? 'tag tag-orange' : 'tag'}>
                  {policyMismatch ? 'NON-POLICY' : 'POLICY'}
                </span>
              </div>
              <ol className="steps">
                <CheckRow label="节点容量未超限" ok={validation.capacityOk} detail={`${nodes} 节点 · ${capacity} GB/节点`} />
                <CheckRow
                  label="张量与优化器配对"
                  ok={validation.pairingOk}
                  detail={validation.pairingOk ? '每片权重与状态同节点' : '存在拆分或重复'}
                />
                <CheckRow
                  label="原编号可追溯"
                  ok={validation.traceOk}
                  detail={`${allocation.placements.length}/${dataset.shards.length} 片有目标编号`}
                />
                <CheckRow
                  label="恢复摘要一致"
                  ok={validation.digestMatch}
                  detail={validation.digestMatch ? `digest ${allocation.restoredDigest}` : '未全部分片确认'}
                />
              </ol>
              <div className={verdict.passed ? 'verdict verdict-ok' : 'verdict verdict-bad'}>
                <span>推荐方案 · {STRATEGY_LABELS[verdict.strategy]}</span>
                <p>{stale ? '参数已变更，请重新运行后再声明结论。' : verdict.detail}</p>
                {policyMismatch && <p className="verdict-extra">当前展示的是非推荐方案，仅用于对比，不代表推荐结论。</p>}
              </div>
              <div className="checkpoint">
                <div>
                  <FileStack size={17} />
                  <b>checkpoint-{STEP}</b>
                </div>
                <small>
                  {allocation.placements.length} shards · {allocation.tensorTotal + allocation.optimizerTotal} GB · {' '}
                  {validation.capacityOk ? 'crc verified' : '容量不足'}
                </small>
                <button onClick={() => setPendingInterrupt(true)} className={pendingInterrupt ? 'armed' : undefined}>
                  {pendingInterrupt ? '已准备中断' : '模拟中断'}
                </button>
              </div>
              <div className="button-row">
                <button className="run-button" onClick={() => recordRun(pendingInterrupt ? 'interrupt' : 'migration')}>
                  {pendingInterrupt ? '按中断边界记录' : '提交并记录'}
                </button>
                <button className="run-button ghost" onClick={() => recordRun('revalidation')}>
                  重新验证当前参数
                </button>
              </div>
              <div className="notice">
                <CircleAlert size={16} />
                <span>
                  {stale
                    ? '参数已变更，历史记录不会被覆盖；重新验证会追加一条新记录。'
                    : policyMismatch
                      ? policyRationale(datasetId)
                      : '每次运行都追加记录：源/目标拓扑版本、输入摘要、已确认分片与失败阶段。'}
                </span>
              </div>
            </article>

            <article id="trace" className="panel table-panel">
              <div className="panel-head">
                <div>
                  <h2>原编号 → 新编号追溯</h2>
                  <p>源分片 S0–S5 与目标 worker/shard 编号一一对应。</p>
                </div>
                <button className="text-button" onClick={() => recordRun('revalidation')}>
                  以当前参数重新校验
                </button>
              </div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>原编号</th>
                      <th>新编号</th>
                      <th>节点</th>
                      <th>张量 / 优化器</th>
                      <th>Tensor digest</th>
                      <th>Optimizer digest</th>
                      <th>状态</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dataset.shards.map((shard) => {
                      const placement = allocation.placements.find((entry) => entry.originId === shard.id)
                      const unplaced = allocation.unplaced.find((entry) => entry.originId === shard.id)
                      return (
                        <tr key={shard.id}>
                          <td>{shard.id}</td>
                          <td className="mono">{placement ? placement.newId : '—'}</td>
                          <td>{placement ? placement.nodeId : '—'}</td>
                          <td>
                            {shard.bytes} / {shard.optimizerBytes} GB
                          </td>
                          <td className="mono">{shard.tensorHash}</td>
                          <td className="mono">{shard.optimizerHash}</td>
                          <td>
                            <span className={unplaced ? 'status-bad' : placement ? 'status-ok' : 'status-pending'}>
                              {unplaced ? '容量不足' : placement ? '已映射' : '待放置'}
                            </span>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </article>

            <article id="compare" className="panel perf-panel">
              <div className="panel-head">
                <div>
                  <h2>拓扑对比</h2>
                  <p>{dataset.kind === 'skewed' ? '偏斜分片下两种拓扑的负载分布' : '等大小分片下两种拓扑重合'}</p>
                </div>
                <span className="muted-label">
                  <Clock3 size={14} /> LIVE
                </span>
              </div>
              <div className="bars">
                {STRATEGIES.map((option) => {
                  const preview = allocate(dataset, option, nodes, capacity)
                  return (
                    <div className="bar-row bar-wide" key={option}>
                      <span>{STRATEGY_LABELS[option]}</span>
                      <div className={preview.feasible ? undefined : 'bar-fail'}>
                        <i
                          style={{
                            width: `${Math.min(100, (preview.maxLoad / Math.max(1, capacity)) * 100)}%`,
                          }}
                        />
                      </div>
                      <b>
                        {preview.feasible ? `${Math.round(preview.maxLoad)}` : '超限'} GB
                      </b>
                    </div>
                  )
                })}
              </div>
              <div className="compare-grid">
                {STRATEGIES.map((option) => {
                  const preview = allocate(dataset, option, nodes, capacity)
                  return (
                    <div key={option} className="compare-card">
                      <span>{STRATEGY_LABELS[option]}</span>
                      <b>{preview.feasible ? '可行' : '不可行'}</b>
                      <small>
                        峰值 {preview.maxLoad} GB · 均值 {preview.meanLoad.toFixed(1)} GB
                      </small>
                      <small>
                        离散度 {preview.spreadPct.toFixed(1)}% · 未放置 {preview.unplaced.length}
                      </small>
                    </div>
                  )
                })}
              </div>
              <div className="perf-foot">
                目标节点 {nodes} 个 <span>·</span> 分片 {dataset.shards.length} 组 <span>·</span> 策略{' '}
                {STRATEGY_LABELS[strategy]}
              </div>
            </article>

            <article id="history" className="panel table-panel">
              <div className="panel-head">
                <div>
                  <h2>运行记录</h2>
                  <p>只追加，不覆盖：每条记录保留其源/目标拓扑版本与失败阶段。</p>
                </div>
                <span className="muted-label">
                  <History size={14} /> {history.length} RUNS
                </span>
              </div>
              {history.length === 0 ? (
                <div className="history-empty">尚无运行记录。运行迁移或重新验证后会在此追加。</div>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Run</th>
                        <th>时间</th>
                        <th>数据集</th>
                        <th>策略</th>
                        <th>源 → 目标拓扑</th>
                        <th>输入摘要</th>
                        <th>恢复摘要</th>
                        <th>已确认分片</th>
                        <th>失败阶段</th>
                        <th>结论</th>
                      </tr>
                    </thead>
                    <tbody>
                      {[...history].reverse().map((record) => (
                        <tr key={record.id}>
                          <td>{record.id}</td>
                          <td className="mono">{record.at}</td>
                          <td>{record.datasetLabel}</td>
                          <td>{STRATEGY_LABELS[record.strategy]}</td>
                          <td className="mono">
                            {record.source.version} → {record.target.version}
                          </td>
                          <td className="mono">{record.inputDigest}</td>
                          <td className="mono">{record.restoredDigest}</td>
                          <td>
                            {record.confirmedShards.length}/{record.shardCount}
                          </td>
                          <td>
                            {record.failureStage ? (
                              <span className="status-pending">{stageLabel(record.failureStage)}</span>
                            ) : (
                              <span className="status-ok">无</span>
                            )}
                          </td>
                          <td>
                            <span className={record.status === 'success' ? 'status-ok' : record.status === 'failed' ? 'status-bad' : 'status-pending'}>
                              {statusLabel(record.status)}
                            </span>
                            <div className="recovery-line">{record.recovery}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </article>
          </div>

          <footer>
            <span>Simulation model · tensor and optimizer digests are deterministic sample data.</span>
            <span>local experiment / revision {history.length + 1}</span>
          </footer>
        </section>
      </div>
    </main>
  )
}

function CheckRow({ label, ok, detail }: { label: string; ok: boolean; detail: string }) {
  return (
    <li className={ok ? 'done' : 'current'}>
      <span className="step-icon">{ok ? <Check size={13} /> : <CircleAlert size={13} />}</span>
      <div>
        <b>{label}</b>
        <small>{detail}</small>
      </div>
      <time>{ok ? 'PASS' : 'FAIL'}</time>
    </li>
  )
}

function stageLabel(stage: NonNullable<RunRecord['failureStage']>): string {
  if (stage === 'capacity') return '容量校验'
  if (stage === 'digest') return '摘要校验'
  if (stage === 'unconfirmed') return '未确认分片'
  return '中断'
}

function statusLabel(status: RunRecord['status']): string {
  return status === 'success' ? '成功' : status === 'failed' ? '失败' : status === 'interrupted' ? '已中断' : '待确认'
}
