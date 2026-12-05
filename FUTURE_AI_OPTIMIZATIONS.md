# Future Optimizations: proposed changes to service-engine

Every change proposed during the 2026 modernization (`feature/ai-refactor`) that was **not** made on that branch, because the branch's rule was "no behavior changes". Each item says what to change, why, whether it changes behavior for clients, and how big it is.

**Legend**
- **Impact on clients:** *None* = safe in any release · *Minor* = observable change, release as a noted minor version · *Major* = breaking, needs a major version
- **Effort:** S = under an hour · M = a few hours · L = a day or more
- **IDs** O1–O29 match the bug catalog in `CHANGE_SUMMARY_MODERNIZATION.md` §9.

---

## How to work on this safely (for humans or AI agents)

1. Start the databases: `npm run db:up` (macOS, Linux or Windows; Apple container, Docker or Podman)
2. Before changing anything: `npm run test:dialects` (350 passing) and `npm run test:coverage` (≥90% enforced).
3. For every behavior change:
   - add a test that fails first, on every dialect it affects
   - note it in `CHANGELOG.md` under the matching section
   - say in the commit message whether clients can observe it
4. Keep `src/tests/fixtures/dialect-types.json` and the SQL strings in `database.spec.ts` unchanged unless the change is *meant* to alter generated validators, schemas or SQL. They are the compatibility tripwires.
5. Group changes so each release has one clear impact level.

---

## 1. Bug fixes

Fixed on `feature/ai-refactor` (one commit each, ID in the subject): **O1, O10, O14, O15, O16, O17, O25, O26, O29** (approved breaking changes for v2.0.0), **O2, O3, O4, O5, O6, O7, O8, O9, O11, O12, O13, O18, O19, O20, O21, O24, O27, O28.** O22 was eliminated with the removed soft-delete code. See `CHANGE_SUMMARY_MODERNIZATION.md` §9.2.

Still open:

| ID | Change | Why | Impact | Effort |
|---|---|---|---|---|
| O23 | Map SQLite `date` / `datetime` to strings (ISO 8601) with an option for epoch milliseconds, or detect the stored format during the survey. | ISO strings and `CURRENT_TIMESTAMP` values are rejected; only epoch ms are accepted. | **Minor**: accepted input widens; responses unchanged if data is epoch. | M |
| MySQL booleans | Read `COLUMN_TYPE` in the MySQL survey so `tinyint(1)` can be published as boolean like SQLite (O17). | MySQL `BOOLEAN` columns accept any small integer. | **Major** for MySQL clients (types change). | M |

## 2. Security hardening

| Change | Why | Impact | Effort |
|---|---|---|---|
| **Stop returning raw database errors and SQL in REST 500 responses** (`rest/views.ts` puts `error: err` and the SQL in the body). Return a request id and log the details instead; keep the current behavior behind an opt-in. | Leaks schema, SQL and driver internals to clients. | **Minor** | S |
| **Make the `debug` category optional** (an `ignite()` option, default on to stay compatible; recommend off in production). | `debug` exposes generated SQL and internal objects to any client. | None by default | S |
| **GraphQL query depth and complexity limits** (graphql-armor or a validation rule). | Generated schemas are wide; there are no limits today. | **Minor** if enabled by default | M |
| **Make `csrfPrevention` configurable** (currently off, for apollo-server 2 compatibility). | Relevant once cookie-based auth sits in front of the service. | None by default | S |
| **Make introspection and the landing page configurable** independently of `NODE_ENV`. | Some deployments want introspection in production, others never. | None by default | S |
| **Request rate limiting / body size limits** surfaced as `ignite()` options. | The body parser runs with defaults; there's no throttling. | None by default | S |
| **Review `calculatedFields` / `groupBy` handling**: they are raw SQL from configuration, so document that they must never come from user input. | Configuration-only today, but easy to misuse. | Docs | S |

---

## 3. Performance

Measured results for the modernization are in `CHANGE_SUMMARY_MODERNIZATION.md` §8. These are further opportunities, **not yet measured**.

| Change | Why | Impact | Effort |
|---|---|---|---|
| **Expose a `logLevel` option on `ignite()`** (default unchanged: trace). Guard debug-level payload logging with bunyan's level check. | The logger is created at level 0, so every request writes several JSON lines including the full input. The benchmarks deliberately ran at `fatal`; production deployments pay this cost unless they lower the level themselves. | None by default | S |
| **Replace quadratic reduce + spread patterns** with `Object.fromEntries` or loops: `setup.ts` `mapSchemaResources` (one copy per *column row*), `utils.ts` `genDatabaseResourceValidators`, `reducerValidatorInspector`, `genResourcesMap`, `encodeStructFields`, `routers.ts`, `openapi.ts`. | O(n²) object copying. The `setup.ts` case scales with the total column count and slows startup on large schemas; `encodeStructFields` runs per gRPC response with JSON or geometry. | None | S |
| **Build `genResourcesMap(Resources)` once** instead of inside the per-resource loops in `graphql/index.ts` and `grpc/methods.ts`. | Startup is O(resources²). | None | S |
| **Reuse parsed search components for count queries** instead of re-running the full search pipeline (REST `x-get-count`, GraphQL/gRPC `options.count`). | Count requests parse and validate the query twice; they're the slowest scenario in every benchmark. | None | M |
| **Use synchronous Joi validation** where no async rules exist (`validateAsync` → `validate`). | Every search value is validated via a promise. | None | S |
| **Cache compiled per-resource artifacts** (field lists, type casters) used on every request. | Small per-request savings in the hot path. | None | M |
| **Keyset (cursor) pagination** as an additional context option. | Offset paging degrades on large tables. | None (additive) | M |

---

## 4. Architecture and code quality

| Change | Why | Impact | Effort |
|---|---|---|---|
| **Stop depending on Joi private internals** (`_ids._byKey`, `_invalids`, `_flags`). Keep field metadata (key component, geo type, soft delete, JSON) in a side map built during the survey, and build per-operation validators with public Joi APIs. | The framework's core relies on undocumented Joi internals; a future Joi release could break it. | None if done carefully (the dialect-type fixture guards it) | L |
| **Split `utils.ts`** (~1,250 lines) into focused modules (query parsing, permissions, protobuf encoding, migrations, naming), re-exporting everything from `utils.ts` for deep-import compatibility. | Maintainability. | None | M |
| **Enable `strict` TypeScript module by module**, starting with `database.ts`, `class.ts` and `utils.ts`. | Catches real bugs (several catalogued bugs would have been type errors). | None | M / L |
| **Return rows on create/update for MySQL and Oracle** by re-reading by key (and revisit Oracle `returning`, disabled in 1.9.0). | Non-returning dialects answer 204, so clients must re-read. | **Minor** (204 → 200 with body) | M |
| **Generate the `.proto` from a structured model** instead of string concatenation, and validate it with protobufjs at build/test time. | The `required` bug (F1) and the range-message mismatch (O7) both came from hand-assembled text. | None | M |

---

## 5. Dependencies and platform

| Change | Why | Impact | Effort |
|---|---|---|---|
| **TypeScript 7** (the native compiler) once typescript-eslint supports it. The config already avoids deprecated options. | Much faster builds. | None | S |
| **pino instead of bunyan**, in a major release. Optionally ship a bunyan-compatible adapter for one release. | bunyan is effectively unmaintained; its optional dependencies (mv, moment, dtrace-provider) drag in old packages. | **Major** (`ignite()` returns the logger) | M |
| **sqlite3 6.x** once the oldest supported Linux bases ship glibc ≥ 2.38 (or sqlite3 publishes musl / older-glibc builds). | 6.x prebuilt binaries fail on Debian 12, Ubuntu 22.04, RHEL 9, Amazon Linux 2023; pinned to 5.1.7. | None | S |
| **Database drivers as optional peer dependencies** (`sqlite3`, `pg`, `mysql2`, `tedious`, `oracledb`), like knex itself. | Consumers install only the driver they use; sqlite3 is a native module. | **Major** for apps that relied on sqlite3 transitively | S |
| **Dual CommonJS + ESM build** (or ESM-only in a major). | Lets ESM consumers tree-shake and avoids `require(esm)` for ESM-only dependencies. | None (dual) / **Major** (ESM-only) | M |
| **Remove the `@graphql-tools/utils` advisory** (GHSA-c4qx-w738-7hr3) by moving to the next `@apollo/server` release once it widens its pin. | Last remaining production advisory. | None | S |
| **Replace `wkx`** (last published 2022) with a maintained WKB parser, or have PostGIS return GeoJSON directly (`ST_AsGeoJSON`). | Maintenance; doing it in SQL also removes a per-row JS conversion. | None if output is identical (add a fixture test) | M |
| **Publish an `exports` map** in a major release, explicitly listing supported deep imports. | Today every file under `lib/` is effectively public API. | **Major** | S |

---

## 6. Testing and delivery

| Change | Why | Effort |
|---|---|---|
| ~~CI pipeline~~ **Added** (`.github/workflows/ci.yml`): checks on Linux / Windows / macOS × Node 24 / 26, dialect suite with Docker on Linux. Remaining: Windows can't run the Linux database containers on GitHub runners. | Runs once the branch is pushed. | S |
| **Bring the old-vs-new parity harness into the repo** (`scripts/parity/`) as an optional check against the last published release. | It caught issues the unit tests didn't (the Router constructor, the Apollo 2 mount details, the proto parse failure). | M |
| **Real Redshift test** against Redshift Serverless (manual or nightly). | The Redshift dialect was only exercised on Postgres. | M |
| **Benchmark script in the repo** (`npm run bench`) with stored baselines, so performance regressions are visible. | The measurements in `CHANGE_SUMMARY_MODERNIZATION.md` were run from temporary tooling. | M |
| **Dependabot / Renovate** with the dialect suite as the gate. | The repo drifted four years behind; the stale dependabot branches show automated PRs were opened but never merged. | S |
| **Contract tests for generated artifacts** (snapshot `/schema`, `/proto`, `/openapi` for the seed schema per dialect). | Makes any change to published artifacts explicit in review. | S |

---

## 7. Suggested release plan

| Release | Contents |
|---|---|
| **2.0.0** | The modernization branch as-is. Breaking: Node ≥24, radius search in meters (O1), GraphQL error messages/codes (O10), gRPC status codes (O14), StartupError instead of process.exit (O16), SQLite booleans (O17), soft delete removed (O15), permission-bound publication (O25, O26, O29). |
| **2.0.x** | Performance items in §3 except new options. (The non-breaking bug fixes already ship in 2.0.0.) |
| **2.1.0** | The security options in §2 (defaults unchanged); `logLevel`; O23. |
| **3.0.0** | pino, optional peer drivers, an `exports` map, dropping the deprecated `seperator` aliases if desired, and removing the deprecated soft-delete exports (`SYMBOL_SOFT_DELETE`, `JOI_SOFT_DELETE_FLAG`, `softDeleteFields`). |
