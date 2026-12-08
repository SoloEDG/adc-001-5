# adc-001 Checkpoint Transfer Lab

Local run

```bash
npm ci
npm run dev
```

Container run

```bash
docker compose up --build
```

Checks

```bash
npm run typecheck   # strict TS over src + tests
npm test            # allocation, run-record and SSR render tests
npm run build
```

## What the workbench compares

Two parameter sharding modes, both of which keep each tensor shard welded to
its optimizer bytes and preserve a traceable original id:

| Mode | Behaviour |
| --- | --- |
| 按连续编号 (`sequential`) | Original ids S0..S5 are consumed in order and grouped into contiguous runs per node. |
| 按节点负载分配 (`balanced`) | Largest shard first, each shard into the least-loaded node that still has room. |

The panel shows source topology (`src-v1` for equal shards, `src-v2` for skewed
shards) against the target topology code (`SEQ-nN-cC` / `BAL-nN-cC`), peak/mean
node load, spread, and any shard that could not be placed.

## Verification rules

1. **Capacity** — no node may exceed its capacity; any overflow or unplaced shard
   records `failureStage = capacity` and the run cannot be `success`.
2. **Pairing** — tensor bytes and optimizer bytes move as one shard; the check
   compares each placement against the source shard by ordinal.
3. **Trace** — every source id must appear exactly once in the new
   `worker/shard` numbering.
4. **Digest** — the source checkpoint digest is compared with the placement digest
   over all confirmed shards; partial confirmation is only `validated`.

The only-fit scenario: skewed shards on 3 nodes at 120 GB. The recommended
`balanced` policy cannot place all six shards (the 96 GB shard leaves too little
room for the remainder), while contiguous `sequential` grouping fits. The workbench
records the balanced run as failed at the capacity stage and never reports success;
`npm test` asserts this.

## Run records

Every run appends a record with: source and target topology versions, input
checkpoint digest, restored digest, confirmed original ids and their new ids,
failure stage, status and recovery conclusion. Records are append-only: a new
result never rewrites an earlier one. Changing nodes/capacity/mode marks the
previous conclusion stale until a fresh run is recorded.

Tensor and optimizer digests are deterministic sample data.
