# Changelog
All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.0.0] - 2026-12-04

Modernization release. Public call signatures are unchanged: `ignite`,
`initPostProcessing`, `permit`, `genNextMigrationName` and
`modularMigration` accept the same arguments and `ignite()` still resolves
`{ App, logger, apolloServer, AppShortName, grpcService }`. REST URL
patterns, GraphQL operations/types, gRPC services/messages, the `debug`
category, request ids and log events are unchanged.

### Changed
- Requires Node.js `>=24` (active LTS). Output remains CommonJS.
- TypeScript 6; ESLint (flat config) replaces tslint; Prettier 3; mocha 12 +
  tsx; c8 replaces nyc.
- knex 0.20 -> 3, knex-postgis 0.14. Generated SQL is identical for every
  supported dialect.
- koa 3, @koa/router 15, @koa/bodyparser (replaces koa-bodyparser),
  koa-compress 5, @koa/cors 5.
- apollo-server-koa 2 -> @apollo/server 5; @graphql-modules/core ->
  @graphql-tools/schema; graphql 14 -> 16; graphql-type-json ->
  graphql-scalars. `apolloServer` is now an `@apollo/server` instance (it
  still has `graphqlPath`).
- @grpc/grpc-js 1.14, @grpc/proto-loader 0.8; joi 18; change-case 5;
  sqlite3 5.1.7 (6.x prebuilt binaries need glibc >= 2.38: they fail to
  load on Debian 12, Ubuntu 22.04, RHEL 9 and Amazon Linux 2023).
- The generated `.proto` uses `optional` where it used `required`. proto3
  does not allow `required`, and protobufjs 7 / protoc reject it. Field
  numbers and the wire format are unchanged; clients built from the
  previous proto keep working.
- `Resource` (`class.ts`) rewritten. Same public surface; `search()` no
  longer replaces the caller's `input.payload`.
- `uuid` replaced by `node:crypto` `randomUUID`.
- The `separator` context option is now spelled correctly everywhere it is
  documented: REST `|separator` / `]separator`, GraphQL
  `inputContext.separator`, gRPC `inputContext.separator` (field 1), OpenAPI
  and the README. The original `seperator` spelling is still accepted on
  every interface (GraphQL keeps it as a `@deprecated` input field; gRPC
  clients built from the old proto send the same field number). Debug
  output shows the parsed context under `separator`. Exports keep their old
  names as deprecated aliases (`SEPERATOR`, `PIPE_SEPERATOR`,
  `COMPLEX_RESOLVER_SEPERATOR`, `getFirstIfSeperated`, `seperateByKeyPrefix`).

### Breaking
- **O1** PostGIS radius search (`field.geo_radius=long,lat,meters`, GraphQL
  / gRPC `radius_<field>`) now measures **meters**. 1.x converted meters to
  degrees with a constant 10x too large (`DD_BASE = 1113200`) and ignored
  latitude, so it searched roughly 1/10 of the requested distance. Results
  change: callers that compensated by passing larger radii must pass the
  real distance. SRID 4326 columns use `ST_DWithin` on `geography` behind a
  bounding-box prefilter that uses the column's geometry index; other SRIDs
  are transformed to 4326; SRID 0 columns use native units.
  `metersToDecimalDegrees` and `DD_BASE` remain exported but are deprecated.

- **O10** GraphQL errors raised by service resolvers have real messages,
  and database / server faults use code `INTERNAL_SERVER_ERROR`.
  `extensions.detail`, `reqId`, the `exception` mirror and the HTTP status
  (200) are unchanged.

  | | 1.x | 2.0 |
  |---|---|---|
  | invalid request: `message` | `"HTTP_STATUS.BAD_REQUEST"` | `"Bad request: <errorType>"`, e.g. `"Bad request: validation_error"` |
  | invalid request: `extensions.code` | `BAD_USER_INPUT` | `BAD_USER_INPUT` |
  | database / server fault: `message` | `"cnst.INTERNAL_SERVER_ERROR"` | `"Internal server error"` |
  | database / server fault: `extensions.code` | `BAD_USER_INPUT` | `INTERNAL_SERVER_ERROR` |

- **O14** gRPC errors carry meaningful status codes instead of always
  `UNKNOWN` (2). The `details` JSON (`message`, `reqId`, `detail`) is
  byte-identical to 1.x; only clients branching on `UNKNOWN` are affected.

  | situation | 1.x | 2.0 |
  |---|---|---|
  | invalid request (validation / context errors) | `UNKNOWN` (2) | `INVALID_ARGUMENT` (3) |
  | `Read*` with no matching record | `UNKNOWN` (2) | `NOT_FOUND` (5) |
  | database / server fault | `UNKNOWN` (2) | `INTERNAL` (13) |

- **O16** Startup failures reject `ignite()` with an exported `StartupError`
  (`code`: `UNSUPPORTED_CHARACTER_IN_DB`, `BAD_CONFIG_COMPLEX_RESOURCE` or
  `BAD_GRPC_BIND`; `detail`) instead of calling `process.exit(1)`. The
  fatal `startup_failed` log event is unchanged. An unguarded
  `await ignite()` still ends the process with exit code 1 (unhandled
  rejection), now with a stack trace on stderr; callers that catch can
  handle the failure. `ignite()` now resolves once the gRPC port is bound,
  so a bind failure rejects it instead of exiting the process afterwards.

- **O17** SQLite `boolean` columns are booleans on every interface. 1.x
  typed them as numbers (GraphQL `Float`, proto `uint32`), rejected
  `true` / `false`, and accepted and stored any number (`2`, `-3.5`).

  | | 1.x | 2.0 |
  |---|---|---|
  | published type | number (`Float` / `uint32`) | boolean (OpenAPI `boolean`, GraphQL `Boolean`, proto `bool`) |
  | accepted input | any number | `true` / `false`; REST also accepts `1`, `0`, `"1"`, `"0"` (undocumented) |
  | other values (`2`, `-3.5`, `"yes"`) | stored | rejected (`400` / validation error) |
  | responses | `1` / `0` | `true` / `false` |

  gRPC `bool` shares `uint32`'s wire encoding, so clients built from the
  1.x `.proto` keep sending and reading `1` / `0`. GraphQL accepts only
  `Boolean`. MySQL and Oracle booleans are unchanged (still numeric).

- **O15** Soft delete (`ENABLE_HARD_DELETE=false`) was removed. It was
  undocumented, applied to every resource, flipped a hard-coded `active`
  column (deletes on tables without one failed with a 500) and reported
  `{"count": null}` on most dialects. `DELETE` now always removes records.
  Setting `ENABLE_HARD_DELETE` to a false value makes `ignite()` reject with
  `StartupError` code `SOFT_DELETE_REMOVED`, so no deployment silently
  switches from flagging to permanent deletion. The README's Soft Delete
  section shows how to keep records with existing features (permissions
  without delete + an update that flags the record). `SYMBOL_SOFT_DELETE`,
  `JOI_SOFT_DELETE_FLAG` and `softDeleteFields` remain as deprecated no-ops.

- **O26** A resource is published only as far as its permissions allow. A
  resource with no permitted operation (e.g. `permit().none()`, or system
  `none` without an override) no longer appears anywhere: GraphQL types
  and inputs, proto messages, OpenAPI, `/resources`, `/db_resources` and
  `/db_resources/raw`. 1.x hid its operations but still described its
  columns. If such a resource is the subresource of a published complex
  resource, only its search input types are published (the complex
  resource's subquery argument uses them). Generated client code loses
  types for resources that had no usable operation.

- **O25** Complex resources (`top:sub`) can no longer reach data their
  resources' permissions don't allow. They publish only search (their
  create / read / update / delete acted directly on the top resource's
  table, bypassing its permissions), and search is published only when the
  subresource is readable, unless the complex resource has its own
  permission entry (an explicit decision, e.g. aggregates over a hidden
  table). Startup logs a warning naming each complex resource held back
  by this rule and the permission that would publish it.

- **O29** Views and materialized views are read-only on every interface
  unless they have their own permission entry. 1.x omitted their writes
  from OpenAPI only; REST, GraphQL and gRPC still offered create (and, for
  keyed views, update / delete), which failed with database errors on
  read-only views, including PostGIS's own `geometry_columns` /
  `geography_columns`. Updatable views (e.g. in Postgres) can be granted
  writes explicitly.

### Fixed
Bugs present in 1.9.1 (IDs match the bug catalog in the modernization notes).
- **O24 (critical, data loss)** On tables without a primary key, REST
  `PUT` and `DELETE` on `/:resource/record` updated or deleted **every row**
  (the generated SQL had no `WHERE`). Those routes now answer the 404
  checklist, as GraphQL, gRPC and OpenAPI already omitted these operations,
  and the query builders refuse any update or delete without key
  conditions.
- **O27** A database name GraphQL cannot represent stopped startup even
  when its resource was set to `permit().none()`, although the README
  documented `.none()` as the way to keep such a resource out. Resources
  with no permitted operation (and not used by a complex resource) are no
  longer checked; they are never published.
- **O30** `modularMigration` sorted every SQL file into "down" on Windows
  (it looked for `/up/` in paths built with `\` separators), so `up` ran
  nothing and `down` also ran the up scripts.
- **O28** `GET /schema` published the GraphQL SDL without the `Mutation`
  type. It now publishes the complete SDL the server uses.
- **O20** REST create/update on dialects that don't return rows (sqlite3,
  mysql, oracledb, redshift) answered `204` even when the database rejected
  the write (e.g. a duplicate key). They now answer `500`.
- **O2** Complex resources on Oracle failed (`ORA-00904`) when filtering or
  ordering on a calculated field, and returned calculated columns
  upper-cased (`N`) otherwise. Calculated columns are now quoted on Oracle
  and returned as declared (`n`).
- **O3** Single-record REST creates on Oracle answered `404` although the
  row was inserted. They now answer `204` like the other non-returning
  dialects.
- **O4** Database errors inside GraphQL resolvers answered HTTP `500`
  "Converting circular structure to JSON". They now return the intended
  GraphQL error (same message, code and extensions) and are logged.
- **O5** GraphQL/gRPC `in` / `not_in` searches failed with a custom
  `separator`.
- **O6** The complex-subquery `]separator` (`]seperator`) had no effect.
- **O7** `range` / `not_range` searches over gRPC never matched rows.
- **O21** GraphQL/gRPC geo searches failed on columns whose names contain
  `_` (e.g. `radius_home_pt`).
- **O8** `ignite()` crashed when the knex config had no `migrations` key.
- **O9** A schema/table/column name made only of unsupported characters
  crashed startup instead of producing the documented error.
- **O12** The GraphQL SDL declared `serviceAppDataBaseInfo` twice;
  `db_info.pageLimit` is now queryable.
- **O13** `debug` create/update answered `204` with no body on
  non-returning dialects; they now return the debug payload.
- **O11**, **O18** internal cleanups with no client-visible effect;
  **O19** README dialect links.

### Kept for compatibility
- GraphQL errors still mirror custom extensions under
  `extensions.exception`, as apollo-server 2 did.
- GraphQL GET queries work without CSRF headers (`csrfPrevention: false`).
- `/.well-known/apollo/server-health` still responds `{"status":"pass"}`.
- GraphQL stays mounted at `/<appShortName>/graphql/` (exact path).
- bunyan remains the logger, because `ignite()` returns it.

### Known differences
- graphql-js 16 words some parse/validation error messages differently.
- A GraphQL mutation sent with GET still returns 405, with a JSON error body.
- The GraphQL Playground (retired upstream) is replaced by Apollo's landing
  page / Sandbox outside production.
- change-case 5 keeps accented characters in a non-ASCII `appShortName` or
  migration name. Resource names were already limited to `[0-9a-zA-Z_]`.

### Performance
- SQL is rendered to text only when the caller asks for it (P18): REST
  `x-get-sql` or `/debug/`, GraphQL `sql`. Before, every call rendered it
  once for the `resource_response` log line (even when that log level was
  off), REST rendered it again for the header check, and GraphQL rendered
  it even when `sql` wasn't selected. When the SQL is requested, it's
  rendered once and shared by the response and the log. A REST search with
  a 200-value `in` list went from 0.268 ms to 0.226 ms per request (-16%,
  SQLite).
- Search counts (REST `x-get-count`, GraphQL / gRPC `options.count`) are
  built from the validated search query and run alongside it (P19). They
  used to re-run context parsing, middleware and validation, then wait for
  the records query to finish. On Postgres, a counted search went from
  0.33 ms to 0.26 ms, and the count's own cost from 0.092 ms to 0.024 ms.
  On a networked database the saving is about one round trip, because the
  two queries overlap. `resourceSearchMiddleware` now runs once per counted
  request (it ran twice). A counted request uses two pool connections at
  the same time.
- Complex-resource subqueries and count queries keep their values as bound
  parameters (P20). They used to render the inner query to text with every
  value inlined and embed that text in the outer query. Each distinct value
  then produced distinct SQL text, which defeated plan reuse on SQL Server
  and Oracle, and the nesting relied on knex's literal escaping. They also
  cost a SQL render on every counted or complex request. The derived-table
  aliases are now quoted identifiers (`as "top_main"`, `as "count_query"`;
  no `as` on Oracle), so `x-sql` / `sql` output for these queries differs
  in that detail.
- Startup builds the GraphQL schema once (P21). The REST router rebuilt the
  whole GraphQL module (SDL, resolvers, executable schema) only to serve
  its SDL at `/schema`. With 300 tables, `ignite()` went from about 738 ms
  to about 607 ms (-18%, SQLite). `/schema` now serves the very SDL
  Apollo executes.
- The `resource_response` log line includes `sql` only when the caller
  requested the SQL. Request it (for example `x-get-sql: 1`) to see it in
  the logs.

### Fixed
- Oracle: a search past the first page no longer returns knex's paging
  column `ROWNUM_` in every row (REST; GraphQL and gRPC only return
  declared fields). A resource with a real `ROWNUM_` column keeps it.
- Startup logs a warning when two database resources publish the same
  name (P16). Names are `${schema}_${table}`, so `a_b.c` and `a.b_c` are
  both `a_b_c`; such resources share one set of routes and types, with
  their columns merged, and queries go to the last one surveyed. The
  warning names every colliding resource and the one in use. The service
  starts as before.
- SQLite: numeric filters on a view's expression columns (`count(id) as n`)
  match (P29). SQLite reports no declared type for those columns, so they
  validated as text and `n.gte=2` compared `n >= '2'`, which SQLite never
  treats as true for an integer. In views, canonical numbers (`2`, `-1`,
  `2.5`) are now compared as numbers; other values (`007`, `abc`) stay
  text, and the published type stays `string`. Untyped table columns are
  unchanged, so no write changes type.
- gRPC: updating a row that doesn't exist answers `NOT_FOUND` on dialects
  that return records (Postgres, SQL Server), like a read (P13). The null
  record crashed the response transform and answered `INTERNAL`.
- Fields a validator marks as create-disabled or update-disabled
  (`SYMBOL_CREATE_DISABLED` / `SYMBOL_UPDATE_DISABLED`) are now rejected
  for that operation (P25). They were removed only from Joi's internal key
  index, not from the list Joi validates against, so they were still
  accepted. The built-in dialects don't set these flags; delete keeps
  accepting and ignoring fields other than the key.
- `metadata.servers` is optional (P22). Without it, `ignite()` crashed
  with `TypeError: Cannot read properties of undefined (reading 'map')`
  while generating OpenAPI. Absent, OpenAPI keeps its default server entry;
  a single URL string is accepted as well as an array.
- Complex resources and redaction (P10):
  - **Inherited redactions.** A complex resource inherits its top
    resource's redacted fields, merged with any `"top:sub"` entry of its
    own. Redacting a column of the top resource used to crash `ignite()`
    with a plain `TypeError` in OpenAPI generation. It would otherwise also
    have let the column be returned through the complex resource.
  - **Unselected calculated fields.** Filtering or ordering a complex
    resource by a calculated field you didn't select (for example
    `?|fields=user_id&|orderBy=n:desc`) used to fail with a 500: the outer
    query referenced a column the aggregation never computed. The
    aggregation now also computes filtered and ordered columns. The outer
    query selects only the requested columns instead of `*`, and applies
    `distinct`. A redacted calculated field therefore stays usable in
    filters and `orderBy` without being returned.
  - **Quoted aliases.** Calculated-field aliases are now quoted identifiers
    on every dialect (they were only quoted on Oracle), so mixed-case names
    match the quoted outer references on Postgres too.
- A GraphQL schema that fails to parse rejects `ignite()` with a
  `StartupError` (code `INVALID_GRAPHQL_SCHEMA`) and logs the parse error
  and the generated SDL at `fatal` (P26). It used to write
  `schema.error.typeDefsString.txt` and `schema.error.json` into the working
  directory; on a read-only filesystem that write failed, and its EROFS /
  EACCES error replaced the parse error. One known trigger: a column whose
  name starts with a digit.
- `ignite()` no longer writes `service.proto` into the package's own
  directory at startup (P14). It wrote the generated proto next to
  `setup.js` (inside `node_modules/service-engine/lib` when installed) and
  loaded it back, so startup failed with `EROFS` / `EACCES` on a read-only
  filesystem or install (for example Kubernetes `readOnlyRootFilesystem`),
  and processes sharing one install could overwrite each other's proto. The
  gRPC package definition is now built from the proto text in memory.
  `/proto` serves the same text as before. `protobufjs` (already installed
  through `@grpc/proto-loader`) is now a direct dependency.
- GraphQL mutations always write (P6). The database call ran only when
  `data` was selected, so `CreateX(...) { sql }` or `DeleteX(...) { sql }`
  returned the SQL and reported success without writing anything. A read
  or search still skips its records query when `data` isn't selected.
  `options.count` now runs whether or not `data` is selected (it was
  silently ignored without it).
- GraphQL: `__typename` and fragments in a selection (P5). Apollo Client
  adds `__typename` to every selection, and the resolver treated every
  name under `data` as a column, so its queries failed with
  `'fields' in context does not support submitted fields: __typename`.
  Named fragments were rejected as a column named after the fragment, and
  inline fragments crashed the resolver (`INTERNAL_SERVER_ERROR`). Selected
  columns are now collected the way GraphQL executes them: fragments
  expanded, `@skip` / `@include` honoured, meta fields ignored, aliases
  resolved. A `data` selection with no columns (only `__typename`) gets the
  resource's default fields.
- One gRPC call could end the whole process, taking REST and GraphQL down
  with it (P3). grpc-js ignores the promise a handler returns, so any error
  thrown before a method's own error handling became an unhandled
  rejection, which ends the process on Node >= 15. Triggers included a
  throwing `resourceSearchMiddleware`, a negative `page` (before P8) and an
  update that changes nothing. Every gRPC method now answers such errors
  with `INTERNAL` (with the request id), and every gRPC handler (service
  methods, `service_healthz`, `grpc.health.v1`) is additionally guarded.
- An update that changes nothing (only key fields sent) answers a
  validation error on every interface: REST 400 `validation_error`, GraphQL
  `BAD_USER_INPUT`, gRPC `INVALID_ARGUMENT`. Message: `"value" must include
  at least one field to update besides the key (id)`. It used to reach
  knex, which threw "Empty .update() call detected!" (500 / INTERNAL).
- SQL Server: a page past the first without `orderBy` failed (OFFSET
  requires ORDER BY on SQL Server) with a 500 / `INTERNAL_SERVER_ERROR` /
  `INTERNAL` (P27). Such pages now default to ordering by the primary key,
  or by the first selected column when there is no usable key: no key, or
  `distinct` and complex-resource queries, which can only order by selected
  columns. Page 1, explicit `orderBy` and the other dialects are unchanged.
- REST `x-count` for a complex resource ignored the `>` subresource filters
  and `]` context, so it counted the unfiltered subresource (P1). It's now
  derived from the records query itself (P19).
- A failing REST count query answered a bare `Internal Server Error`; it
  now gets the same logged 500 body as a failing records query.

### Changed (breaking)
- Postgres `bigint` columns are GraphQL `String` instead of `Float` (P17),
  as they already were on REST and gRPC (and for `bigint` on SQL Server and
  Redshift). As `Float`:
  - values past 2^53 came back wrong (`9007199254740993` as
    `9007199254740992`), with no error;
  - reading, updating or deleting a row by a `bigint` key failed for every
    key, small ones included: the key arrived as a number, the column
    validates as text, and a string literal isn't a valid `Float`.

  `int4range` / `int8range` (text values like `[1,10)`) are now `String`
  too. The unused `int8` mapping (Postgres reports `bigint`) now matches
  `bigint`; it mapped to proto `sint32`, which would overflow.
- gRPC: JSON columns (Postgres `json`, `jsonb`, `jsonpath`; MySQL `json`)
  are declared `google.protobuf.Value` in the generated proto instead of
  `google.protobuf.Struct` (P11). A Struct can only hold an object, so
  other JSON values were mangled on the way out: `[1,2]` became
  `{"0":1,"1":2}`, `"abc"` became `{"0":"a","1":"b","2":"c"}`, and `5` or
  `true` became `{}`. Every JSON value now round-trips exactly, including
  `null` inside arrays and objects; a SQL NULL leaves the field unset.
  Input messages still take JSON as a string, and geometry columns
  (GeoJSON objects) stay `Struct`. Regenerate gRPC stubs from `/proto`.
- GraphQL and gRPC list values (`in`, `not_in`, `range`, `not_range`,
  `geo_bbox`, `geo_radius`) stay arrays from the request to the query (P9).
  They were joined with the separator and split again, so an element
  containing the separator became two values:
  `in: { handle: ["alpha,bravo"] }` matched `alpha` and `bravo`, and a
  string range with a comma failed. `resourceSearchMiddleware` therefore
  receives these values as arrays for GraphQL and gRPC. REST is unchanged:
  lists are text split on the separator, and repeated keys combine.
- An update's outcome comes from the rows it affected, on every interface
  (P7). On dialects without RETURNING (SQLite, MySQL, Oracle), updating a
  row that doesn't exist answered REST `204` and GraphQL
  `{ success: true }`, while gRPC answered `{ success: false }`. Now:
  - REST answers `404`, as it already did on Postgres and SQL Server;
  - GraphQL answers `{ success: false }`;
  - gRPC is unchanged.

  An update that sets a row's current values still counts as a match.
- REST query-string edge cases (P12) answer 400 with an explanation
  instead of a silently wrong result:
  - a single-value filter sent twice (`handle=alpha&handle=bravo`) used to
    search for `'alpha,bravo'`. Multi-value operators (`in`, `not_in`)
    still combine repeated keys;
  - a repeated `|page`, `|limit`, `|separator` or `|distinct`;
  - an `orderBy` direction other than `asc` / `desc` (any case) used to
    sort ascending; `id:DESC` now sorts descending;
  - an empty number (`id=`) used to search for 0;
  - an empty list item (`id.in=1,,2`, or a GraphQL / gRPC range missing a
    bound, which became `between 1 and 0`).

  These used to answer 500 and now work or answer 400:
  - a repeated `|fields` or `|orderBy` combines into one list (it was a
    500);
  - a `geo_*` operator on a column that isn't a geometry column (or on a
    non-PostGIS database) answers 400 "not a geometry column" (it was a
    500);
  - `x-get-sql` with SQL that isn't plain ASCII sends `x-sql`
    percent-encoded with `x-sql-encoding: uri-component` (the request
    failed with a 500).

  `.null` / `.not_null` ignore the value.
- `page` and `limit` must be whole numbers of 1 or more on every interface
  (P8); anything else answers 400 `context_errors` (GraphQL
  `BAD_USER_INPUT`, gRPC `INVALID_ARGUMENT`). The message names the rule,
  the value received and the cap, for example `'limit' must be a whole
  number of 1 or more (received "-1"). Values above 250 are capped at 250.`
  A `limit` above `paginationLimit` is still capped. Before:
  - `0` and text quietly fell back to the defaults;
  - a negative `limit` bypassed `paginationLimit` (SQLite returned every
    row; Postgres, MySQL and SQL Server answered 500);
  - a negative `page` threw while building the SQL: a 500 on REST, and on
    gRPC an unhandled rejection that ended the process;
  - a fractional `page` produced a half-page offset.

### Security
- A redacted field can no longer be returned (P4). `redactedFields` keeps a
  column out of responses and published docs, but REST
  `|fields=id,secret` still returned it on search, keyed reads and the
  `RETURNING` columns of create / update (pg, mssql). Selecting a redacted
  field now fails with the same 400 / `BAD_USER_INPUT` /
  `INVALID_ARGUMENT` error as a column that doesn't exist. gRPC listed it in
  `context.fields` without returning it; that now fails the same way.
  Redacted fields remain queryable by design: filters, keyed-read
  conditions, `orderBy` and middleware conditions are unchanged.

### Added
- `GET /readyz` readiness check: `select 1` with a timeout, plus pool and gRPC
  state. Answers 200 (`ready` / `degraded`) or 503 (`not_ready`); errors carry
  a stable code and never connection details. Results are cached for 1 s.
  Configure with `ignite({ readiness: { timeoutMs, warnAfterMs, cacheMs } })`.
  `/healthz` is unchanged and stays the liveness check.
- The standard gRPC health service `grpc.health.v1.Health` (`Check`, `Watch`)
  on the gRPC port, backed by the same check.
- `hostname` in the `/healthz` and `/readyz` bodies, and an `x-served-by:
  <hostname>` header on every HTTP response (errors included) and as gRPC
  initial metadata. Disable the header with `ignite({ servedByHeader: false })`.

### Removed
- Unused dependencies: js-yaml, jsonwebtoken, http-status-codes,
  joi-to-swagger, koa-router, uuid, install. `bundledDependencies` dropped.

## [1.9.1] - 2021-11-14
### Fixed
- Updated `x-get-count` query builder for REST calls with using `distinct`.

## [1.9.0] - 2021-11-14
### Added
- Distinct support via `query.context`.
### Removed
- Disable `returning` data from SML for Oracle. Cannot get knex.js to build functional query. Will revisit at later date.

## [1.8.0] - 2021-10-28
### Added
- Support for Oracle.

## [1.7.0] - 2021-08-02
### Added
- Support for Redshift & MSSQL (sql-server).
### Patched
- Permission config issue caused by falsey conflict between `0` && `undefined`. `permit().none()` == `0`.

## [1.6.0] - 2020-12-13
### Added
- Updated GraphQL and gRPC inputs for `in` && `not_in` to be arrays of values opposed to strings seperated by commas. This interface is more intuitive and it solves a problem as bool, int and floats were being parsed as strings by the service-engine query parser.

## [1.5.0] - 2020-12-07
### Added
- Support for PostgreSQL partitions in DB Survey.

## [1.4.2] - 2020-12-06
### Added
- Only bumped version as mistakenly published 1.4.1 to npm and needed to publish updated version.

## [1.4.1] - 2020-12-06
### Patched
- Patched config issue based on bad `appShortName` key in metadata.json key.

## [1.4.0] - 2020-12-06
### Added
- Added Redaction Feature that removes columns from records in API responses, but retains query funtionality for the redacted dimension.
### Patched
- Patched Permission Logic. `resourcePermissions` respected if provided, else defaults to `systemPermissions`.
- Patched query.context.seperator functionality.

## [1.3.4] - 2020-12-04
### Added
- Patched joi assignment based on db type prefix (in postgresql)

## [1.3.3] - 2020-12-01
### Added
- Disabled joi assignment based on db type prefix (in postgresql).

## [1.3.2] - 2020-11-28
### Added
- Patched fixed immutable issue with custom migration scripts.

## [1.3.1] - 2020-11-28
### Added
- Patched function broken by bad object key. Also fixed immutable issue.

## [1.3.0] - 2020-11-28
### Added
- Developed better modularMigration functionality (implemented in `service-engine-docker`)

## [1.2.1] - 2020-11-22
### Added
- Export support functions added in previous release.

## [1.2.0] - 2020-11-22
### Added
- Added support functions for new migration support

## [1.1.0] - 2020-11-22
### Added
- Support for naming schema migration scripts. Will be used to seperate SQL from JS in template apps.
- Initial Changelog

## [1.0.0] - 2020-11-08
### Added
- Initial Release

[Unreleased]: https://github.com/sudowing/service-engine/compare/v1.9.1...HEAD
[1.9.1]: https://github.com/sudowing/service-engine/compare/v1.9.0...v1.9.1
[1.9.0]: https://github.com/sudowing/service-engine/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/sudowing/service-engine/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/sudowing/service-engine/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/sudowing/service-engine/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/sudowing/service-engine/compare/v1.4.2...v1.5.0
[1.4.2]: https://github.com/sudowing/service-engine/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/sudowing/service-engine/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/sudowing/service-engine/compare/v1.3.4...v1.4.0
[1.3.4]: https://github.com/sudowing/service-engine/compare/v1.3.3...v1.3.4
[1.3.3]: https://github.com/sudowing/service-engine/compare/v1.3.2...v1.3.3
[1.3.2]: https://github.com/sudowing/service-engine/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/sudowing/service-engine/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/sudowing/service-engine/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/sudowing/service-engine/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/sudowing/service-engine/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/sudowing/service-engine/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/sudowing/service-engine/releases/tag/v1.0.0

