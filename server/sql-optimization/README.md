# SQL 23 — Baseline and candidate rewrites

## Current candidate status
Most `optimized-sql/` files remain baseline copies. Two query groups have source-reviewed but unvalidated candidate rewrites:

- q6/q7 consolidate three repeated return-item aggregates into one lateral aggregate.
- q12 replaces three professor-signature probes with one `LEFT JOIN`, using the primary key declared in migration 026.

These are candidates, not accepted optimizations: the local benchmark database lacks `public.borrow_request_authorizations`, so PostgreSQL cannot plan or execute the full queries. No speedup is claimed.

## Run equivalence test (local test DB only)
1. Copy `cases.example.json` to `cases.json` and replace example parameters with real controller parameters/test cases. The example is only a template; some values intentionally return no rows.
2. Put this folder at `server/sql-optimization/validation/`.
3. In PowerShell, from `F:\project\cthm-stockroom\server`:

```powershell
$env:SQL_OPT_TEST_DATABASE_URL = 'postgresql://benchmark:YOUR_LOCAL_PASSWORD@127.0.0.1:5433/YOUR_TEST_DB'
node sql-optimization/validation/equivalence.js
```

The runner rejects non-local hosts, executes original and candidate in read-only transactions, compares row count/order/column names/value content, and writes `EQUIVALENCE_RESULTS.json`. It never reads `DATABASE_URL` and never modifies production code/data.

For baseline-copy pairs, equality only proves the baseline matches itself. Candidate rewrites still require correctness checks on the complete application schema.

## Run the extracted SQL workload benchmark

Only run this against a confirmed non-production database configured in
`server/.env.sql-benchmark`. The runner validates and prepares statically
executable statements, resolves parameters from existing schema/data where
possible, and records missing required fixtures as blocked rather than
substituting invalid IDs. Queries marked as dynamic or requiring special
configuration are blocked before execution. From PowerShell:

```powershell
Set-Location F:\project\cthm-stockroom\server
$env:SQL_BENCHMARK_CONFIRM_NON_PRODUCTION = 'true'
node sql-optimization\sql-benchmark.js
```

The runner writes per-query validation and benchmark JSON/CSV files under
`results/benchmarks/sql-workload/`. By default it performs one warmup and five
measured runs per eligible query; `SQL_BENCHMARK_WARMUP` and
`SQL_BENCHMARK_RUNS` can override these counts. Timings use direct PostgreSQL
query calls; plan collection is reported separately. DML and locking queries
run inside transactions that are rolled back after each attempt. PostgreSQL
sequence increments are not rolled back. Failed statements and queries
needing fixtures or special setup are reported explicitly, not counted as
successful measurements. The final summary separates `FAILED` (an actual
execution/infrastructure failure) from `BLOCKED` (not executed because SQL
validation, fixtures, or required setup prevented a safe benchmark). It does
not relabel genuine execution failures as successful.

The output includes the manifest SHA-256, PostgreSQL version, dataset counts,
referenced relation/index checks, individual run results, and measurement
statistics. Results describe only the configured database snapshot and should
not be extrapolated to a larger workload dataset.

## Run the synthetic scale benchmark

Scale mode is a separate, opt-in measurement. It creates deterministic
synthetic rows only in temporary tables inside a transaction, then rolls back.
It requires the configured non-production database to be named `postgres` and
the scale-only safety confirmations below. From PowerShell:

```powershell
Set-Location F:\project\cthm-stockroom\server
$env:SQL_BENCHMARK_CONFIRM_NON_PRODUCTION = 'true'
$env:SQL_BENCHMARK_SCALE_TEMP_ONLY = 'true'
$env:SQL_BENCHMARK_SCALE_DATABASE = 'postgres'
$env:SQL_BENCHMARK_MODE = 'scale'
node sql-optimization\sql-benchmark.js
```

The scale points are 1, 100, 1,000, 10,000, and 100,000 borrow requests;
the fixture also creates one inventory row and one return-item row per request,
and two request-item rows per request. It benchmarks only the extracted SELECT
query groups compatible with these synthetic table shapes, using matching and
non-matching keys. It does not scale or represent the full extracted workload.
Each case records one warmup, five direct query runs, and five separate
`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` runs by default. The report includes
actual rows returned, per-run timings, and an empirical curve fit. A
complexity label is emitted only when the fit has R-squared of at least 0.9
and max/min median timing ratio of at least 2; otherwise it reports no clear
fit rather than overinterpreting measurement noise. A reported label is still
only a finite-sample trend, not a formal Big-O or best/worst case guarantee.
Client timings include network round trips. JSON and CSV
reports are written under `results/benchmarks/sql-workload/`.

## Attempt scale coverage across all extracted queries

`scale-all` attempts every extracted query against temporary copies of
referenced public tables at the requested row targets. Each copied table is
loaded to the requested number of rows using current rows as seeds (repeated
if needed); empty tables get explicitly synthetic seed values. At scales above
one row, primary and supported single-column unique keys are made distinct,
and declared foreign keys are remapped among temporary rows to prevent
duplicate-key join fanout when both relations are loaded. The report lists
foreign keys that could not be remapped because their referenced relation was
not part of the loaded fixture. These generated relationships are synthetic
and do not preserve production data distributions. At a single one-row scale
point, source indexes (including primary and unique indexes) are copied so
`ON CONFLICT` and primary-key grouping can execute. For multi-point runs, rows
are loaded and normalized first, then primary-key constraints and unique
indexes are recreated for that scale; they are dropped before loading the next
scale. Indexes that cannot be recreated are recorded in the report.
`auth.users` is shadowed as an empty temporary table, never copied as user
records. Source reads use one
repeatable-read snapshot. Workload DML runs against temporary copies inside
savepoints and is rolled back after each run. Transaction-scoped advisory-lock
SELECTs are allowed in the isolated test database and their locks are released
by each savepoint rollback; session-scoped advisory locks remain blocked. To
run a one-row coverage pass (all source indexes copied), set
`SQL_BENCHMARK_ALL_SCALE_POINTS=1`. From PowerShell:

```powershell
Set-Location F:\project\cthm-stockroom\server
$env:SQL_BENCHMARK_CONFIRM_NON_PRODUCTION = 'true'
$env:SQL_BENCHMARK_SCALE_TEMP_ONLY = 'true'
$env:SQL_BENCHMARK_SCALE_DATABASE = 'postgres'
$env:SQL_BENCHMARK_MODE = 'scale-all'
$env:SQL_BENCHMARK_SCALE_RUNS = '5'
$env:SQL_BENCHMARK_SCALE_WARMUP = '1'
node sql-optimization\sql-benchmark.js
```

The report includes a result for each query and requested scale point, along
with actual table counts, validation/execution status, individual timings, and
per-query empirical model fits based on one `EXPLAIN ANALYZE` run at each
successful scale point. Known controller-generated SQL branches for locking
and inspection scheduling are expanded into explicit benchmark variants,
instead of being dropped as unresolved dynamic SQL. The report distinguishes
the 266 extracted queries from the resulting variant count. Queries requiring
unknown setup, unsupported relation types, and session-scoped advisory-lock
statements are explicitly blocked rather than treated as measurements.
Temporary identities and sequence-backed defaults use temporary sequences;
source sequences are never advanced. Temporary tables do not preserve foreign
keys, triggers, or row-level security. The JSON report records how many
synthetic keys were assigned or foreign-key columns remapped, and lists unsupported key types and skipped
foreign keys. Client timings include network/driver overhead;
empirical complexity
fits use server execution timings and are not formal Big-O or best/worst-case
guarantees. This is a synthetic scale experiment, not a faithful production
clone or concurrency test. Review every status and the actual table counts in
`all-scale-workload-*.json` before interpreting timing results.

If a source primary key or unique index cannot be recreated at a scale, the
report records the source key/index metadata, then blocks every query that
references that relation at that scale. This avoids measuring queries against
repeated seed rows after the fixture has lost a uniqueness guarantee. DML
warmup failures caused by generated parameters colliding with copied unique
keys remain `FAILED`; the runner does not replace those parameters to force a
successful execution.

## Benchmark the separate extracted-workload SQL candidates

The `optimized-sql/extracted-workload/` directory contains one SQL file per
extracted query ID. Its companion `candidate-manifest.json` distinguishes
reviewed rewrites from `NO_SAFE_REWRITE` entries. Do not treat a copied
baseline as an optimization. To benchmark the candidate files on the same
temporary one-row fixture setup:

```powershell
Set-Location F:\project\cthm-stockroom\server
$env:SQL_BENCHMARK_CONFIRM_NON_PRODUCTION = 'true'
$env:SQL_BENCHMARK_SCALE_TEMP_ONLY = 'true'
$env:SQL_BENCHMARK_SCALE_DATABASE = 'postgres'
$env:SQL_BENCHMARK_MODE = 'scale-all'
$env:SQL_BENCHMARK_ALL_SCALE_POINTS = '1'
$env:SQL_BENCHMARK_USE_OPTIMIZED_SQL = 'true'
$env:SQL_BENCHMARK_SCALE_RUNS = '3'
$env:SQL_BENCHMARK_SCALE_WARMUP = '1'
node sql-optimization\sql-benchmark.js
```

For a faster candidate iteration, optionally set
`SQL_BENCHMARK_QUERY_IDS` to a comma-separated list of extracted query IDs.
The runner still compares each selected candidate with its baseline using the
same fixture and parameters, includes known runtime variants, and records the
filter in the report. Leave it unset for the complete workload.

Candidate results are written as `optimized-scale-workload-*.json/.csv` and
include a hash of the candidate files. For changed SQL, the runner executes the
extracted baseline and candidate on the same temporary fixture and parameters,
records both timings, and fingerprints measured result rows. The
`authorizationController_029` pair gets a linked, non-empty synthetic fixture
inside a savepoint that is rolled back after the comparison. Empty-result
matches are reported separately from non-empty equivalence checks and are not
sufficient to accept a rewrite.

The latest complete scale-all report is
`optimized-scale-workload-2026-11-24T17-03-58-526Z.json`: 810 cases across
1/10/100 synthetic rows produced 773 `SUCCESS`, 23 `FAILED`, and 14
`BLOCKED`. It tested five changed query IDs, including the new
`reportController_003` candidate. A targeted report,
`optimized-scale-workload-2026-11-24T17-09-01-389Z.json`, separately tested
`notificationController_001` at all three scales (3/3 `SUCCESS` with non-empty
matching results). Its report includes the current aggregate hash of all
candidate files. The next targeted report,
`optimized-scale-workload-2026-11-24T17-23-18-001Z.json`, covers the first ten
`NO_SAFE_REWRITE` entries in manifest order at all scales: 29 `SUCCESS`, 1
`FAILED`, 0 `BLOCKED`, and 0 candidate SQL changes. The per-query reasons are
recorded in the manifest; the failed scale-1 insert remains visible.

The same ten were rerun with PostgreSQL plan-node summaries in
`optimized-scale-workload-2026-11-24T17-32-48-327Z.json`, again with 29
`SUCCESS`, 1 `FAILED`, and no changed SQL. No safe, measurable rewrite was
supported by those results: `accountabilityController_001` returned rows at
10/100 but only took 0.130/0.569 ms in one server-plan sample and was empty at
1; `announcementController_001` used its existing ordering index at 100; and
`assetController_001` was empty at every scale, so its plan cannot validate a
rewrite. Direct medians for those selects were roughly 82-86 ms and dominated
by remote round-trip time. The first-ten batch's scale-1
`assetController_003` failure remains a duplicate-key failure on the cloned
unique constraint, not a skipped or relabeled case.

The following ten unoptimized entries (`assetController_007` through
`assetController_016`) were benchmarked at 1/10/100 in
`optimized-scale-workload-2026-11-24T17-50-43-257Z.json`: 25 `SUCCESS`, 3
`FAILED`, 2 `BLOCKED`, and 0 changed SQL candidates. `assetController_008`
returned one row at every scale with 0.033/0.040/0.080 ms server samples;
its plan did not show worthwhile work to remove. The three `assetController_011`
failures are duplicate-key conflicts on the cloned unique constraint. The two
`assetController_012` cases are blocked because the fixture could not clone
`public.laboratory_rooms.laboratory_rooms_department_name_unique`. Other
successful cases are key-based locks/writes or empty-result comparisons, so
they do not establish a safe non-empty rewrite.

The runner normalized 24 supported one-column unique keys at each multi-row
scale and recreated 37 source unique indexes. The remaining clone failure is
`public.inventory_reconciliations.one_active_inventory_reconciliation`:
its partial unique predicate depends on the indexed status value, so fixture
normalization leaves it intact and clone failure blocks seven reconciliation
queries at each of scales 10 and 100. The 23 failed cases remain visible;
warmup DML hit cloned unique constraints and recorded no measured comparison.
The reports also list 35 foreign-key relationships per multi-row scale that
could not be remapped because their referenced relation was outside the loaded
fixture.

Seven candidate files (`authorizationController_007`,
`authorizationController_029`, `reportController_001`,
`reportController_003`, `notificationController_001`, `closureController_002`,
and `reportController_005`) matched non-empty baseline fingerprints at scales
1/10/100. `borrowController_020`, `overdueController_018`, and
`auditController_001` have non-empty matches at larger tested scales but only
empty-result matches at scale 1, so the manifest keeps them partial. There are
now ten SQL files with rewrites and 256 SQL-identical copies.

The `reportController_003` candidate groups requests once by month. Its
one-per-scale server plan samples were lower at every scale (0.129 -> 0.118 ms,
0.182 -> 0.153 ms, 0.250 -> 0.201 ms), while paired direct medians were
practically tied. The `notificationController_001` candidate separates the
page lookup from the unread count to use existing page-order and unread partial
indexes. Its server plan improved at scale 100 (0.208 -> 0.125 ms) but was
slower at scales 1/10 (0.063 -> 0.068 ms and 0.079 -> 0.091 ms). These are
one-off plan samples on at most 100 synthetic rows; direct medians include
remote network and driver overhead. They are limited evidence, not production
speedup proof.

The six existing rewrites were revalidated against their baselines in
`optimized-scale-workload-2026-11-24T18-05-34-051Z.json`: 18/18 cases
`SUCCESS`, with 16 non-empty matching comparisons and two empty-only matches
for `borrowController_020` at scales 10/100.

Four new SQL candidates were compared in
`optimized-scale-workload-2026-11-24T18-26-16-627Z.json`: all 16 cases were
`SUCCESS`, with 14 non-empty matches and two empty-only matches at scale 1.
The rewrites are:

- `closureController_002`: materialize the ordered top 100 reviews before
  joining profile and closure details. Non-empty results matched at all four
  scales. At 1,000 rows, the one-per-case server plan sample improved from
  5.213 to 4.263 ms; five-run direct medians changed from 90.233 to 89.550 ms
  (-0.76%). The plan was slower at scales 1/10/100.
- `overdueController_018`: compute the Manila-local current date once and
  reuse it. Results matched non-empty at scales 10/100/1000. At 1,000 rows,
  the plan sample improved from 3.414 to 2.625 ms; direct medians were nearly
  tied at 89.698 and 89.677 ms. Scale 1 was empty-only and the plan was slower
  at scales 1/10.
- `reportController_005`: select the newest five matching requests before
  aggregating their items. Results matched non-empty at 1/10/100/1000. At
  1,000 rows, the plan sample improved from 3.436 to 1.436 ms; direct medians
  changed from 86.519 to 85.180 ms (-1.55%). The plan was slower at scale 10.
- `auditController_001`: count matching logs separately, use the existing
  created-at index to select page IDs, then fetch the wide audit fields only
  for that page. Results matched non-empty at scales 10/100/1000; scale 1 was
  empty-only. The plan sample improved from 2.361 to 1.504 ms at 1,000 rows.
  A separate 10,000-row run improved 22.724 to 14.034 ms server-side and
  103.943 to 96.766 ms in five-run direct medians (-6.90%).

The direct query medians include about 80 ms of remote round-trip and driver
overhead, so the smaller-scale differences do not establish user-visible
speedups. The server plan figures are one `EXPLAIN ANALYZE` sample per case on
synthetic fixtures up to 10,000 rows; they are useful comparative evidence,
not production speedup proof. The downloadable comparison workbook is
`results/benchmarks/sql-workload/sql-optimization-review-2026-11-25.xlsx`.

For other unchanged SELECTs in the original full report, 232 successful plan
cases had a median server execution time of 0.051 ms and p95 of 0.186 ms. The
maximum was 0.873 ms for `reportController_002`, which returned no rows. Those
observations remain limited to the original 100-row synthetic fixture.

## What remains
The reports describe the database snapshot configured in `.env.sql-benchmark`,
confirmed as dedicated non-production. Workload DML runs only against
temporary tables inside rolled-back transactions; source tables and sequences
remain read-only. The scale fixture still omits triggers, row-level security
policies, and the listed foreign-key relationships. Ten queries now have
candidate rewrites: seven have non-empty synthetic equivalence at every claimed
scale and three have partial validation because at least one scale was
empty-result-only. These results do not prove performance on representative
application data. Do not count unchanged baseline copies as optimizations.
