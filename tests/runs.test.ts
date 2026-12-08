import test from 'node:test'
import assert from 'node:assert/strict'
import { datasetById, policyFor, STEP } from '../src/domain.ts'
import { allocate, recommendation, validate } from '../src/allocation.ts'
import { appendRun, buildRun, confirmedFor, nextRunId, statusOf } from '../src/runs.ts'

function runFor(
  id: 'equal' | 'skewed',
  strategy: 'sequential' | 'balanced',
  nodes: number,
  capacity: number,
  history: ReturnType<typeof buildRun>[] = [],
  interrupted = false,
) {
  const dataset = datasetById(id)
  const allocation = allocate(dataset, strategy, nodes, capacity)
  const trigger = interrupted ? 'interrupt' : 'migration'
  const confirmed = confirmedFor(dataset, interrupted)
  const validation = validate(allocation, confirmed)
  const rec = recommendation(allocation)
  const record = buildRun({
    allocation,
    validation,
    confirmedOrigins: confirmed,
    trigger,
    at: new Date(2026, 11, 8, 9, 41, 3),
    revision: history.length + 1,
    recommendation: rec.strategy,
    recommendationPassed: rec.passed,
    interrupted,
    id: nextRunId(history),
  })
  return { allocation, validation, record }
}

test('successful run records source and target topology, digests and confirmed shards', () => {
  const { record } = runFor('equal', 'sequential', 3, 144)
  assert.equal(record.status, 'success')
  assert.equal(record.failureStage, null)
  assert.equal(record.source.version, 'src-v1')
  assert.equal(record.target.version, 'SEQ-n3-c144')
  assert.equal(record.inputDigest.length, 8)
  assert.equal(record.restoredDigest.length, 8)
  assert.deepEqual(record.confirmedShards, ['S0', 'S1', 'S2', 'S3', 'S4', 'S5'])
  assert.equal(record.confirmedNewIds.length, 6)
  assert.match(record.recovery, new RegExp(`${STEP}`))
})

test('capacity failure is recorded at the capacity stage and never claims success', () => {
  const { record, validation } = runFor('skewed', 'balanced', 3, 120)
  assert.equal(validation.failureStage, 'capacity')
  assert.equal(record.status, 'failed')
  assert.equal(record.failureStage, 'capacity')
  assert.equal(record.capacityOk, false)
  assert.equal(record.recommendationPassed, false)
  assert.match(record.recovery, /不可恢复/)
  assert.ok(record.unplaced.length > 0)
})

test('interrupted run stops at confirmed boundary and keeps failure stage', () => {
  const { record } = runFor('skewed', 'balanced', 4, 144, [], true)
  assert.equal(record.status, 'interrupted')
  assert.equal(record.failureStage, 'interrupted')
  assert.deepEqual(record.confirmedShards, ['S0', 'S1'])
  assert.equal(record.confirmedNewIds.length, 2)
  assert.equal(record.digestMatch, false)
})

test('history is append-only: new results never overwrite earlier runs', () => {
  const first = runFor('skewed', 'balanced', 3, 120)
  const history = appendRun([], first.record)
  const snapshot = JSON.stringify(history)
  const second = runFor('skewed', 'balanced', 4, 144, history)
  const extended = appendRun(history, second.record)
  assert.equal(extended.length, 2)
  assert.equal(JSON.stringify([extended[0]]), JSON.stringify([JSON.parse(snapshot)[0]]))
  assert.notEqual(extended[1].id, extended[0].id)
  assert.match(extended[1].id, /^run-\d{4}$/)
  // history entries are frozen by identity, not re-derived
  assert.equal(extended[0].status, 'failed')
  assert.equal(extended[1].status, 'success')
})

test('revalidation after parameter change re-checks capacity, digest and recovery', () => {
  const dataset = datasetById('skewed')
  const before = allocate(dataset, 'balanced', 3, 120)
  const after = allocate(dataset, 'balanced', 3, 144)
  const beforeCheck = validate(before, confirmedFor(dataset, false))
  const afterCheck = validate(after, confirmedFor(dataset, false))
  assert.equal(beforeCheck.capacityOk, false)
  assert.equal(afterCheck.capacityOk, true)
  assert.equal(afterCheck.digestMatch, true)
  assert.equal(statusOf(beforeCheck, false), 'failed')
  assert.equal(statusOf(afterCheck, false), 'success')
  assert.notEqual(before.restoredDigest, after.restoredDigest)
})

test('recommendation matches dataset kind and respects capacity of the same strategy', () => {
  assert.equal(policyFor('skewed'), 'balanced')
  assert.equal(policyFor('equal'), 'sequential')
  const skewed = allocate(datasetById('skewed'), 'balanced', 4, 108)
  assert.equal(recommendation(skewed).passed, true)
  const equal = allocate(datasetById('equal'), 'sequential', 3, 144)
  assert.equal(recommendation(equal).passed, true)
  assert.equal(STEP, 48200)
})

test('non-policy strategy that fits does not inherit the recommendation verdict', () => {
  const allocation = allocate(datasetById('skewed'), 'sequential', 3, 120)
  assert.equal(allocation.feasible, true)
  const rec = recommendation(allocation)
  assert.equal(rec.strategy, 'balanced')
  assert.equal(rec.passed, false)
  const record = runFor('skewed', 'sequential', 3, 120).record
  assert.equal(record.status, 'success')
  assert.equal(record.recommendationPassed, false)
  assert.equal(record.recommendation, 'balanced')
})

test('verification state follows the exact parameter key', async () => {
  const { verificationState } = await import('../src/runs.ts')
  assert.equal(verificationState(null, 'a', null), 'pending')
  assert.equal(verificationState('a', 'a', 'success'), 'verified')
  assert.equal(verificationState('a', 'a', 'failed'), 'failed')
  assert.equal(verificationState('a', 'a', 'interrupted'), 'interrupted')
  assert.equal(verificationState('a', 'b', 'success'), 'stale')
  assert.equal(verificationState('a', 'b', 'failed'), 'stale')
})

test('interrupt cannot mask an infeasible capacity plan', () => {
  const { record, validation } = runFor('skewed', 'balanced', 3, 120, [], true)
  assert.equal(validation.capacityOk, false)
  assert.equal(record.status, 'failed')
  assert.equal(record.failureStage, 'capacity')
  assert.match(record.recovery, /不可恢复/)
})

test('changing parameters invalidates the prior conclusion until a new run is recorded', async () => {
  const { verificationState } = await import('../src/runs.ts')
  const history = appendRun([], runFor('skewed', 'balanced', 3, 120).record)
  const stateAtOld = verificationState('skewed|balanced|3|120', 'skewed|balanced|3|120', 'failed')
  const stateAtNew = verificationState('skewed|balanced|3|120', 'skewed|balanced|3|144', 'failed')
  assert.equal(stateAtOld, 'failed')
  assert.equal(stateAtNew, 'stale')
  const fixed = runFor('skewed', 'balanced', 3, 144, history)
  assert.equal(fixed.record.status, 'success')
  assert.equal(fixed.record.target.version, 'BAL-n3-c144')
  assert.equal(history.length, 1)
})
