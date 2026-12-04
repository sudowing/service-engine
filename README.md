# Service-Engine

Service-Engine auto provisions **`REST`**, **`GraphQL`** & **`gRPC`** services that support CRUD operations (with full validation) to _tables_, _views_ and _materialized views_ of several popular databases.

It can be implemented via an [NPM package](https://www.npmjs.com/package/service-engine) **and** as a [Docker Container](https://hub.docker.com/r/sudowing/service-engine).

![service-envine promo-art](assets/img/readme/service-engine_art.png "Service-Engine | Promo Poster (GraphQL, gRPC & REST")

#  <a id="table-of-contents"></a>Table of Contents

* [Design Philosophy](#design-philosophy)
    * [Who it's for](#design-philosophy_who-its-for)
    * [The database is the contract](#design-philosophy_database-is-the-contract)
    * [Authentication & authorization live in your gateway](#design-philosophy_auth-in-the-gateway)
    * [Deployment requirements](#design-philosophy_deployment-requirements)
* [Quick Start](#quick-start)
    * [Prebuilt Docker Container](#quick-start_prebuilt-docker-container)
    * [Install from npm](#quick-start_install-from-npm)
* [Overview](#overview)
    * [REST **and** GraphQL **and** gRPC](#overview_rest-graphql-grpc)
    * [Auto Inspection](#overview_auto-inspection)
    * [Validation at the Source](#overview_validation-at-the-source)
        * [Overview](#overview_validation-at-the-source_overview)
        * [How it works](#overview_validation-at-the-source_how-it-works)
        * [Why this is positive](#overview_validation-at-the-source_why-this-is-positive)
    * [Database Migrations](#overview_database-migrations)
    * [GIS Support](#overview_gis-support)
    * [Enable Future Migration of Database Environments](#overview_enable-future-migration-of-database-environments)
    * [Reduce Dependencies Across Ecosystem](#overview_reduce-dependencies-across-ecosystem)
* [Key Concepts & Interfaces](#key-concepts-interfaces)
    * [SQL - From Afar](#key-concepts-interfaces_sql-from-afar)
    * [Standardized Query = Payload + Context](#key-concepts-interfaces_standardized-query-payload-context)
    * [Standardized Query to SQL](#key-concepts-interfaces_standardized-query-to-sql)
    * [Supported SQL Operators](#key-concepts-interfaces_supported-sql-operators)
    * [Supported Context Keys](#key-concepts-interfaces_supported-context-keys)
    * [Query Metadata](#key-concepts-interfaces_query-metadata)
        * [Request Id](#key-concepts-interfaces_query-metadata_request-id)
        * [SQL](#key-concepts-interfaces_query-metadata_sql)
        * [Search Counts](#key-concepts-interfaces_query-metadata_search-counts)
    * [Debug Mode](#key-concepts-interfaces_debug-mode)
        * [Example URLs](#key-concepts-interfaces_debug-mode_example-urls)
* [Application Considerations](#application-considerations)
    * [Unsupported Characters in GraphQL](#application-considerations_unsupported-characters-in-graphql)
    * [DB Permissions](#application-considerations_db-permissions)
    * [Returning Fields on CREATE & UPDATE](#application-considerations_returning-fields-on-create-update)
    * [Supported DB Engines Respective Data Types](#application-considerations_supported-db-engines-respective-data-types)
        * [PostgreSQL (Version 12)](#application-considerations_postgre-sql-version-12)
        * [MySQL (Version 8)](#application-considerations_my-sql-version-8)
        * [SQLite (Version 3)](#application-considerations_sq-lite-version-3)
        * [MSSQL [SQL-Server]](#application-considerations_mssql)
        * [RedShift](#application-considerations_redshift)
        * [Oracle](#application-considerations_oracle)
* [Application Configurations](#application-configurations)
    * [Default & Max Page Limit](#application-configurations_default-page-limit)
    * [gRPC Service Port](#application-configurations_grpc_port)
    * [Permissions](#application-configurations_permissions)
    * [Middleware](#application-configurations_middleware)
    * [Examples of Middleware Functionality](#application-configurations_examples-of-middleware-functionality)
    * [Complex Resources (subqueries)](#application-configurations_complex-resources-subqueries)
    * [Redacted Fields](#application-configurations_redacted_fields)
* [Application Recommendations](#application-recommendations)
    * [Database | PostgreSQL](#application-recommendations_database-postgre-sql)
    * [Change ](#application-recommendations_change-management-db-migrations)
    * [Soft Delete](#application-recommendations_soft-delete)
    * [Health Probes: `/healthz` vs `/readyz`](#application-recommendations_health-probes)
* [Key REST Endpoints](#rest-endpoints)
    * [Health Check (liveness)](#rest-endpoints_health_check)
    * [Readiness Check](#rest-endpoints_readiness_check)
    * [`x-served-by` header](#rest-endpoints_served_by)
    * [OpenAPI 3](#rest-endpoints_open_api_3)
    * [.proto file](#rest-endpoints_proto_file)
    * [GraphQL SDL](#rest-endpoints_graph_ql_sdl)
* [Development Notes](#development-notes)
    * [Node Version](#development-notes_node-versions)
    * [Scripts](#development-notes_scripts)
    * [NPM Link](#development-notes_npm-link)
    * [File Watchers](#development-notes_file-watchers)
    * [Publishing](#development-notes_publishing)
* [Related projects:](#related-projects)
    * [Node Implementation & Public Docker Image ](#related-projects_node-implementation-public-docker-image)
    * [Forkable Service Template ](#related-projects_forkable-service-template)
    * [Local DB Development Guide](#related-projects_local-db-development-guide)
* [Setup & Feature Video Walkthrough](#video-walkthrough-setup-and-features)
* [Upgrading to 2.0](#upgrading-to-2-0)
* [Versioning](#versioning)
* [License](#license)


# <a id="design-philosophy"></a>Design Philosophy

Every service that sits on a database needs the same core: typed, validated, documented access to its tables and views, with filtering, paging, counts and aggregates. Service-Engine provides that core off the shelf, on three protocols at once. It deliberately leaves out the concerns that are specific to each organization, so that the core can be generic, dependable and available on day one.

## <a id="design-philosophy_who-its-for"></a>Who it's for

- **MVPs.** Design the schema, run the migrations, and you have a REST, GraphQL and gRPC backend with OpenAPI, a GraphQL schema and a `.proto`. The team spends its time on the product, not on CRUD endpoints.
- **Existing and acquired databases.** Point it at a PostgreSQL, MySQL, SQL Server, Oracle, SQLite or Redshift database and get a modern API over it, without rewriting the system that owns the data:
  - [permissions](#application-configurations_permissions) decide what is published;
  - [redacted fields](#application-configurations_redacted_fields) stay out of responses;
  - [complex resources](#application-configurations_complex-resources-subqueries) serve the aggregate views people need first.
- **Internal platforms** that want one consistent query language across REST, GraphQL and gRPC for many data sources.

## <a id="design-philosophy_database-is-the-contract"></a>The database is the contract

The API is derived from the database's own catalog every time the service starts. Tables, views, columns, types, keys and nullability become the resources, fields and validation rules, with no second schema to keep in sync.

That is the point: **the database is the single source of truth.** It also means a schema change is an API change. Renaming or dropping a column changes the API on the next start. Treat migrations with the review you would give an API change, and keep them under change management (see [Change Management | DB Migrations](#application-recommendations_change-management-db-migrations)).

## <a id="design-philosophy_auth-in-the-gateway"></a>Authentication & authorization live in your gateway

Service-Engine has no authentication or user-level authorization, by design.

Auth must be handled, but it is the part of a system that varies most between organizations: identity providers, tokens, roles, tenants, policies. Built into every service, it tends to consume most of a project's time and most of its design discussions. Isolated in a gateway, it is solved once and shared by every service behind it. It can also arrive when the product needs it, which is not always before the MVP.

So the responsibilities split cleanly:

| Layer | Owns |
|---|---|
| **Gateway** (or service mesh / proxy) | who the caller is, whether they may call this route or method, rate limits, TLS |
| **Service-Engine** | what is published (permissions per resource and operation), validation, query building, documentation, observability |

`permissions` decide **what exists** in the API, not **who may call it**. Per-caller data rules (for example a tenant filter) belong in the gateway too:

- rewrite the request (append or overwrite `tenant_id=<caller's tenant>` on searches);
- restrict the keyed routes and operations for such callers: `/record` on REST, `Read*` / `Update*` / `Delete*` on GraphQL and gRPC.

[Middleware](#application-configurations_middleware) is not a caller-isolation tool: it sees only the search's filters (no request, headers or identity), and runs for searches only.

## <a id="design-philosophy_deployment-requirements"></a>Deployment requirements

These follow directly from the two decisions above:

1. **Only the gateway may reach the service.** With no auth in the engine, any other path is fully open. Restrict, with a Kubernetes NetworkPolicy, a security group or a private interface:
   - the HTTP port, including the `/debug/` category, which returns SQL;
   - the documentation endpoints: `/openapi`, `/schema`, `/proto`, `/resources`, `/db_resources`;
   - **the gRPC port** (50051 by default), which is easy to forget because it isn't on the HTTP port.
2. **Your gateway must proxy gRPC** (HTTP/2) if you use the gRPC interface. Envoy, Kong, NGINX and most cloud load balancers can.
3. **Probe the service directly**, not through the gateway: [`/healthz` for liveness and `/readyz` for readiness](#application-recommendations_health-probes).
4. **Consider `servedByHeader: false`** if responses leave your network: the [`x-served-by`](#rest-endpoints_served_by) header names the instance.
5. **Review migrations as API changes** (see above).

# <a id="quick-start"></a>Quick Start

## <a id="quick-start_prebuilt-docker-container"></a>Prebuilt Docker Container

The fastest way to get up and running with this project, is to fork a [prebuilt docker app](https://github.com/sudowing/service-engine-template)  that implements the framework.

This project runs the public Docker container and contains only migrations and related configurations.

## <a id="quick-start_install-from-npm"></a>Install from npm

The npm package doesn't include database drivers, other than `sqlite3`. Install the driver for your database next to it:

```sh
npm install service-engine knex
npm install pg        # or the driver for your database, from the table below
```

| Database | knex `client` | Driver to install | Version tested with 2.0 |
|---|---|---|---|
| PostgreSQL (+ PostGIS) | `pg` | `pg` | `^8.23.1` |
| Redshift | `redshift` | `pg` | `^8.23.1` |
| MySQL | `mysql2` | `mysql2` | `^3.24.6` |
| SQL Server | `mssql` | `tedious` | `^20.4.3` |
| Oracle | `oracledb` | `oracledb` | `^26.0.0` |
| SQLite | `sqlite3` | none: installed with `service-engine` | `5.1.7` |

- **Oracle needs no Oracle Instant Client.** `oracledb` runs in thin mode, a pure JavaScript driver.
- **Missing driver:** if the driver for your `client` isn't installed, knex fails at startup with `Cannot find module '<driver>'`.
- **[Prebuilt Docker container](#quick-start_prebuilt-docker-container):** the image comes with every driver installed.

Create a knex instance for your database and pass it to `ignite()`:

```js
const knex = require("knex");
const { ignite } = require("service-engine");

const db = knex({
  client: "pg",
  connection: { host: "localhost", port: 5432, user: "postgres", password: "secret", database: "app" },
});

const metadata = { appShortName: "my-app", title: "My App" };

ignite({ db, metadata }).then(({ App, logger }) => {
  App.listen(8080, () => logger.info("listening on 8080"));
});
```

- **Root routes:** `/healthz`, `/readyz`, `/openapi`, `/schema`, `/proto` and `/resources` are served at the root.
- **Resource routes** are under `/<appShortName>`, for example `GET /my-app/service/public_users`.
- **GraphQL** is at `/<appShortName>/graphql/`. The trailing slash is required.
- **`serviceVersion`** in `/healthz` comes from the `APP_VERSION` environment variable, or from `npm_package_version` when started with `npm start`. Without either it reports the placeholder `99.98.976`.

[Application Configurations](#application-configurations) covers every other `ignite()` option.

# <a id="overview"></a>Overview

The unique features that make your product(s) stand out in the market deserve the lion's share of your bandwidth. As such, it's unlikely you have much _sincere_ interest in dedicating time building `REST` endpoints that map 1-to-1 to DB tables.

These tasks are tedious and unchallenging -- as the specs for the work are fully derived from DB DDLs -- but if you desire `REST` access... it must be accomplished.

This Framework aims to solve that.

## <a id="overview_rest-graphql-grpc"></a>REST **and** GraphQL **and** gRPC

I've worked in multiple shops where some subset of engineers had an interest in utilizing `GraphQL` or `gRPC`, while others were hesitent as `REST` was the office standard and learning any new tech takes time. A primary goal of this project is to support all three so that the `REST` needs of today are satisfied, while enabling `GraphQL` & `gRPC` evaluation/adoption.

## <a id="overview_auto-inspection"></a>Auto Inspection

The resources provivisioned by the server for the various services (`REST` endpoints, `GraphQL` resolvers & `gRPC` methods) are built based on the results of a query that surveys the DB and returns back a list of all fields within all tables, views or materialized views for all schemas.

## <a id="overview_validation-at-the-source"></a>Validation at the Source

### <a id="overview_validation-at-the-source_overview"></a>Overview
A core benefit of implementing this framework is offloading the **`validation`** a given DB request from other backend processes.

This is benefitial for a few reasons, but before we discuss let's consider how a basic request to a `REST` endpont would get handled.

1. A user calls a `REST` endpoint
2. The **view** processing the request will assembles an object from headers, query string and body.
3. **This object gets validated to ensure it will do no harm and should be executed**
4. The object is transformed to `SQL` and get's sent to the DB for execution.

The example above show some general processing that occurs before a `REST` request gets sent to a DB. The same steps exist in GraphQL and gRPC -- so we'll just focus on **#3** as we discuss the value of this feature.


### <a id="overview_validation-at-the-source_how-it-works"></a>How it works

When an server starts, the following tasks get executed:

1. Run DB Migrations (if configured to do so)
2. Autodetects DB resources  (table, view or materialized view) via inspection
3. Builds [JOI validators](https://joi.dev) for all DB resources (distinct validator for each supported DQL & DML operation)
4. Publishes `REST`, `GraphQL` & `gRPC` services that apply the appropriate validator for different `CRUD` operations

### <a id="overview_validation-at-the-source_why-this-is-positive"></a>Why this is positive


If you've got multiple applications calling the same DB, each application will need implement validation. If you are doing your best to follow the [DRY principle](https://en.wikipedia.org/wiki/Don%27t_repeat_yourself), one option would be to place the validators inside a dedicated package, then implement that within each app calling the service (this would also be a fine place to share SQL queries).

While this is a fine strategy, the package holding these validators would be a code dependency (across multiple applications), which would require updates with each modification to the database.

Instead, the approach provided here is to simply offload the validation to the server implementing this `service-engine`, which would respond to the caller with either the query results (for valid requests) or a verbose error message (for invalid requests).

## <a id="overview_database-migrations"></a>Database Migrations

##### [Video Overview](https://youtu.be/84D8_--K5cs)

Database migrations (a.k.a. [Schema Migrations](https://en.wikipedia.org/wiki/Schema_migration)) are an awesome way for managing changes to db state and since this project will act as the DAL for a specific DB, it makes a logical place to also hold migration files.

If implementing this service by forking the [Dockerized Template project](https://github.com/sudowing/service-engine-template), you will just be building the migration files manually and placing them in the appropriate directory.

If implementing in `node`, you'll be following the [knex migration docs](http://knexjs.org/#Migrations).

## <a id="overview_gis-support"></a>GIS Support

If the DB powering this service is `PostgreSQL` with the `postgis` extension enabled, spatial queries will be enabled on geometric fields.

This feature works by identifying any fields of a geometric type (as reported in the initial DB survey on startup) and enabling various spatial type functions (`st_*`) via **SEARCH methods**.

Additionally, any fields of this type are published as GeoJSON (after being transformed from WKT).

Current support for spatial search functions include:
- Radius ([ST_DWithin](https://postgis.net/docs/ST_DWithin.html) on `geography`): `field.geo_radius=long,lat,meters`, distance in meters
- Bounding Box ([ST_Intersects](https://postgis.net/docs/ST_Intersects.html) & [ST_MakeEnvelope](http://www.postgis.net/docs/ST_MakeEnvelope.html))
- Custom Polygon ([ST_Intersects](https://postgis.net/docs/ST_Intersects.html) & [ST_GeomFromText](http://www.postgis.net/docs/ST_GeomFromText.html))

## <a id="overview_enable-future-migration-of-database-environments"></a>Enable Future Migration of Database Environments

By abstracting the DB, you make it easier to manage changes DB versions or introduce optimizations like DB partitioning. This is possible because if applications are calling this service instead of the DB directly, you reduce the number of places where the DB changes need to be introduced.

It may sound absurd to some readers to be 
support fo, 

but if you haven't been a part of a DB to DB migration - you haven't lived. These are complicated projects requiring a fair amount of planning and coordination before finally flipping the switch.

## <a id="overview_reduce-dependencies-across-ecosystem"></a>Reduce Dependencies Across Ecosystem

The need for jdbc/odbc drivers, and the packages that leverage them, will not be needed because this application will be exposeing 
`REST`, `GraphQL` & `gRPC` Services for interacting with the DB.

As a result, native features (like [fetch](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API)) or lighter dependencies (like [gRPC](https://www.npmjs.com/package/@grpc/grpc-js)) can be used instead.

# <a id="key-concepts-interfaces"></a>Key Concepts & Interfaces

## <a id="key-concepts-interfaces_sql-from-afar"></a>SQL - From Afar

Requests to this server are used to build SQL queries via the SQL Query Builder, [knex.js](http://knexjs.org). While the call signatures for `REST`, `GraphQL` or `gRPC` each differ, each received request gets transformed to a common standard before for validation and execution.

And if you understand how each request gets processed after getting standardized, it should help you understand the various interfaces.

## <a id="key-concepts-interfaces_standardized-query-payload-context"></a>Standardized Query = Payload + Context

Standardized API Requests are comprised of (among other things) a `payload` & `context`. Below is an example of what this standardized object looks like after it's been standardized.

```json
{
	"payload": {
		"occupation": "engineer",
		"state.in": "NJ|PA",
		"handle.like": "sudo%",
	},
	"context": {
		"page": 5,
		"limit": 30,
		"orderBy": "handle,name_last:desc",
		"fields": "id,handle,email,name_first",
		"separator": "|"
	},
}
```

The **`query`** object above would get validated to ensure all fields requested to be returned and all used for ordering exist on the target resource, the `keys` in the `payload` are fields in the target table, and that the `values` in `payload` are **[A]** of the correct data type and **[B]** the operators used on fields (ex `.like` or `.in`) have the correct number of args and type if the operator has requirements (range, geoquery, etc. have these kinds of requirements).

If **invalid**, the application will respond with a meaningful, verbose message indicating what the issue was with the request.

If **valid**, The **`query`** would get passed to a function that would build `SQL` to be executed against the DB.

## <a id="key-concepts-interfaces_standardized-query-to-sql"></a>Standardized Query to SQL

As an example, the **`query`** object above would produce the `SQL` below:

```sql
select
	  id
	, handle
	, email
	, name_first
from
	public.some_table -- REST call made to /public_some_table
where
	occupation = 'engineer'
	and
	state in ('NJ', 'PA')
	and	
	handle like 'sudo%'
order by
	  handle
	, name_last desc
limit 30
offset 120
```

## <a id="key-concepts-interfaces_supported-sql-operators"></a>Supported SQL Operators

##### [Video Overview](https://youtu.be/698lXrclFIs)

The example above uses three **operators** (`equal`, `in`, `like`), this Framework supports sixteen `operators`. The table below details each supported **operator**, how it's implemented in `REST`, if it will support multiple separated values and if the operator has a fixed number of arguments.

|field.**`operator`**|sql operator|multiple separated args|# of args|
|---|:-:|:-:|:-:|
|field|= (default)|false||
|field.`equal`|=|false||
|field.`gt`|>|false||
|field.`gte`|>=|false||
|field.`lt`|<|false||
|field.`lte`|<=|false||
|field.`not`|<>|false||
|field.`like`|like|false||
|field.`null`|is null|false||
|field.`not_null`|is not null|false||
|field.`in`|in (...values)|true||
|field.`not_in`|not in (...values)|true||
|field.`range`|between `x` and `y`|true|2|
|field.`not_range`|not between `x` and `y`|true|2|
|field.`geo_bbox`|geo_bbox|true|4|
|field.`geo_radius`|geo_radius|true|3|
|field.`geo_polygon`|geo_polygon|false||

##### **NOTE 1:** Qeoqueries (bbox & radius) us long/lat formatted arguments. I've opened an issue to support a config option to flip that as it is more intuitive.

##### **NOTE 2:** Subquery Payload parameters in REST (which are available on defined **complexResources**) use the Greater-than sign (`>`) as a prefix.
> Example, `|page` & `>state` are the query string parameters for context option `page` on the **`topResourceName`** and sub query **`state`** on the **`subResourceName`**.

## <a id="key-concepts-interfaces_supported-context-keys"></a>Supported Context Keys

##### [Video Overview](https://youtu.be/wITo_oHjSvM)

Inbound calls for Search Resources (REST, GraphQL & gRPC) accept a query context that is used to define the sql to be executed. Additionally -- all resources support `fields` context, meaning no matter what operation you are executing, you can limit the fields being returned.

Below are all the supported `context` keys available for use within a query:

|key|description|
|---|:--|
|fields|fields to return from the SQL query|
|separator|character used to separate multiple values submitted in a request (default is `","`)|
|orderBy|fields to order results by. can accept multiple values separated by `","`. Format: `field:desc` (`:asc` is default so you can omit)|
|page|Pagination page: a whole number of 1 or more (default 1)|
|limit|Pagination limit: a whole number of 1 or more (default and maximum: `paginationLimit`; larger values are capped)|
|distinct|used to select distict records from a resultset. (any truthy value is respected)|
|notWhere|used to determine if knex uses `WHERE` or `NOT WHERE` when applying filters. **NOT IMPLEMENTED**|
|statementContext|used to determine how filters should be applied together (AND, OR, and NOT operators) **NOT IMPLEMENTED**|

##### **NOTE 1:** Context in REST is always in query string. This is useful for returning fields on `CREATE` & `UPDATE.`

##### **NOTE 2:** Context parameters in REST use the pipe (`|`) as a prefix. Example, `|page` & `|limit` are the query string parameters for context options `page` & `limit`.

## <a id="key-concepts-interfaces_query-metadata"></a>Query Metadata

##### [Video Overview](https://youtu.be/fjuTBT08ELE)

There are several standardized components that exist in both `REST` & `GraphQL` interfaces.
`REST` data returns in Response Headers, while `GraphQL` data is returned in response types. `gRPC` currently does not support these features.

### <a id="key-concepts-interfaces_query-metadata_request-id"></a>Request Id

Each request gets a Request ID (uuid) assigned, which is is attached to the response header and also injected into any log statements during the fulfillment of the request. This `reqId` should make searching for events related to a single call in your logs trivial.

|request-header|value|response-header|description|
|---|---|---|---|
|N/A|N/A|`x-request-id`|UUID assigned to request for injection into logs and troubleshooting of calls.|

### <a id="key-concepts-interfaces_query-metadata_sql"></a>SQL

Each call (`REST`, `GraphQL` or `gRPC`) ends up building a SQL query that in most cases get's executed (see [**debug mode**](#key-concepts-interfaces_debug-mode)). The actual SQL query is always available via a response header on `REST` calls (as `x-sql`) and available another way via GraphQL.

|request-header|value|response-header|description|
|---|---|---|---|
|`x-get-sql`|truthy|`x-sql`|SQL built by service|

Rendering a query to text costs CPU, so the service does it only when the SQL is requested:

| Interface | How to request it |
|---|---|
| REST | the `x-get-sql` header, or any `/debug/` request (whose body includes it as `sqlString`) |
| GraphQL | select the `sql` field |
| gRPC | not available |

When it's requested, the `resource_response` log line includes the same SQL; otherwise that log line omits it.

A header value must be plain ASCII to arrive intact. When the SQL contains other characters (for example `handle = '日'`), `x-sql` carries it percent-encoded, and the response adds `x-sql-encoding: uri-component`; decode it with `decodeURIComponent`. ASCII SQL is sent as is, without that header.


### <a id="key-concepts-interfaces_query-metadata_search-counts"></a>Search Counts

Executing a paginated search is a standard operation, and in order to save an additional service call to request the count for a search query (in addition to the actual search providing results) -- the unpaginated count is available via the response header.

This way -- you can choose to request the count for the first page, which does result in 2 DB calls -- but then omit that flag for subsequent pages. `GraphQL` and `gRPC` handles this a bit differently, but they function in very similar manners.

|request-header|value|response-header|description|
|---|---|---|---|
|`x-get-count`|truthy|`x-count`|unpaginated count for submitted query (even if request was paginated)|

## <a id="key-concepts-interfaces_debug-mode"></a>Debug Mode

##### [Video Overview](https://youtu.be/LjRpv6JZxhI)
Every resource can be called in a normal mode, which submits valid queries to the DB and debug mode -- which stops at the DB's door. If you are interested in seeing how a given REST/GraphQL query was parsed, validation responses and the SQL query built (before it's executed) -- you can do so via debug mode in REST & GraphQL.

### <a id="key-concepts-interfaces_debug-mode_example-urls"></a>Example URLs
```
# service_call
http://localhost:8080/sample-app-name/service/${schema}_${table}/?|orderBy=uuid:desc&|limit=3&|page=10&|fields=id,uuid&active=truthy

# debug mode (no db call)
http://localhost:8080/sample-app-name/debug/${schema}_${table}/?|orderBy=uuid:desc&|limit=3&|page=10&|fields=id,uuid&active=falsey


# service call for example given above in
# Standardized Query = Payload + Context
http://localhost:8080/sample-app-name/service/${schema}_${table}/?occupation=engineer&state.in=NJ|PA&handle.like=sudo%&|page=5&|limit=3&|orderBy=handle,name_last:desc&|fields=id,handle,email,name_first&|separator=|
```

# <a id="application-considerations"></a>Application Considerations

The service _should_ work out-of-the-box with minimal configuration. There are however a couple key requirements that must be satisfied before this service will function.

## <a id="application-considerations_unsupported-characters-in-graphql"></a>Unsupported Characters in GraphQL
All schema names, resource names and field names must adhear to GraphQL SDL -- which limits supported characters to a very small subset of ascii chars (`[a-zA-Z0-9-]`). It iss possible your db uses unsupported characters and any differences will need to be resolved before you can get this service to run.

Either update the names, or keep the resource out of the service with `permit().none()`: a resource with no permitted operation is not published anywhere (GraphQL, gRPC, OpenAPI, listings), so its names are not checked. Resources used by a `complexResources` entry are always checked.

## <a id="application-considerations_db-permissions"></a>DB Permissions

Migration support is optional -- however if you want to use it you'll need to ensure the service account being used by the app has appropriate permissions to create objects and write records.

Additionally, if the service account lacks permissions to CRUD to specific objects, the endpoints, resolvers and methods *will* get created -- but calls to the db will result in 500 level errors in `REST` and similar things in `GraphQL` or `gRPC`.
The supported method for resolving this is to define service permissions in the *permissions configuration object*, which will prevent the publication of REST endpoints &* resolvers.

## <a id="application-considerations_returning-fields-on-create-update"></a>Returning Fields on CREATE & UPDATE
This application implements [knex.js](http://knexjs.org), which supports a great many popular DBs, but not all DBs support returning fields on INSERT & UPDATE statements.

Postgres does and it's the recommended engine for new projects implemented this library.

##### **NOTE**: MySQL & Sqlite3 return 201s with no-body  in REST and other payloads in GraphQL & gRPC.

## <a id="application-considerations_supported-db-engines-respective-data-types"></a>Supported DB Engines Respective Data Types

Resources provisioned in this application are based upon the tables, views and materialized views -- and the fields and respective data types they contain -- reported on a **`dbSurveyQuery`**.

While this application currently supports six database engines -- the **`dbSurveyQuery`** and various Data Type mappings are based upon recent full versions of the engine.

What this means practically is that the application may work on lower versions, the DB data types supported in the application may differ between versions. It's also possible (although not expected) that the **`dbSurveyQuery`** itself would not work for all versions. Anyone noticing an issue is encoraged to open an [issue](https://github.com/sudowing/service-engine/issues) and roll up their sleeves to take the first swing at proposing a resolution.

In time -- its possible that version specific DB Engine support will be provided. But for now the DB Engines supported (including the version used for map development) are outlined below. Each dialect lives in a single file under [`src/dialects/`](./src/dialects/); the integration suite runs against every one of them (see [Testing every dialect](#testing-every-dialect)).

### <a id="application-considerations_postgre-sql-version-12"></a>PostgreSQL (Version 12)
- [DB Survey Query, Data Type maps](./src/dialects/postgres.ts): `dialect()` (survey & version queries), `joiBase` (DB Data Type -> JOI Validation), `toSchemaScalar` (-> GraphQL Schema), `toProtoScalar` (-> gRPC Proto Scalar)
- [Data Types](https://www.postgresql.org/docs/current/datatype.html)
- Verified with: PostgreSQL 17.5 with PostGIS 3.5

### <a id="application-considerations_my-sql-version-8"></a>MySQL (Version 8)
- [DB Survey Query, Data Type maps](./src/dialects/mysql.ts): `dialect()` (survey & version queries), `joiBase` (DB Data Type -> JOI Validation), `toSchemaScalar` (-> GraphQL Schema), `toProtoScalar` (-> gRPC Proto Scalar)
- [Data Types](https://dev.mysql.com/doc/refman/8.4/en/data-types.html)
- Verified with: MySQL 8.4 (`mysql2` client)

### <a id="application-considerations_sq-lite-version-3"></a>SQLite (Version 3)
- [DB Survey Query, Data Type maps](./src/dialects/sqlite3.ts): `dialect()` (survey & version queries), `joiBase` (DB Data Type -> JOI Validation), `toSchemaScalar` (-> GraphQL Schema), `toProtoScalar` (-> gRPC Proto Scalar)
- [Data Types](https://www.sqlite.org/datatype3.html)
- Verified with: SQLite 3.44 (`sqlite3` 5.1.7)
- Views: SQLite reports no type for a view's expression columns (`count(id) as n`). Filter values for those columns are compared as numbers when they are plain numbers (`2`, `-1`, `2.5`) and as text otherwise (`007`, `abc`), so `n.gte=2` works. Untyped columns in tables stay text.

### <a id="application-considerations_mssql"></a>MSSQL [SQL-Server]
- [DB Survey Query, Data Type maps](./src/dialects/mssql.ts): `dialect()` (survey & version queries), `joiBase` (DB Data Type -> JOI Validation), `toSchemaScalar` (-> GraphQL Schema), `toProtoScalar` (-> gRPC Proto Scalar)
- [Data Types](https://learn.microsoft.com/en-us/sql/t-sql/data-types/data-types-transact-sql)
- Verified with: SQL Server 2022 (`tedious` client)
- Paging: SQL Server only accepts an offset with an `ORDER BY`. When a page past the first is requested without `orderBy`, the service orders by the primary key, or, when there is no key (or for `distinct` and complex-resource queries, where only selected columns can be used), by the first selected column. Send `orderBy` for an order you control.

### <a id="application-considerations_redshift"></a>RedShift
- [DB Survey Query, Data Type maps](./src/dialects/redshift.ts): `dialect()` (survey & version queries), `joiBase` (DB Data Type -> JOI Validation), `toSchemaScalar` (-> GraphQL Schema), `toProtoScalar` (-> gRPC Proto Scalar)
- [Data Types](https://docs.aws.amazon.com/redshift/latest/dg/c_Supported_data_types.html)
- Verified with: the dialect's survey query and type maps against PostgreSQL 17.5 (no local Redshift exists)

### <a id="application-considerations_oracle"></a>Oracle
- [DB Survey Query, Data Type maps](./src/dialects/oracle.ts): `dialect()` (survey & version queries), `joiBase` (DB Data Type -> JOI Validation), `toSchemaScalar` (-> GraphQL Schema), `toProtoScalar` (-> gRPC Proto Scalar)
- [Data Types](https://docs.oracle.com/en/database/oracle/oracle-database/19/sqlqr/Data-Types.html)
- Verified with: Oracle Database Free 23 (`oracledb` thin mode)
- Note: Not all Oracle DB types are supported by the `oracledb` npm drivers (example: BFILE). This is an issue until knex extends `fetchAsString` to support these types. In the meantime, the app will run, but you should simply omit these fields from a response using the `|fields` context.

# <a id="application-configurations"></a>Application Configurations

## <a id="application-configurations_default-page-limit"></a>Default & Max Page Limit

The page limitation used as the default and max for any request to the server.

A request's `page` and `limit` must be whole numbers of 1 or more, on REST, GraphQL and gRPC alike. A `limit` above `paginationLimit` is capped at it. Anything else is rejected with a 400 (`context_errors`), GraphQL `BAD_USER_INPUT` or gRPC `INVALID_ARGUMENT`: zero, a negative number, a fraction or text. The error body names the rule, the value received and the cap:

```json
{
  "errorType": "context_errors",
  "error": [
    {
      "field": "limit",
      "error": "'limit' must be a whole number of 1 or more (received \"-1\"). Values above 250 are capped at 250."
    }
  ]
}
```

```
  const { App, logger, grpcService } = await ignite({
    db, metadata, paginationLimit: 250,
  });
```

## <a id="application-configurations_grpc_port"></a>`gRPC` Service Port

The port that the `gRPC` service will listen on.

```
  const { App, logger, grpcService } = await ignite({
    db, metadata, grpcPort: 50051,
  });
```

## <a id="application-configurations_permissions"></a>Permissions

##### [Video Overview](https://youtu.be/4ptSSnaqvqw)

Service permissions are managed via permissions objects defined at the system & resource levels:

- `systemPermissions` apply to all db resources published on service (REST & GraphQL).
- `resourcePermissions` can be used to modify/overide permissions set for system.

Below is an example of how to configure permissions for the service:

```js
import { ignite, initPostProcessing, permit } from "service-engine";

const systemPermissions = permit().none();

const resourcePermissions = {
  'public.some_table': permit().create().read().update().delete(),
  'some_schema.some_view_name': permit().read(),
  'some_schema.some_mat_view': permit().read(),
  // sqlite3 has no schemas
  'some_table': permit().create().read().update().delete(),
  'some_view_name': permit().read(),
}

const { App, logger, grpcService } = await ignite({
    db, metadata,
    systemPermissions,
    resourcePermissions,
});
```

## <a id="application-configurations_middleware"></a>Middleware

##### [Video Overview](https://youtu.be/AopYx2XM3yc)

Sometimes it can be useful to intercept an inbound query before submitting for processing. To accomplish this, this framework supports middleware -- which are a set of functions that take as `input` a **`query object`** and returns a new **`query object`** (that will still pass the validation).

This can be useful for appending submitted queries with additional search criteria deriving from the request **on-the-fly** -- like adding a partition key to a query or by appending a max bbox for a query using a geo point & zoom level.

Below is an example of how to configure permissions for the service:

```js
import { ignite, initPostProcessing } from "service-engine";

// other setup ...

// object keys are resource endpoints `${schema}_${db_resource}` that are listed in the OpenAPI3 docs at `/openapi`
const resourceSearchMiddleware = {
  public_accounts: item => ({
    ...item,
    partition_key: !!item.email ? item.email.toLowerCase()[0] : null,
  }),
}

const { App, logger, grpcService } = await ignite({
  db,
  metadata,
  resourceSearchMiddleware
});
```

**Middleware applies to searches only, by design.** It exists to append conditions that the data and API teams know how to derive, but that the teams calling the service don't know about: typically a partition key derived from other filters, or a default bounding box from a point and zoom level. It runs for searches on REST, GraphQL and gRPC, including the search behind a complex resource, and its conditions apply to the search's count too.

It does **not** run for:

- **keyed operations:** read, update and delete by primary key (`/record` on REST; `Read*`, `Update*`, `Delete*` on GraphQL and gRPC). A primary key already identifies a single row;
- **creates.**

It receives only the search's filters, not the request, its headers or the caller's identity. Don't use it to isolate callers from each other: a keyed read of a known id doesn't pass through it. That belongs in the [gateway](#design-philosophy_auth-in-the-gateway).

**List values differ by interface.** For multi-value operators (`in`, `not_in`, `range`, `not_range`, `geo_bbox`, `geo_radius`):

- **REST** values are text joined by the separator (`{ "id.in": "1,2" }`).
- **GraphQL and gRPC** values are arrays (`{ "id.in": [1, 2] }`), so an element that contains the separator is still one value.

Middleware that only adds conditions doesn't need to care.

## <a id="application-configurations_examples-of-middleware-functionality"></a>Examples of Middleware Functionality
```sh
# REST call to /public_accounts or
# GRAPHQL query SearchPublicAccounts

# before middleware applied (raw query)
{
  'email': 'clark.kent@dailyplanet.com'
}
# after middleware applied (transformed query)
{
  'email': 'clark.kent@dailyplanet.com',
  'partition_key': 'c'
}
```

## <a id="application-configurations_complex-resources-subqueries"></a>Complex Resources (subqueries)

##### [Video Overview@](https://youtu.be/rzhQlPAoVeI)

Subqueries & Aggregate functions in SQL are fully supported in this framework. The configuration of these features are a little clunky, but once setup they support the same common interfaces as all other resources (full validation, middleware support, REST query standards, OpenAPI generation, GraphqL support, etc).

The reason I describe them as _clunky_ is because you will often have to create a new view that matches that data structure of the query result you want to expose. This is because the validation and interface auto provisioning is based on the results of the **`dbSurveyQuery`**, which means if you want access to data in a particular format from a server resource (think `REST` endpoint)... it must be represented in that format in a table, view or materialized view.

The way I've built the feature is to define two (2) resources that exist in the **`dbSurveyQuery`** -- which means that validators have been provisioned.

You name the resources as follows:

- `topResourceName`
- `subResourceName`

The `subResourceName` is the real DB object that gets queried. The `topResourceName` is the result of any *grouping* && *aggregation* _functions_.

Below is an example of how to configure complex resources for the service:

```js
import { ignite, initPostProcessing } from "service-engine";

// other setup ...

const complexResources = [
  {
    topResourceName: 'cms_providers',
    subResourceName: 'cms_providers',
    calculatedFields: {
      address_city: 'LOWER(address_city)'
    },
  },
  {
    topResourceName: 'public_i001_city_state_entity_provider_n',
    subResourceName: 'cms_providers',
    groupBy: ['address_city','address_state','entity_type','provider_type'],
    calculatedFields: {
      n: 'count(npi)'
    },
  }
]

const { App, logger, grpcService } = await ignite({
  db,
  metadata,
  complexResources
});
```
In the first example `cms_providers` (schema: `cms` & view: `providers`) is named as both the `topResourceName` && `subResourceName`, which is fine as there are no aggregations resulting in changes to field names or data types. The use of *calculatedFields* is only used to transform the data within the confines of the original datatype of the field (notice the key name in `calculatedFields` hasn't changed from the original field). You would likely never do this, as a normal view would be a better place to store such a query -- but I've placed it here only to help highlight how the feature works.

In the second example, there are both **groupings** and **aggregation functions** that change the name and/or data type of the fields reported in the **`dbSurveyQuery`**. This is a problem because the result structure doesn't exist and won't be automatically provisioned as a validator.

To solve this.... I intentionally create a view that exists only for reference here in this complex query configuration. This resource, referenced as *topResourceName*,  `public_i001_city_state_entity_provider_n` is/could be a view I created specifically for the purpose of use in this complex resource (schema: `public` & view: `i001_city_state_entity_provider_n`). I use the `i`+`#` prefix to identify DB objects that "are not real".

##### **Permissions**: a complex resource only publishes search (its other operations would act on the top resource's table). Because it exposes the subresource's data, it is published only when the subresource is readable, unless the complex resource has its own permission entry, e.g. `resourcePermissions: { "public_i001_city_state_entity_provider_n:cms_providers": permit().read() }`, which publishes aggregates over a subresource that is itself hidden. Startup logs a warning for any complex resource held back by this rule.

##### **NOTE**: I know this is a bit clunky. I'll buy a beer for the person who comes up with something more elegant. But it works. And that's not nothing. :fire:

## <a id="application-configurations_redacted_fields"></a>Redacted Fields

In some situations, it may be useful to redact columns from database records -- while still maintaining the ability to support querying that dimension.

This feature works best when paired with a middleware function that would to derive query conditions from a submitted query on the fly.

A typical use is a **partition key**. The engineers who build against the service know the column exists, but it isn't advertised to everyone else:

| | Redacted field |
|---|---|
| Returned in responses | **Never**, on REST, GraphQL or gRPC. Selecting it (`\|fields=id,partition_key`) answers 400, the same error as a column that doesn't exist. This includes the `RETURNING` columns of create and update. |
| Published in OpenAPI, the GraphQL schema or the `.proto` | No |
| Filter on it: `partition_key=abc`, `partition_key.in=a,b` | **Yes** |
| Use it as a keyed-read condition: `/record?id=1&partition_key=abc` | **Yes** |
| Order by it: `\|orderBy=partition_key` | **Yes** |
| Set by middleware, as in the example below | **Yes** |
| Written on create / update | **Yes** |

Redaction hides a column from **output**; it is not access control. A caller who knows the name can still filter on it, so don't redact a column whose values must stay secret (a password hash, a token). Leave such a column out of the database view you publish instead.

Below is an example of how to redact fields for a given db resource:

```js
import { ignite, initPostProcessing } from "service-engine";

// other setup ...

// the fields below will be removed from api responses and not published in OpenAPI3, gRPC proto or GraphQL Schema BUT... can be used in queries
const redactedFields = {
    public_people: [
        'this',
        'that',
        'the_other',
        'partition_key',
    ],
};

// append the `partition_key` -- which has been redacted and the user doesnt know on the fly based on the query
const resourceSearchMiddleware = {
  public_people: query => ({
    ...query,
    partition_key: !!query.last_name
      ? query.last_name.toLowerCase().substring(0, 3)
      : null,
  }),
}

const { App, logger, grpcService } = await ignite({
  db, metadata,
  redactedFields,
  resourceSearchMiddleware
});
```

# <a id="application-recommendations"></a>Application Recommendations

## <a id="application-recommendations_database-postgre-sql"></a>Database | PostgreSQL

If you have the option -- I recommend PostgreSQL. Not only does it support [PostGIS](https://postgis.net/), but it's got great support for [table partitioning](https://www.postgresql.org/docs/12/indexes-partial.html) and [partial indexes](https://www.postgresql.org/docs/12/indexes-partial.html).
Additionally, a detail relevant to this project, PostgreSQL supports **returning** on [data manipulation](https://www.postgresql.org/docs/12/dml-returning.html) (CREATE + UPDATE) --  which means you'll get records back, including fields that the db created (like ids) upon creation.

MySQL & SQLite3 do not support this feature, and as a result `REST` Create & Update calls serve 201 no bodys. `GraphQL` and `gRPC` calls function in a similar manner.

## <a id="application-recommendations_change-management-db-migrations"></a>Change Management | DB Migrations

Database migrations (a.k.a. [Schema Migrations](https://en.wikipedia.org/wiki/Schema_migration)) are the best way to manage modifications to the DB state in deployed environments.

In environments above `development`, I would limit the creation of new db objects to the service account to be used by this service -- and I would remove permissions for destructive activies from standard users.

If engineers want to hack or iterate through some ideas, local is the place to do so. Once things get created and owned by the service account, an entire class of problems disappear.

## <a id="application-recommendations_soft-delete"></a>Soft Delete

Removing user data is dangerous.

If you give users features to delete records in bulk -- they'll misuse it. And if you give engineers permission to execute destructive operations in the DB -- they will use them.

`DELETE` always removes records. To keep records instead, use features the service already has; they work with whatever column your schema uses (`active`, `is_deleted`, `deleted_at`, `status`, ...), per resource, on REST, GraphQL and gRPC:

| Goal | How |
|---|---|
| Forbid permanent deletes on a resource | Leave `.delete()` out of its permission: `resourcePermissions: { public_users: permit().create().read().update() }` |
| "Delete" a record | Update its flag: `PUT /<app>/service/public_users/record?id=1` with `{ "active": false }` (or `UpdatePublicUsers` / gRPC `UpdatePublicUsers`) |
| Hide "deleted" records | A database view that filters them, published as its own resource (hides them from every operation). Or a [middleware](#application-configurations_middleware) that adds the condition (e.g. `active=true`): middleware applies to searches only, so a keyed read (`/record?id=…`) still returns a flagged record |
| Purge them later | An async worker that removes flagged records (also the right place to satisfy GDPR / CCPA erasure) |

##### **NOTE**: 1.x had an undocumented `ENABLE_HARD_DELETE=false` mode that flipped a hard-coded `active` column server-wide. It was removed in 2.0; setting it now stops the service at startup with instructions, so deletes can never silently become permanent.

## <a id="application-recommendations_health-probes"></a>Health Probes: `/healthz` vs `/readyz`

The service has two health endpoints because they answer different questions, and the platform reacts differently when each one fails:

| Endpoint | Question | Checks the database? | On failure, the platform should... |
|---|---|---|---|
| [`/healthz`](#rest-endpoints_health_check) (liveness) | Is the process up? | **No** | restart the container |
| [`/readyz`](#rest-endpoints_readiness_check) (readiness) | Can this instance serve traffic right now? | Yes, with a timeout | stop routing requests to it, and leave it running |

**Don't point a restart policy at `/readyz`.** During a database outage every instance fails readiness at once. If that restarts containers, the whole service restarts in a loop, the restarts can't fix the database, and every pod reconnects at once when it recovers. Kept separate, instances stay up and out of rotation with warm pools, and return within a second of the database coming back.

`/readyz` also stays `200` (status `degraded`) when the database is only slow or the connection pool is saturated, so a traffic spike can't take every instance out of rotation at the same time.

| Platform | Liveness / restart | Readiness / routing |
|---|---|---|
| Kubernetes | `livenessProbe` → `/healthz` | `readinessProbe` → `/readyz`, or a `grpc` probe on the gRPC port |
| Docker `HEALTHCHECK`, Swarm | `/healthz` (Swarm replaces unhealthy containers) | — |
| Docker Compose `depends_on: condition: service_healthy` | — | `/readyz`, so dependents wait until the database answers |
| AWS ECS container health check | `/healthz` (ECS replaces unhealthy tasks) | — |
| AWS ALB / NLB target group | — | `/readyz` |

The service image has `node` but not necessarily `curl`, so a Docker health check can use `fetch`:

```dockerfile
HEALTHCHECK --interval=10s --timeout=3s \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
```

When something misbehaves behind a load balancer, the [`x-served-by`](#rest-endpoints_served_by) header (and `hostname` in both health bodies) names the instance that answered, so you can find its logs without guessing.

#  <a id="rest-endpoints"></a>Key REST Endpoints

##### [Video Overview](https://youtu.be/sfmAO4pWC14)

## <a id="rest-endpoints_health_check"></a>Health Check (liveness)
**endpoint**: `/healthz`

A health check route is available at this endpoint. The response provides metadata for the service, the `hostname` of the instance, and some information about the DB dialect that is powering the server. It answers 200 whenever the process is up and **never checks the database**, so use it as the liveness probe: restarting a container can't fix a database outage.

## <a id="rest-endpoints_readiness_check"></a>Readiness Check
**endpoint**: `/readyz`

Answers whether this instance should receive traffic. It runs `select 1` with a timeout and reports the connection pool and the gRPC server:

| `status` | HTTP | When |
|---|---|---|
| `ready` | 200 | everything answers |
| `degraded` | 200 | the database is slower than `warnAfterMs`, or the pool is saturated. The instance stays in rotation, so a traffic spike can't take every instance out at once. |
| `not_ready` | 503 | the database errors or doesn't answer within `timeoutMs`, or the gRPC server stopped |

```json
{
  "status": "ready",
  "hostname": "orders-api-7d9f8c6b5-x2k4p",
  "serviceVersion": "2.0.0",
  "timestamp": 1764255998123,
  "uptimeMs": 86400512,
  "checks": {
    "database": { "status": "up", "latencyMs": 3, "dialect": "pg" },
    "pool": { "status": "up", "used": 2, "free": 8, "pending": 0, "max": 10 },
    "grpc": { "status": "up", "port": 50051 }
  }
}
```

A failing database check carries `error: { code, message }`, where `code` is one of `DB_UNREACHABLE`, `DB_TIMEOUT` or `POOL_SATURATED`. The message never contains hosts, users or database names; the full driver error is logged when readiness changes. Probes within `cacheMs` share one check.

```js
ignite({
  db, metadata,
  readiness: { timeoutMs: 2000, warnAfterMs: 500, cacheMs: 1000 }, // defaults
})
```

The gRPC port also serves the standard health service, `grpc.health.v1.Health` (`Check` and `Watch`), backed by the same check: `ready` and `degraded` answer `SERVING`, `not_ready` answers `NOT_SERVING`. The service names are `""` (the whole server) and `service.<AppShortName>`.

```yaml
# Kubernetes
livenessProbe:  { httpGet: { path: /healthz, port: 8080 } }
readinessProbe: { httpGet: { path: /readyz, port: 8080 } }
# or, for gRPC: readinessProbe: { grpc: { port: 50051 } }
```

## <a id="rest-endpoints_served_by"></a>`x-served-by` header

Every HTTP response, error responses included, carries `x-served-by: <hostname>`, and every gRPC response carries the same key as initial metadata. In Kubernetes the hostname is the pod name, in Docker the container id, so any response tells you which instance served it. On a public API this reveals internal instance names; turn it off with `ignite({ servedByHeader: false })`.

## <a id="rest-endpoints_open_api_3"></a>OpenAPI 3
**endpoint**: `/openapi`

OpenAPI3 definitions for the REST service are available at this endpoint.

## <a id="rest-endpoints_proto_file"></a>.proto file
**endpoint**: `/proto`

The contents of the `.proto` file that is needed to make gRPC calls to this service is available at this endpoint.

## <a id="rest-endpoints_graph_ql_sdl"></a>GraphQL SDL
**endpoint**: `/schema`

The GraphQL schema used by this service are available at this endpoint.

## Development Resources

**endpoint**: `/resources`  
**endpoint**: `/db_resources`  
**endpoint**: `/db_resources/raw`  

The resources above were used repeatedly during development to get an idea of that DB resources were being reported by the **`dbSurveyQuery`** and how they are being transformed for use by the *Resource* objects.

# <a id="development-notes"></a>Development Notes

## <a id="development-notes_node-versions"></a>Node Version

This package supports active Node.js LTS releases (`engines.node` is `>=24`). Development uses the current Active LTS, pinned in [`.nvmrc`](./.nvmrc):

```sh
nvm use   # node 26 (LTS "Lithium")
npm ci
```

The published build is CommonJS. A few dependencies are ESM-only and are loaded through Node's built-in `require(esm)` support, which is why Node 24+ is required.

## <a id="development-notes_scripts"></a>Scripts

```sh
npm run lint          # prettier --check + eslint
npm run lint:fix      # prettier --write + eslint --fix
npm run typecheck     # tsc --noEmit (includes tests)
npm test              # mocha + tsx: unit tests and the sqlite integration suite
npm run test:dialects # same, plus the integration suite on every dialect (see below)
npm run test:coverage # c8 coverage of the tsc-compiled tests; fails below 90%
npm run build         # tsc -> ./lib (tests excluded)
npm run bake          # lint:fix, typecheck, test, build
```

`src/tests/integration.spec.ts` boots `ignite()` against a seeded database and exercises the REST, GraphQL & gRPC interfaces end to end. `src/tests/database.spec.ts` pins the SQL generated for each supported dialect (including the PostGIS geo operations) and `src/tests/dialects.spec.ts` pins every database type mapping, so neither needs a running database.

### Testing every dialect

sqlite3 always runs. Postgres (with PostGIS), Redshift, MySQL, SQL Server and Oracle run against local containers:

```sh
npm run db:up            # start + prepare (macOS, Linux or Windows)
npm run test:dialects    # or SE_TEST_DIALECTS=pg,mysql2 npm test
npm run db:down          # remove the containers (db:status lists them)
```

`db:up` uses Apple's `container` runtime (`brew install container`, macOS 26+), Docker or Podman, whichever it finds first (macOS: container, docker, podman; Linux and Windows: docker, podman); set `CONTAINER_CLI` to choose. Postgres/PostGIS and SQL Server publish amd64 images only: Apple silicon runs them through Rosetta and Docker/Podman through their amd64 emulation (on arm64 Linux this needs qemu/binfmt). `node scripts/test-databases.mjs up --dry-run` prints the exact commands. Re-running `db:up` restarts stopped containers and waits until every database answers a query.

There is no local Redshift; the Redshift dialect (its `pg_catalog` survey query and knex's redshift compiler) is exercised against Postgres. Connections can be pointed elsewhere with `SE_TEST_<DIALECT>_HOST|PORT|USER|PASSWORD|DATABASE` (see `src/tests/fixtures/databases.ts`).

## <a id="development-notes_npm-link"></a>NPM Link

Developing this framework requires using `npm link` to add a local branch of this repo as a dependency for another project that implements it.

One one occasion, and for a reason I did't understand, the implementing project lost track of the local dependency. To resolve that I had to __unlink__ and __relink__ the dependency. If you are ever in a similar situation, the these steps should resolve the issue:

1. Delete the node_modules in both the dependency and the consumer module.
2. Run npm unlink --no-save [dependency-module]
3. re-link with the 2-link commands as per npm-link

Now I am able to fully test my unpublished module locally.

##### **REFERENCE:** [NPM Link Quick Start](https://medium.com/dailyjs/how-to-use-npm-link-7375b6219557)

## <a id="development-notes_file-watchers"></a>File Watchers

I use [nodemon](https://www.npmjs.com/package/nodemon) when developing locally to contineally restart the server upon saved changes. On occasion, and for unknown reasons, my system would report this error: 

>Error: ENOSPC: System limit for number of file watchers reached

After a little Sherlocking, I found a solution on [this medium post](https://medium.com/@bestafiko/npm-npm-start-error-enospc-system-limit-for-number-of-file-watchers-reached-bdc0eab0a159).

```sh
echo fs.inotify.max_user_watches=524288 | sudo tee -a /etc/sysctl.conf && sudo sysctl -p
```

## <a id="development-notes_publishing"></a>Publishing

Publishing new versions requires creating a tarball and pushing that NPM. For quick reference, here are the steps.

```sh
npm login # enter username & password
npm pack && npm publish
```


# <a id="related-projects"></a>Related projects:

## <a id="related-projects_node-implementation-public-docker-image"></a>Node Implementation & Public Docker Image 

##### [GitHub Repo](https://github.com/sudowing/service-engine-docker) 

If you would like to see what a node.js implementation looks like, or are looking for something easily forkable, I've built such an application that serves as the basis for the public Docker Image available on [Docker Hub](https://hub.docker.com/r/sudowing/service-engine).

## <a id="related-projects_forkable-service-template"></a>Forkable Service Template 
##### [GitHub Repo](https://github.com/sudowing/service-engine-template) 

Instead of having to actually implement this within a node app, you can simply skip that step and run the app as a Docker container, using the  public docker image.

The repo above is a minimalistic project that implements the public Docker Container -- containing only the resources unique to an implementation (metadata, migration files, middleware, complex resources, permissions and env vars).

## <a id="related-projects_local-db-development-guide"></a>Local DB Development Guide
##### [GitHub Repo](https://github.com/sudowing/guide-local-databases)

Developing this project required working with multiple DBs and learning to standup and load PostGIS.

There are several guides spread around the internet explaining how to run various DBs via containers, so I've simply aggregated the steps and publsihed them here.

Additionally, the process of loading spatial data into PostGIS was completely new to me. I have worked with these types of systems, benefiting greatly from the work of some awesome data folks, but I'd never been required to dive into that myself. **This project changed that.**

In [this repo](https://github.com/sudowing/guide-local-databases#postgis-local-development-guide)
I've included instructions on how to run PostGIS via a container **AND** I've provided the steps needed to load it. From downloading source material (shapefiles), to converting them to `SQL` insert statements and using the `CLI` to import the data -- every step is documented.

# <a id="video-walkthrough-setup-and-features"></a>Setup & Feature Video Walkthrough

A series of videos, showing how to configure the application and how several features work, have been published as a [playlist on YouTube](https://www.youtube.com/playlist?list=PLxiODQNSQfKOVmNZ1ZPXbPh6LeVDWtDRc).

Videos have been produced covering the following topics related to setup & Features:
- [GIS DB Setup & Load](https://youtu.be/UjvvPgdT_Y8)
- [Quick Start](https://youtu.be/zwpPLM5LPgo)
- [Insomnia Import](https://youtu.be/PzV19iHs-IU)
- [Key REST Endpoints](https://youtu.be/sfmAO4pWC14)
- [Permissions](https://youtu.be/4ptSSnaqvqw)
- [API Response Metadata](https://youtu.be/fjuTBT08ELE)
- [Query Context](https://youtu.be/wITo_oHjSvM)
- [SQL Operators](https://youtu.be/698lXrclFIs)
- [CRUD Operations](https://youtu.be/KUDqqlxb26M)
- [Debug Mode](https://youtu.be/LjRpv6JZxhI)
- [Complex Resources (subqueries & aggregate queries)](https://youtu.be/rzhQlPAoVeI)
- [Middleware & Redactions](https://youtu.be/AopYx2XM3yc)
- [GraphQL Playground and Geoqueries](https://youtu.be/8y5BMjHVRUA)
- [gRPC Service (CRUD & Geoqueries)](https://youtu.be/HFzwwLIqrfQ)
- [DB Schema Migrations](https://youtu.be/84D8_--K5cs)

# <a id="upgrading-to-2-0"></a>Upgrading to 2.0

`ignite()`, `initPostProcessing`, `permit`, `genNextMigrationName` and `modularMigration` take the same arguments as in 1.x, and REST URLs, GraphQL operations and gRPC services are unchanged. Breaking changes:

| Change | What to do |
|---|---|
| **Node.js >= 24** is required. | Upgrade Node (26 is the current LTS). |
| **PostGIS radius search measures meters.** 1.x searched about 1/10 of the requested distance. | Pass the real distance; remove any multiplier added to compensate. |
| **GraphQL error messages and codes.** Invalid requests: `"Bad request: <errorType>"` (code `BAD_USER_INPUT`). Database / server faults: `"Internal server error"` with code `INTERNAL_SERVER_ERROR` (was `BAD_USER_INPUT`). | Match on `extensions.code` or `extensions.detail.errorType`, not message text. |
| **gRPC status codes.** `INVALID_ARGUMENT`, `NOT_FOUND` or `INTERNAL` instead of always `UNKNOWN`. The `details` JSON is unchanged. | Replace checks for `UNKNOWN`. |
| **Generated `.proto` uses `optional`** where it used `required` (invalid in proto3). Field numbers and the wire format are unchanged. | Regenerate stubs from `/proto` when convenient; existing clients keep working. |
| **SQLite `boolean` columns are booleans** (OpenAPI `boolean`, GraphQL `Boolean`, proto `bool`) instead of numbers. Responses return `true`/`false` instead of `1`/`0`; values other than true/false (REST also takes `1`/`0`/`"1"`/`"0"`) are rejected. | Read booleans from SQLite responses; send `true`/`false` in GraphQL. gRPC clients on the old `.proto` keep working. |
| **`ENABLE_HARD_DELETE=false` (soft delete) was removed.** `DELETE` always removes records; setting the variable to a false value makes `ignite()` reject with `StartupError` code `SOFT_DELETE_REMOVED`. | Unset it. To keep records, remove delete permission for the resource and flag records with an update (see [Soft Delete](#application-recommendations_soft-delete)). |
| **Resources without a permitted operation are not published at all**: no GraphQL types, proto messages, OpenAPI entries or `/resources` / `/db_resources` listings. | Nothing, unless generated client code referenced types of resources it could never call. |
| **Complex resources publish search only**, and only when their subresource is readable, unless they have their own permission entry. | Complex resources over a hidden subresource: add `resourcePermissions: { "<top>:<sub>": permit().read() }` (startup logs a warning naming each one). Create / read / update / delete on a complex resource go to the top resource itself. |
| **Views and materialized views are read-only** unless they have their own permission entry. 1.x hid their writes in OpenAPI only. | To write through an updatable view (e.g. Postgres), grant it explicitly: `resourcePermissions: { "public_my_view": permit().crud() }`. |
| **Updating a row that doesn't exist reports it** (SQLite, MySQL, Oracle). REST answers `404` (was `204`) and GraphQL `{ success: false }` (was `{ success: true }`), matching Postgres and SQL Server and gRPC. | Treat 404 / `success: false` on update as "no such record". |
| **Postgres `bigint` is a GraphQL `String`** (was `Float`), as it already was on REST, gRPC, SQL Server and Redshift; `int4range` / `int8range` too. As `Float`, a `bigint` past 2^53 came back wrong (`9007199254740993` as `…992`), and reading, updating or deleting by a `bigint` key always failed (the key arrived as a number; the column validates as text). | Send and read `bigint` values as strings in GraphQL (`id: "42"`); regenerate typed GraphQL clients. |
| **gRPC JSON columns are `google.protobuf.Value`** (Postgres `json` / `jsonb` / `jsonpath`, MySQL `json`) instead of `google.protobuf.Struct`. A Struct can only hold an object, so arrays and scalars were mangled (`[1,2]` arrived as `{"0":1,"1":2}`) or lost (`5` arrived as `{}`). Input messages still take JSON as a string; geometry columns stay `Struct`. | Regenerate gRPC stubs from `/proto`; read JSON columns as a `Value` (an object arrives as `struct_value`). |
| **Middleware sees GraphQL / gRPC list values as arrays.** `in`, `range`, `geo_*` values from GraphQL and gRPC reach `resourceSearchMiddleware` as arrays (`{ "id.in": [1, 2] }`), not as text joined with the separator. Joining and re-splitting turned an element containing the separator into two values. REST is unchanged. | Middleware that reads list values from GraphQL / gRPC: handle arrays. |
| **Ambiguous or empty query values are rejected (400).** Before, each of these silently did something else:<br>• a filter repeated with a single-value operator (`handle=a&handle=b`) searched for the text `'a,b'`;<br>• a repeated `\|page`, `\|limit`, `\|separator` or `\|distinct` was taken as a list;<br>• an `orderBy` direction other than `asc` / `desc` sorted ascending;<br>• an empty number (`id=`) and an empty list item (`id.in=1,,2`, a GraphQL range missing a bound) searched for `0`.<br>A repeated `\|fields` / `\|orderBy` combines into one list, and `uppercase DESC` now works. | Send one value per single-value filter (or use `.in`), `asc` / `desc`, and no empty values. |
| **`page` and `limit` are validated.** They must be whole numbers of 1 or more; anything else is a 400 / `BAD_USER_INPUT` / `INVALID_ARGUMENT` whose message explains the rule. 1.x quietly used the defaults for `0` and text. A negative `limit` bypassed `paginationLimit` (SQLite returned every row; other databases failed with a 500), a negative `page` failed with a 500 (and over gRPC ended the process), and a fractional `page` returned half a page. A `limit` above the maximum is still capped. | Send whole numbers of 1 or more, or leave the keys out to get the defaults. |
| **Redacted fields can't be selected.** 1.x returned a redacted column to `\|fields=id,secret` (and in `RETURNING` columns), although redaction is meant to keep it out of every response. This now answers 400, the same error as an unknown column. Filtering, read conditions and `orderBy` on redacted columns are unchanged. | Nothing, unless a client read a redacted column through `\|fields`; if it must be readable, remove it from `redactedFields`. |
| **Startup failures reject `ignite()`** with a `StartupError` (`code`, `detail`) instead of calling `process.exit(1)`. Unhandled, the process still exits with code 1. `ignite()` resolves once the gRPC port is bound. | Optional: `catch` the `StartupError` to report or shut down cleanly. |

Also in 2.0: bugs that made some requests fail are fixed (see the [CHANGELOG](./CHANGELOG.md)), and the `separator` context option is spelled correctly everywhere (`seperator` still works).

New in 2.0, with nothing to change on upgrade:

- **A readiness check, [`/readyz`](#rest-endpoints_readiness_check).** It checks the database, the pool and gRPC, and the gRPC port serves the standard `grpc.health.v1` service.
- **`/healthz` stays the liveness check.** It's unchanged apart from a new `hostname` field.
- **An `x-served-by: <hostname>` header on every response.**

See [Health Probes](#application-recommendations_health-probes) for which one to use where.

#  <a id="versioning"></a>Versioning

[SemVer](http://semver.org/) is used for versioning. For the versions available, see the [tags on this repository](https://github.com/sudowing/service-engine/tags). 

#  <a id="license"></a>License

This project is licensed under the MIT License - see the [LICENSE.md](LICENSE.md) file for details
