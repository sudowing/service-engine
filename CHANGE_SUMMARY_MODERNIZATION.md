# Change Summary: `feature/ai-refactor`

This branch modernizes `service-engine` (last released as 1.9.1 in Nov 2021) onto a current Node LTS, current TypeScript and maintained dependencies. Every public call signature stays the same, and the REST, GraphQL and gRPC interfaces keep their observable behavior.

| | |
|---|---|
| **Commits** | 48 on top of `develop` (`fb34d55`, the 1.9.1 release): 15 build/modernization commits, 28 bug-fix commits (one per bug, ID in the message), 1 dependency fix, 1 CI, 1 refactor (publication policy), 2 docs |
| **Tests** | 194 without databases; 350 with all six dialects (none pending) |
| **Coverage** | 98.8% lines, 96.0% branches, 98.5% functions (SQLite only); 90% threshold enforced |
| **Dialects verified against real databases** | SQLite, Postgres 17 + PostGIS 3.5, Redshift dialect (on Postgres), MySQL 8.4, SQL Server 2022, Oracle Free 23 |
| **Performance** | REST search: +16% to +40% requests/s, 37–59% less CPU per request (§8) |
| **Bugs catalogued** | 40: 38 fixed (10 during the modernization, 28 in per-bug commits, ten of them approved breaking changes for v2.0.0), O22 eliminated with the code it lived in (O15), 1 open (O23) (§9) |
| **Status** | Not pushed. Version not bumped (CHANGELOG entry is under `[Unreleased]`). |

---

## 1. Compatibility contract

These were treated as fixed and verified after every commit.

| Surface | Status |
|---|---|
| `ignite()`, `initPostProcessing`, `permit`, `genNextMigrationName`, `modularMigration` | Same arguments. `ignite()` still resolves `{ App, logger, apolloServer, AppShortName, grpcService }` |
| Deep imports (`service-engine/lib/**`) | No export removed from any module. Misspelled names kept as deprecated aliases. |
| REST URL patterns, `service` / `debug` categories, 404 checklist, status codes | Unchanged |
| Headers: `x-request-id`, `x-get-sql` / `x-sql`, `x-get-count` / `x-count` | Unchanged |
| Generated SQL (all dialects, incl. PostGIS geo operators) | Byte-identical to 1.9.1 |
| Database type mappings (Joi / GraphQL / proto, every dialect) | Identical to 1.9.1 (pinned by a fixture) |
| GraphQL operations, types, introspected schema | Identical, plus `inputContext.separator` (§5) |
| GraphQL path `/<appShortName>/graphql/`, error shape, GET queries | Kept (§6) |
| gRPC services, rpcs, messages, field numbers | Unchanged. Clients built from the old `.proto` work unchanged. |
| OpenAPI documents | Identical except `\|separator` / `]separator` (§5) |
| Log events (message constants and fields) | Unchanged |
| Permissions, middleware, redacted fields, complex resources, pagination limit | Unchanged |
| Context option `seperator` (misspelled) | Still accepted on every interface (§5) |

**Visible changes for clients:**
- The generated `.proto` uses `optional` instead of `required` (wire-compatible).
- graphql-js 16 words some validation messages differently.
- A GraphQL mutation sent with GET still returns 405, with a JSON error body.
- Debug output shows the parsed context key as `separator`.
- **Breaking (approved): PostGIS radius search now measures meters (O1).** 1.x searched ~1/10 of the requested distance, so results change.
- **Breaking (approved): GraphQL error messages and codes (O10)**, **gRPC status codes (O14)**, and **startup failures reject `ignite()` with a `StartupError` instead of exiting (O16)**, **SQLite booleans are published and returned as booleans (O17)**, **soft delete removed (O15)**, and **permissions: a resource is published only as far as its permissions allow, and nothing reaches it except through them (O25, O26, O29)**. See the README's "Upgrading to 2.0".
- Bug fixes (commits 15–29, §9.2) change responses only where 1.9.1 was wrong: failed writes on non-returning dialects answer 500 instead of a false 204; Oracle complex resources work and return calculated columns as declared; several GraphQL/gRPC searches that used to fail now work. Each is listed in the CHANGELOG.

---

## 2. Commits

| # | Commit | Summary |
|---|---|---|
| 1 | `build: modern toolchain` | Node ≥24 (`.nvmrc` 26), TypeScript 3.8 → 6.0 (`nodenext`, CommonJS output kept), tslint → ESLint, Prettier 3, mocha 12 + tsx, nyc → c8. sqlite3 5.0.2 (cannot build on modern Node) → 5.1.7. |
| 2 | `deps(db): knex 0.20 → 3.3` | knex 3, knex-postgis 0.14. Private `_single.limit` → `.clear("limit")`. Removed the knex warning on every subquery. |
| 3 | `deps(http): koa 3 …` | koa 3, @koa/router 15, `koa-bodyparser` → `@koa/bodyparser`, koa-compress 5, @koa/cors 5, http-status 2. Removed the duplicate `koa-router`. `uuid` → `node:crypto`. Declared two dependencies that were used but never declared. |
| 4 | `deps(graphql): Apollo Server 5 …` | `apollo-server-koa` 2 → `@apollo/server` 5; graphql-modules → graphql-tools; graphql 14 → 16. Small in-house koa adapter plus apollo-server 2 compatibility shims. |
| 5 | `deps(grpc): … emit valid proto3` | @grpc/grpc-js 1.14, proto-loader 0.8. Generated `.proto` uses `optional` instead of `required`. |
| 6 | `deps: joi 18, change-case 5, sqlite3 6 …` (sqlite3 later pinned back to 5.1.7, see below) | Removed unused dependencies (js-yaml, jsonwebtoken v8, http-status-codes, joi-to-swagger). `npm audit fix`. |
| 7 | `refactor(class): rewrite Resource …` | `class.ts` rewrite (§4) plus 18 unit tests. |
| 8 | `test: integration suite …` | `ignite()` end to end over REST, GraphQL and gRPC; per-dialect SQL tests; GraphQL shim tests. |
| 9 | `build: stop bundling dependencies …` | Dropped `bundleDependencies` (tarball 1,721 files / 1.0 MB → 84 files / 110 kB). `prepack` runs the build. |
| 10 | `docs: …` | CHANGELOG, README development notes. |
| 11 | `test: run the integration suite against every supported dialect` | Fixtures, seed and `scripts/test-databases.sh` (Apple `container` or Docker); `npm run test:dialects`. |
| 12 | `test: raise coverage to a 90% enforced threshold` | Type-map fixture for every dialect; tests for the public migration helpers, permissions, protobuf encoding, startup failures; accurate coverage measurement (§7). |
| 13 | `fix: spell the separator context option correctly …` | `separator` canonical, `seperator` still accepted (§5). |
| 14 | `test: keep test database & gRPC ports out of the OS ephemeral range` | Fixed a port-collision flake found while benchmarking. |

**Bug fixes** (one commit per bug, catalog ID in the subject; details in §9):

| # | Commit |
|---|---|
| 15 | `fix(O2): quote calculated-field aliases on Oracle so complex resources work` |
| 16 | `fix(O3): answer 204 (not 404) for successful single-record creates on Oracle` |
| 17 | `fix(O20): stop reporting failed REST creates/updates as 204 success` |
| 18 | `fix(O4): return database failures in GraphQL resolvers as GraphQL errors` |
| 19 | `fix(O5): join GraphQL/gRPC in & not_in arrays with the request separator` |
| 20 | `fix(O6): apply the complex-subquery separator when parsing the subquery` |
| 21 | `fix(O7): make range / not_range search work over gRPC` |
| 22 | `fix(O21): keep underscores in GraphQL/gRPC geo column names` |
| 23 | `fix(O8): start without a migrations key in the knex config` |
| 24 | `fix(O9): report names made only of unsupported characters, don't crash` |
| 25 | `fix(O11): prune Create* resolvers from Mutation, where they live` |
| 26 | `fix(O12): declare serviceAppDataBaseInfo once and expose pageLimit` |
| 27 | `fix(O13): return the debug payload for debug creates/updates on every dialect` |
| 28 | `fix(O18): replace the unreachable Postgres money case label` |
| 29 | `fix(O19): correct the README dialect links` |
| 30 | `docs: changelog entries for the 1.x bug fixes (O2-O21)` |
| 31 | `fix(O1)!: measure PostGIS radius search in meters` (**breaking**, approved) |
| 32 | `fix(O10)!: real GraphQL error messages; server faults use INTERNAL_SERVER_ERROR` (**breaking**, approved) |
| 33 | `fix(O14)!: return meaningful gRPC status codes` (**breaking**, approved) |
| 34 | `docs: README "Upgrading to 2.0" section` |
| 35 | `fix(O16)!: reject ignite() with a StartupError instead of process.exit(1)` (**breaking**, approved) |
| 36 | `fix(O17)!: publish SQLite boolean columns as booleans on every interface` (**breaking**, approved) |
| 37 | `fix(O15)!: remove the unimplemented soft delete; DELETE always removes` (**breaking**, approved) |
| 38 | `fix(O24): never update or delete every row of a table without a primary key` (**critical**) |
| 39 | `fix(O28): publish the Mutation type in GET /schema` |
| 40 | `refactor: one publication policy for every interface` (no behavior change; permission-matrix test) |
| 41 | `fix(O26)!: publish nothing about resources without a permitted operation` (**breaking**, approved) |
| 42 | `fix(O27): let permit().none() keep unsupported names out of the service` |
| 43 | `fix(O25)!: complex resources only reach data their permissions allow` (**breaking**, approved) |
| 44 | `fix(O29)!: views are read-only on every interface unless granted` (**breaking**, approved) |
| 45 | `build: cross-platform test databases and npm scripts (macOS, Linux, Windows)` |
| 46 | `fix(O30): sort modular migration files correctly on Windows` |
| 47 | `fix(deps): pin sqlite3 to 5.1.7; 6.x binaries need glibc 2.38` (regression from commit 6, found by the Linux run) |
| 48 | `ci: checks on Linux, Windows and macOS; dialect suite with Docker` |

Each commit builds and passes its tests at that point in history. Every bug-fix commit adds a test, and each test was confirmed to fail without its fix (except O18 and O19, which change no behavior).

---

## 3. Dependency changes at a glance

| Area | 1.9.1 | This branch |
|---|---|---|
| Node | 14 (documented) | ≥24 (26 LTS for development) |
| TypeScript | 3.8 | 6.0 |
| Query builder | knex 0.20 | knex 3.3 |
| HTTP | koa 2, koa-router + @koa/router 8, koa-bodyparser | koa 3, @koa/router 15, @koa/bodyparser |
| GraphQL | apollo-server-koa 2, graphql-modules 0.7, graphql 14 | @apollo/server 5, @graphql-tools/schema 11, graphql 16 |
| gRPC | @grpc/grpc-js 1.3, proto-loader 0.5 | @grpc/grpc-js 1.14, proto-loader 0.8 |
| Validation | joi 17 | joi 18 |
| Lint / test / coverage | tslint, mocha 7 + ts-node, nyc | ESLint 10, mocha 12 + tsx, c8 |
| Logger | bunyan 1.8 | bunyan 1.8.15 (kept; see §6) |
| SQLite driver | sqlite3 5.0.2 (no longer builds) | sqlite3 5.1.7 (6.x needs glibc ≥ 2.38) |

---

## 4. `class.ts` rewrite

**Before:** `genericResourceCall()` (create/read/update/delete) and `Resource#search()` each carried their own copy of the same pipeline: log call → parse context → reject → validate → build SQL → log SQL → resolve.

**After:**
- **Shared steps:** both paths use two module-level helpers, `reject` and `resolve`, and read as the sequence they implement.
- **Handler construction:** CRUD handlers come from one small factory in the constructor.
- **Subquery context:** the keys stripped in subquery mode are a named constant instead of five `delete` statements.
- **Geo conversion:** PostGIS WKB → GeoJSON is an exported, testable `transformGeoRecords(report, records)`.
- **Context aliases:** `contextParser` normalizes legacy key spellings (§5).

**Unchanged:** the constructor input, every public property, `queryBase`, `contextParser`, `create`/`read`/`update`/`delete`/`search`, `transformRecords`, `generics`, and the `genericResourceCall` signature.

**Behavior changes (internal):**
- `search()` no longer overwrites the caller's `input.payload`.
- Search validation-error logs report the real operation instead of a hard-coded `delete`.

---

## 5. `separator` spelling

`separator` is now canonical everywhere it's documented, and the original `seperator` keeps working wherever a client can send it.

| Interface | Canonical (documented) | Legacy (still accepted) |
|---|---|---|
| REST context | `\|separator=` | `\|seperator=` |
| REST complex-subquery context | `]separator=` | `]seperator=` |
| GraphQL `inputContext` | `separator: String` | `seperator: String @deprecated` (kept so old queries still validate; hidden from standard introspection) |
| gRPC `inputContext` | `optional string separator = 1` | Field number unchanged, so old-proto clients send the same field |
| OpenAPI, README, descriptions | `separator` only | — |
| TypeScript exports | `SEPARATOR`, `PIPE_SEPARATOR`, `COMPLEX_RESOLVER_SEPARATOR`, `getFirstIfSeparated`, `separateByKeyPrefix` | Old names kept as `@deprecated` aliases |

**Implementation:** one helper, `utils.normalizeContextAliases()` (driven by `const.CONTEXT_KEY_ALIASES`), maps legacy keys wherever context enters: `Resource#contextParser`, which covers every interface and subqueries, plus the GraphQL and gRPC count paths. The canonical key wins if both are sent.

**Verified:** a parity run with the old REST spelling and an old gRPC client using the **previously published** `.proto` returned identical data, status codes and errors. Tests cover both spellings on every interface.

---

## 6. Decisions worth reviewing

| Decision | Why | Alternative |
|---|---|---|
| **CommonJS output** | Most compatible for existing `require()` and TypeScript consumers. ESM-only deps load through Node's built-in `require(esm)`, which is the reason for Node ≥24. | Dual or ESM-only package |
| **TypeScript 6, not 7** | typescript-eslint supports TS < 6.1. The config uses no deprecated options. | TS 7 without type-aware linting |
| **Keep bunyan** | `ignite()` returns the logger, and bunyan-only APIs (`logger.level("debug")`, `addStream`) would break under pino. | pino in a future major release |
| **In-house Apollo/koa adapter** | `@as-integrations/koa` is ESM-only (it would load a second copy of `@apollo/server`) and still calls the deprecated `url.parse`. | Official integration via dynamic `import()` |
| **`csrfPrevention: false`** | apollo-server 2 had no CSRF protection and served GET queries to any client. | Turn it on and document it as a breaking change |
| **`formatLegacyError`** | Keeps apollo-server 2's `extensions.exception` mirror, so clients reading either location keep working. | Apollo 5's flat extensions |
| **`.proto`: `required` → `optional`** | proto3 forbids `required`; modern protobuf parsers reject it. Wire format unchanged. | Serve the old (unloadable) text |
| **sqlite3 stays a regular dependency** | Apps may rely on getting it transitively. | Optional peer dependencies for drivers |
| **Fix pre-existing bugs only where 1.9.1 was plainly wrong** | Each fix changes a crash, a failure or a false success into the documented behavior. O1, O10, O14, O15, O16, O17, O25, O26 and O29 change contracts and were fixed as approved breaking changes for v2.0.0. | Fix everything and release as a major version |
| **Debug output uses `separator`** | Debug output is diagnostic and reflects the canonical internal key. | Mirror both keys (one-line change) |

---

## 7. Verification

### 7.1 Black-box parity (old build vs. new build)

A harness boots `ignite()` from the 1.9.1 build and from this branch against the same freshly seeded database, then records about 90 observations per dialect:
- **REST:** all operators, context, headers, CRUD, error paths, 404s, permissions, complex resources, `debug`
- **GraphQL:** queries, mutations, variables, errors, GET, OPTIONS, health route, introspection
- **gRPC:** a client built from the served `.proto`, covering every operation and the error paths
- **PostGIS** (Postgres only): bbox, radius and polygon over REST, GraphQL and gRPC
- **Generated artifacts:** SDL, `.proto`, OpenAPI

| Dialect | Database | Old vs. new result |
|---|---|---|
| SQLite | sqlite3 5.1.7 | Identical apart from the expected differences below |
| Postgres + PostGIS | Postgres 17.5 / PostGIS 3.5 | Identical apart from the expected differences below |
| Redshift dialect | Postgres 17.5 (no local Redshift) | Identical apart from the expected differences below |
| MySQL | MySQL 8.4 | Identical apart from the expected differences below |
| SQL Server | SQL Server 2022 | Identical apart from the expected differences below¹ |
| Oracle | Oracle Free 23 | Identical apart from the expected differences below |

These results are from the modernization commits (1–14). After the bug-fix commits (15–30) the harness was rerun on every dialect; every new difference traced to an intended fix (O2, O3, O4, O13).

**Expected differences (commits 1–14):**
- `.proto` labels (`required` → `optional`)
- graphql-js 16 validation-message wording
- the GET-mutation error body
- the `separator` documentation changes

¹ The 1.9.1 build **cannot load its SQL Server driver on Node 26** (bug F4). The old side of this comparison ran with a small `SlowBuffer` shim.

The harness also compiled every query type through both builds for all six dialects, including PostGIS: the SQL was **byte-identical**. The type-mapping fixture (every database type → Joi / GraphQL / proto) was generated from both builds: identical.

### 7.2 In-repo tests

| Suite | Covers | Needs databases |
|---|---|---|
| `integration.spec.ts` | `ignite()` end to end over REST, GraphQL and gRPC, per dialect; PostGIS on Postgres; both separator spellings; regression tests for the bug fixes | SQLite always; others via `SE_TEST_DIALECTS` |
| `database.spec.ts` | Compiled SQL per dialect incl. PostGIS (expected strings are 1.9.1 output) | No |
| `dialects.spec.ts` | Every database type mapping, for every dialect | No |
| `class.spec.ts` | Every `Resource` operation, errors and their log events, limits, subqueries, middleware, WKB → GeoJSON | No |
| `graphql.spec.ts` | `formatLegacyError` and the koa mount | No |
| `utils.spec.ts` | Query parsing, permissions, migration helpers, protobuf encoding, separator aliases | No |
| `setup.spec.ts` | Startup failures and public re-exports | No |
| `validation.spec.ts` | Exported Joi validators | No |

To run against every dialect:

```sh
npm run db:up            # Apple container, Docker or Podman; macOS, Linux, Windows
npm run test:dialects
```

### 7.3 Coverage

| | Lines | Branches | Functions |
|---|---:|---:|---:|
| 1.9.1 (as measured at the start) | 76.6%* | — | — |
| This branch, SQLite only | **98.1%** | **94.0%** | **98.9%** |
| This branch, all six dialects | 98.3% | 94.9% | 99.5% |

\* after the first integration suite was added; the original spec files were placeholders.

**Enforcement:** `npm run test:coverage` fails below 90% on lines, statements, functions or branches. This was verified: a 99% line threshold makes the run exit 1.

**How it's measured:**
- Coverage runs against tsc-compiled tests mapped back to `src/`. tsx compiles every `export const` into a getter function, which inflated the "uncovered functions" count.
- `src/interfaces.ts` is excluded because it contains only types.

---

## 8. Performance (measured)

**Method:**
- The 1.9.1 build and this branch ran the same scenarios, at the same time of day, on the same seeded data (1,000 users, 5,000 posts), alternating build order across 2 rounds per dialect.
- Each scenario: 2 s warm-up, then 6 s measured, 50 concurrent connections (`autocannon` for HTTP; a constant protobufjs client for gRPC).
- Server CPU and memory were measured in the server process only. Logging was set to `fatal` in both builds, so stdout cost isn't measured.
- Figures are medians across rounds.

**Hardware:** Apple M6, 12 cores, 24 GB RAM, macOS 27.2.1, Node 26.13.1.

**Caveats:**
- The load generator runs on the same machine, so absolute requests/s are capped by the client. **CPU per request** is the most reliable comparison.
- ¹ Postgres/PostGIS and SQL Server only publish amd64 images and ran emulated, which slows the database and understates gains in database-bound scenarios.
- ² Redshift was exercised on Postgres; these numbers say nothing about real Redshift.
- ³ SQLite figures come from an earlier complete run (3 rounds × 8 s, before commits 13–14, which don't touch these paths; filtering on `score` rather than `id`). The rerun for this table hit a database-pool timeout under load in round 2. A follow-up stress test of the new build (≈120,000 gRPC calls and ≈60,000 REST requests concurrently, 20 s) had zero errors and no connection leak, so the failure was environmental: the emulated SQL Server and PostGIS containers were competing for CPU.
- These are local measurements, not a production load test. Expect the same direction on real hardware, not necessarily the same magnitudes.

**Throughput (requests/s), change old → new**

| Scenario | SQLite³ | Postgres+PostGIS¹ | Redshift² | MySQL | SQL Server¹ | Oracle |
|---|---:|---:|---:|---:|---:|---:|
| healthz (koa stack only) | +1% | +1% | +6% | +1% | −2% | +1% |
| REST debug search (validate + build SQL, no DB) | +26% | +22% | +25% | +22% | +21% | +23% |
| REST search, 25 rows | +32% | +34% | +37% | +38% | +40% | +18% |
| REST search + x-get-count | +18% | +31% | +30% | +27% | +39% | +16% |
| REST read record | +2% | +9% | +6% | +4% | +17% | +0% |
| GraphQL search, 25 rows | +23% | +11% | +5% | +25% | +21% | +13% |
| gRPC SearchUsers, 25 rows | +0% | +3% | +3% | +4% | +22% | −0% |

**Server CPU time per request, change old → new (negative = cheaper)**

| Scenario | SQLite³ | Postgres+PostGIS¹ | Redshift² | MySQL | SQL Server¹ | Oracle |
|---|---:|---:|---:|---:|---:|---:|
| healthz (koa stack only) | −12% | −13% | −16% | −13% | −11% | −12% |
| REST debug search (validate + build SQL, no DB) | −29% | −28% | −30% | −28% | −28% | −28% |
| REST search, 25 rows | −49% | −57% | −59% | −58% | −47% | −41% |
| REST search + x-get-count | −43% | −51% | −52% | −49% | −43% | −37% |
| REST read record | −8% | −15% | −13% | −14% | −12% | −3% |
| GraphQL search, 25 rows | −28% | −32% | −28% | −39% | −28% | −27% |
| gRPC SearchUsers, 25 rows | −3% | −5% | −4% | −5% | −14% | −2% |

**p99 latency (ms), old → new**

| Scenario | SQLite³ | Postgres+PostGIS¹ | Redshift² | MySQL | SQL Server¹ | Oracle |
|---|---:|---:|---:|---:|---:|---:|
| healthz (koa stack only) | 1 → 1 | 1 → 1 | 1 → 1 | 1 → 1 | 1 → 1 | 1 → 1 |
| REST debug search (validate + build SQL, no DB) | 2 → 2 | 3 → 2 | 3 → 2 | 3 → 2 | 2 → 2 | 3 → 2 |
| REST search, 25 rows | 6 → 4 | 9 → 5 | 9 → 5 | 6 → 3 | 10 → 6 | 11 → 8 |
| REST search + x-get-count | 9 → 6 | 15 → 8 | 13 → 7 | 9 → 6 | 15 → 11 | 16 → 13 |
| REST read record | 3 → 2 | 5 → 3 | 4 → 3 | 3 → 3 | 7 → 5 | 6 → 5 |
| GraphQL search, 25 rows | 10 → 9 | 11 → 9 | 11 → 9 | 11 → 7 | 14 → 12 | 15 → 13 |
| gRPC SearchUsers, 25 rows | 8 → 8 | 7 → 7 | 7 → 7 | 6 → 6 | 10 → 8 | 11 → 11 |

**Peak server RSS under load (MB), old → new**

| Scenario | SQLite³ | Postgres+PostGIS¹ | Redshift² | MySQL | SQL Server¹ | Oracle |
|---|---:|---:|---:|---:|---:|---:|
| healthz (koa stack only) | 260 → 182 | 268 → 183 | 237 → 183 | 244 → 183 | 404 → 212 | 250 → 190 |
| REST debug search (validate + build SQL, no DB) | 252 → 199 | 296 → 200 | 284 → 198 | 300 → 201 | 470 → 222 | 275 → 207 |
| REST search, 25 rows | 295 → 200 | 278 → 203 | 261 → 201 | 284 → 212 | 397 → 356 | 289 → 215 |
| REST search + x-get-count | 235 → 195 | 239 → 199 | 228 → 197 | 249 → 214 | 371 → 353 | 242 → 214 |
| REST read record | 236 → 196 | 244 → 200 | 233 → 198 | 257 → 214 | 391 → 353 | 244 → 214 |
| GraphQL search, 25 rows | 302 → 220 | 344 → 214 | 350 → 215 | 371 → 228 | 415 → 278 | 271 → 222 |
| gRPC SearchUsers, 25 rows | 326 → 218 | 369 → 220 | 371 → 222 | 381 → 232 | 432 → 373 | 279 → 223 |

**Startup and idle memory, old → new**

| | SQLite³ | Postgres+PostGIS¹ | Redshift² | MySQL | SQL Server¹ | Oracle |
|---|---:|---:|---:|---:|---:|---:|
| `ignite()` (ms) | 25 → 28 | 108 → 118 | 60 → 63 | 37 → 43 | 157 → 62 | 1386 → 838 |
| idle RSS (MB) | 133 → 133 | 134 → 146 | 134 → 135 | 136 → 137 | 284 → 184 | 144 → 148 |
| idle heap (MB) | 26 → 28 | 31 → 32 | 30 → 30 | 33 → 33 | 32 → 40 | 33 → 34 |

<details><summary>Absolute throughput (requests/s, median), old → new</summary>

| Scenario | SQLite³ | Postgres+PostGIS¹ | Redshift² | MySQL | SQL Server¹ | Oracle |
|---|---:|---:|---:|---:|---:|---:|
| healthz (koa stack only) | 92,880 → 93,928 | 74,613 → 75,083 | 71,820 → 75,867 | 74,757 → 75,232 | 73,445 → 72,169 | 74,619 → 75,045 |
| REST debug search (validate + build SQL, no DB) | 36,304 → 45,792 | 32,702 → 39,845 | 32,367 → 40,360 | 33,324 → 40,651 | 33,283 → 40,432 | 32,774 → 40,320 |
| REST search, 25 rows | 11,049 → 14,569 | 8,846 → 11,897 | 8,830 → 12,139 | 12,292 → 16,954 | 7,741 → 10,853 | 6,096 → 7,211 |
| REST search + x-get-count | 7,338 → 8,635 | 5,830 → 7,636 | 6,035 → 7,874 | 7,866 → 9,983 | 4,558 → 6,354 | 4,167 → 4,853 |
| REST read record | 22,640 → 23,128 | 16,121 → 17,627 | 16,911 → 17,859 | 20,132 → 20,884 | 11,569 → 13,533 | 12,006 → 12,014 |
| GraphQL search, 25 rows | 7,053 → 8,674 | 6,681 → 7,426 | 6,915 → 7,234 | 7,032 → 8,805 | 5,501 → 6,643 | 4,509 → 5,090 |
| gRPC SearchUsers, 25 rows | 11,676 → 11,687 | 11,814 → 12,189 | 11,581 → 11,907 | 14,385 → 14,903 | 8,352 → 10,153 | 6,571 → 6,566 |

</details>

**What changed, and why:**
- **REST search is the biggest win** (+16% to +40% requests/s, 37–59% less CPU per request, p99 roughly halved on most dialects). It comes from knex 3's query compilation, koa 3 / @koa/router 15, `@koa/bodyparser`, and the `Resource` rewrite, which no longer re-normalizes and copies payloads.
- **Query building alone** (`debug`, no database) is 21–26% faster on every dialect, which isolates the framework-side improvement.
- **GraphQL** improved 5–25% (Apollo 5 / graphql 16).
- **gRPC** barely changed, because its cost is dominated by protobuf encoding.
- **Peak memory under load dropped** in every scenario on every dialect: typically 25–40%, and 5–10% for SQL Server's REST scenarios.
- **Startup:** slightly slower on most dialects (+3–10 ms) because the modern libraries are larger, but faster on SQL Server (157 → 62 ms) and Oracle (1,386 → 838 ms). On SQL Server, the new `tedious` driver also cut idle memory from 284 to 184 MB.

---

## 9. Bug catalog

Severity: **High** = wrong results, silent failure, or a feature unusable; **Medium** = errors or crashes in reachable paths; **Low** = cosmetic, diagnostic or edge case.

Every bug in §9.2 was present in the 1.9.1 release. "Fixed" bugs each have their own commit with the ID in the subject, a regression test, and a CHANGELOG entry.

### 9.1 Fixed during the modernization (commits 1–14)

| ID | Bug | Area | Severity | How found |
|---|---|---|---|---|
| F1 | Generated `.proto` used `required` labels, which proto3 forbids; modern protobufjs and `protoc` reject the file | gRPC | High | Upgrading proto-loader |
| F2 | `@koa/cors` and `koa-bodyparser` were imported but never declared (resolved only through apollo-server-koa) | Packaging | Medium | Code review |
| F3 | `bundleDependencies` shipped knex's whole dependency tree inside the tarball (1,721 files / 1.0 MB) | Packaging | Medium | `npm pack` inspection |
| F4 | 1.9.1 cannot load its SQL Server driver on Node 26 (`mssql@6` chain uses the removed `buffer.SlowBuffer`) | SQL Server | High | Multi-dialect parity run |
| F5 | Search validation-error logs reported the operation as `delete` | Observability | Low | Code review |
| F6 | knex logged "A valid integer must be provided to limit" on every subquery | Logging | Low | Parity run output |
| F7 | `seperator` misspelled in the API; its description claimed the default was a pipe (it's a comma) | API / docs | Low | Your report |
| F8 | `ctx.throw(message, status)` used the deprecated argument order | HTTP | Low | Upgrade warnings |
| F9 | `url.parse()` on every REST request (DEP0169 deprecation) | HTTP | Low | Upgrade warnings |
| F10 | `Resource#search` overwrote the caller's `input.payload` | Library API | Low | `class.ts` rewrite |

### 9.2 Found in 1.9.1 during review and multi-dialect testing

**Fixed (commits 15–29, 31–33, 35–39, 41–44 and 46):**

| ID | Bug | Affects | Severity | Fix | Client-visible change |
|---|---|---|---|---|---|
| O24 | **Tables without a primary key: REST `PUT` / `DELETE` on `/record` updated or deleted every row** (`delete from <table>`, no `WHERE`). GraphQL, gRPC and OpenAPI already hid these operations. Found in the permission review. | REST, all dialects | **Critical** | `/record` routes answer 404 for keyless resources; query builders refuse unconditioned update/delete | Those requests answer 404 instead of rewriting/deleting the table |
| O25 | **Complex resources bypassed permissions**: they searched a subresource set to `none`, and their create/read/update/delete acted on the top resource's table directly. | All interfaces | High | Complex resources publish search only, and only when the subresource is readable, unless granted by their own name; startup warns about held-back ones | **Breaking (approved):** complex Create (etc.) removed; complex over a hidden subresource needs an explicit grant |
| O26 | **`.none()` resources were still described everywhere**: GraphQL types, proto messages, `/resources`, `/db_resources`, `/db_resources/raw`. | All interfaces | Medium | Unpublished resources emit nothing (except search input types when a published complex resource uses them) | **Breaking (approved):** codegen loses types of uncallable resources |
| O29 | **Views: OpenAPI hid writes; REST, GraphQL and gRPC offered them** (DB errors on read-only views, incl. PostGIS catalog views). | All interfaces | Low | Views read-only unless granted explicitly | **Breaking (approved):** Create etc. removed from views without a grant |
| O15 | **Soft delete was never implemented** beyond a server-wide env switch flipping a hard-coded `active` column (500 on tables without it, rows stayed visible, count `null`). | All | Medium | Removed: DELETE always removes; `ENABLE_HARD_DELETE=false` refuses to start with instructions; README recipe using permissions + update | **Breaking (approved):** env var no longer supported |
| O27 | `.none()` didn't keep unsupported names out (startup still failed), despite the README. | All | Low | Unpublished resources skip the name check | Such services start |
| O28 | `GET /schema` omitted the `Mutation` type. | GraphQL | Low | Publishes the complete SDL | Additive |
| O30 | **`modularMigration` on Windows sorted every SQL file into "down"** (`/up/` check vs `\` separators): up ran nothing, down also ran the up scripts. | Migrations, Windows | Medium | Accept either separator | Windows migrations work |
| O1 | **Geo radius search covered ~1/10 of the requested distance** (`DD_BASE = 1113200` meters/degree instead of ~111,320; latitude ignored). From (-77.03, 38.89), points 1.0 km and 1.8 km away were not found within 5 km. | PostGIS | **High** | `ST_DWithin` on `geography` (meters, exact on the spheroid) behind an index-friendly bounding-box prefilter; other SRIDs transformed to 4326; SRID 0 uses native units. Verified against PostGIS ground truth and the GiST index. | **Breaking (approved):** results change; callers that compensated with larger radii must pass the real distance |
| O20 | **Failed REST creates/updates reported as success.** On non-returning dialects a database error set 500, then the "non-returning → 204" branch overwrote it; e.g. a duplicate key answered 204 and nothing was written. | REST on sqlite3, mysql, oracledb, redshift | **High** | 204 only when the database call succeeded | Failed writes answer 500 instead of 204 |
| O2 | **Complex resources failed on Oracle** (`ORA-00904`) when filtering/ordering on a calculated field: aliases were emitted unquoted (`as n`) and Oracle upper-cased them. | Oracle | High | Alias bound as an identifier on oracledb only (other dialects' SQL unchanged) | Those queries work; calculated columns are returned as declared (`n`, previously `N`) |
| O10 | **GraphQL error messages were constant names** (`"HTTP_STATUS.BAD_REQUEST"`, `"cnst.INTERNAL_SERVER_ERROR"`) and server faults were labelled `BAD_USER_INPUT`. | GraphQL | Low | `"Bad request: <errorType>"` / `"Internal server error"`; server faults use `INTERNAL_SERVER_ERROR`. `detail`, `reqId`, `exception`, HTTP 200 unchanged. | **Breaking (approved):** message text, and the code for server faults |
| O14 | **gRPC errors were always status `UNKNOWN`.** | gRPC | Low | `INVALID_ARGUMENT` / `NOT_FOUND` / `INTERNAL`; `details` JSON byte-identical to 1.9.1 | **Breaking (approved):** status codes |
| O16 | **The library called `process.exit(1)` on startup failures**, so host applications couldn't handle them; a gRPC bind failure exited after `ignite()` had already resolved. | All | Low (design) | `ignite()` rejects with an exported `StartupError` (`code`, `detail`) and resolves only once the gRPC port is bound; fatal log unchanged | **Breaking (approved):** unhandled, the process still exits 1 (verified); handled, callers can recover |
| O17 | **SQLite booleans were typed as numbers**: `true`/`false` rejected, while any number (`2`, `-3.5`) was accepted and stored in a boolean column. | SQLite | Medium | Published as boolean everywhere (OpenAPI `boolean`, GraphQL `Boolean`, proto `bool`); REST also accepts `1`/`0`/`"1"`/`"0"` unpublished; other values rejected; responses `true`/`false` | **Breaking (approved):** types and response values change; gRPC wire-compatible with the old `uint32` |
| O7 | **Range search over gRPC never worked**: the proto sends `[min, max]`, the parser read `.min`/`.max`. | gRPC | Medium | Parser accepts either form | Range / not_range return matching rows |
| O3 | **Single-record REST create answered 404 on Oracle** although the row was inserted. | Oracle | Medium | 204 check before the empty-output 404 | 404 → 204 |
| O4 | **Database errors in GraphQL resolvers answered HTTP 500** "Converting circular structure to JSON" (live knex query in the error detail). | GraphQL, all dialects | Medium | Query object removed before the error is built; error logged | Proper GraphQL error (same message/code/extensions) |
| O5 | **`in` / `not_in` over GraphQL & gRPC broke with a custom separator** (arrays always joined with `,`). | GraphQL, gRPC | Medium | Join with the request separator | Those searches work |
| O8 | **Startup crash when the knex config has no `migrations` key.** | All dialects | Medium | Optional chaining with the existing default | `ignite()` starts |
| O21 | **GraphQL/gRPC geo search failed on columns with `_` in the name** (`radius_home_pt` → field `home,pt`). Found while fixing O5/O7. | PostGIS via GraphQL, gRPC | Medium | Column parts rejoined with `_` | Those searches work |
| O6 | **The complex-subquery separator (`]separator`) had no effect** (removed before the subquery was parsed). | REST complex resources | Low | Separator kept for parsing | Takes effect |
| O9 | **Names made only of unsupported characters crashed startup** with a TypeError. | All dialects | Low | Zero legal-character runs also flagged (rule otherwise unchanged) | Documented startup error instead |
| O13 | **`debug` create/update answered 204 with no body** on non-returning dialects. | REST `debug` | Low | 204 rule applies to `service` only | Debug payload returned (200) |
| O12 | **`serviceAppDataBaseInfo` declared twice** in the SDL; `pageLimit` returned but not declared. | GraphQL | Low | Duplicate removed, `pageLimit` added | Additive |
| O11 | `Create*` resolvers pruned from `Query` instead of `Mutation`. | GraphQL | Low | Pruned from `Mutation` | None |
| O18 | Unreachable `case "money \|\| bigint in js"` label. | Postgres | Low | `case "money"` | None |
| O19 | README dialect links swapped / stale; Oracle data-types link broken; "three" engines. | Docs | Low | Rewritten | Docs |

**Eliminated:** **O22**: the soft-delete count read a column named `count` (SQLite/MySQL call it `count(*)`), so it reported `null` and always ran the update. The code path was removed with O15.

**Left open** (proposed in `FUTURE_AI_OPTIMIZATIONS.md`):

| ID | Bug | Affects | Severity | Why not fixed here |
|---|---|---|---|---|
| O23 | SQLite `date` / `datetime` columns are typed as numbers: ISO strings (and SQLite's own `CURRENT_TIMESTAMP` format) are rejected; only epoch milliseconds are accepted. | SQLite | Medium | The right mapping depends on how existing data was written (text vs epoch); needs a decision. |

## 10. Known gaps and follow-ups

- **Remaining audit advisory:** GHSA-c4qx-w738-7hr3 in `@graphql-tools/utils`, pinned below the patched version by `@apollo/server` 5.5.2. Apollo doesn't call the affected function, and it clears when Apollo widens its range. Dev-only moderates come from the latest mocha/c8.
- **Versioning:** the API is compatible, but the minimum Node version went up. Suggest releasing as **2.0.0**.
- **change-case 5** keeps accented characters in a non-ASCII `appShortName` or migration name.
- **No real Redshift was tested;** its dialect ran on Postgres.
- **Proposed next steps** are collected in `FUTURE_AI_OPTIMIZATIONS.md`.

---

## 11. Process notes

- **Commit author:** `Joe Wingard <open-source@joewingard.com>` (matching repo history), passed per command because no git identity is configured on this machine. Commits carry a `Co-Authored-By: Claude` trailer.
- **One commit message rewritten:** commit 2's message originally claimed `bundledDependencies` was dropped, but the `npm pkg delete` had silently done nothing. The removal was done in commit 9, and commit 2's message was corrected on this local, unpushed branch. Every commit's code is unchanged.
- **Container runtime:** Apple's `container` CLI was installed with Homebrew (no `sudo`) to run the databases. The four database containers are still running; stop them with `npm run db:down`, and stop the runtime with `container system stop`.
- **Benchmark and parity tooling** (the harness, the SQL-compilation comparison, the benchmark driver) lives in a temporary scratch directory, not in the repo. The durable parts became the in-repo test suites above.
