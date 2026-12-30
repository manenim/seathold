# A7 contention run

On 30 December 2026 the local HTTP harness released 100 clients together against a new A7 seat. Each had a unique key and synthetic buyer. Eight pooled PostgreSQL connections served the API. The test queried the database separately to verify ownership.

| Outcome | Count | Median | p95 |
| --- | ---: | ---: | ---: |
| Created | 1 | 848.67 ms | — |
| Expected conflict | 99 | 1,902 ms | 2,636.18 ms |
| Unexpected failure | 0 | — | — |
| Active owners | 1 | — | — |

The seat lock statement took 124.07 ms at the median and 273.43 ms at p95, including the database round trip. Individual HTTP times include queueing. The lone winner is a single observation. This is a correctness test on a development laptop, not a throughput guarantee. Repeated runs vary. A follow-up experiment should compare a hot seat with requests distributed across events.

A separate two-connection check deliberately read the empty seat twice before either insert. Both readers thought it was free. The partial unique index rejected one insert with SQLSTATE 23505. Normal API callers get a documented 409 instead.

[Recorded JSON](../public/report.json) · [Executable test](../tests/integration.cjs)
