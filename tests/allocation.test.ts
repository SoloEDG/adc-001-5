import test from 'node:test'
import assert from 'node:assert/strict'
import { datasetById, shardLoad } from '../src/domain.ts'
import { allocate, recommendation, validate } from '../src/allocation.ts'

const allOrigins = (id: 'equal' | 'skewed') => datasetById(id).shards.map((shard) => shard.id)

test('every source shard maps to exactly one new id and one node', () => {
  const allocation = allocate(datasetById('skewed'), 'balanced', 3, 144)
  assert.equal(allocation.placements.length, 6)
  assert.ok(allocation.feasible)
  const origins = allocation.placements.map((placement) => placement.originId).sort()
  assert.deepEqual(origins, allOrigins('skewed'))
  const newIds = new Set(allocation.placements.map((placement) => placement.newId))
  assert.equal(newIds.size, allocation.placements.length)
})

test('tensor and optimizer stay paired per shard on every node', () => {
  const dataset = datasetById('skewed')
  for (const strategy of ['sequential', 'balanced'] as const) {
    for (const nodes of [3, 4, 5, 6]) {
      const allocation = allocate(dataset, strategy, nodes, 144)
      for (const placement of allocation.placements) {
        const source = dataset.shards.find((shard) => shard.id === placement.originId)!
        assert.equal(placement.bytes, source.bytes)
        assert.equal(placement.optimizerBytes, source.optimizerBytes)
        assert.equal(placement.bytes + placement.optimizerBytes, shardLoad(source))
      }
      for (const slot of allocation.slots) {
        for (const placement of slot.placements) assert.equal(placement.nodeId, slot.id)
      }
    }
  }
})

test('no node exceeds capacity in either strategy', () => {
  for (const id of ['equal', 'skewed'] as const) {
    const dataset = datasetById(id)
    for (const strategy of ['sequential', 'balanced'] as const) {
      for (const nodes of [3, 4, 5, 6]) {
        for (const capacity of [96, 120, 144]) {
          const allocation = allocate(dataset, strategy, nodes, capacity)
          for (const slot of allocation.slots) {
            assert.ok(slot.load <= slot.capacity, `${id}/${strategy}/${nodes}/${capacity} ${slot.id}`)
          }
          if (allocation.feasible) {
            const sum = allocation.slots.reduce((total, slot) => total + slot.load, 0)
            assert.equal(sum, allocation.tensorTotal + allocation.optimizerTotal)
          }
        }
      }
    }
  }
})

test('uniform shards: contiguous and load-balanced topologies coincide; 96 GB nodes fit neither', () => {
  const equal = datasetById('equal')
  const equalSeq = allocate(equal, 'sequential', 3, 144)
  const equalBal = allocate(equal, 'balanced', 3, 144)
  assert.ok(equalSeq.feasible && equalBal.feasible)
  assert.deepEqual(
    equalSeq.slots.map((slot) => slot.load),
    equalBal.slots.map((slot) => slot.load),
  )
  assert.equal(equalSeq.spread, 0)
  const tightSeq = allocate(equal, 'sequential', 3, 96)
  const tightBal = allocate(equal, 'balanced', 3, 96)
  assert.equal(tightSeq.feasible, false)
  assert.equal(tightBal.feasible, false)

  const skewSeq = allocate(datasetById('skewed'), 'sequential', 3, 144)
  const skewBal = allocate(datasetById('skewed'), 'balanced', 3, 144)
  assert.ok(skewBal.feasible)
  assert.ok(skewBal.spread <= skewSeq.spread)
})

test('recommended balanced cannot absorb skewed checkpoint at 3 nodes / 120 GB while sequential can, and must not report success', () => {
  const dataset = datasetById('skewed')
  // Largest shard is 96 GB, so 120 GB nodes leave too little room after a 96 GB
  // placement; contiguous grouping still fits.
  const worst = { nodes: 3, capacity: 120 }
  const seq = allocate(dataset, 'sequential', worst.nodes, worst.capacity)
  const bal = allocate(dataset, 'balanced', worst.nodes, worst.capacity)
  assert.ok(seq.feasible, 'sequential must fit the only feasible topology')
  assert.equal(bal.feasible, false)
  const verdict = recommendation(bal)
  assert.equal(verdict.passed, false)
  const check = validate(bal, allOrigins('skewed'))
  assert.equal(check.capacityOk, false)
  assert.equal(check.digestMatch, false)
  assert.equal(check.failureStage, 'capacity')
  // sequential still validates cleanly
  const seqCheck = validate(seq, allOrigins('skewed'))
  assert.equal(seqCheck.failureStage, null)
  assert.equal(seqCheck.digestMatch, true)
})
