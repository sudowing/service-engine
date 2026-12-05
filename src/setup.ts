import { pascalCase } from "change-case";
import * as grpc from "@grpc/grpc-js";

import { Resource } from "./class";
import {
  STARTUP_FAILED,
  BAD_CONFIG_COMPLEX_RESOURCE,
  BAD_GRPC_BIND,
  INVALID_GRAPHQL_SCHEMA,
  UNSUPPORTED_CHARACTER_IN_DB,
} from "./const";
import { aggregationFnBuilder } from "./database";
import { getDatabaseResources } from "./dialects";
import { IGrpcState, TDatabaseResources } from "./interfaces";

import { gqlModule } from "./graphql";
import { grpcHealthService, readinessCheck, withServedBy } from "./health";
import { grpcModule } from "./grpc";
import { withErrorGuard } from "./grpc/methods";
import { packageDefinitionFromString } from "./grpc/proto";
import { serviceRouters } from "./rest";

import {
  genDatabaseResourceValidators,
  permitted,
  publicationPolicy,
  resourceNameCollisions,
} from "./utils";

/**
 * @description Raised when ignite() cannot start: a db name GraphQL cannot
 * represent, a complexResources entry that references a missing resource,
 * or a gRPC port that cannot be bound. 1.x logged a fatal event and called
 * process.exit(1); the fatal event is still logged.
 */
export class StartupError extends Error {
  constructor(
    // UNSUPPORTED_CHARACTER_IN_DB | BAD_CONFIG_COMPLEX_RESOURCE | BAD_GRPC_BIND
    public readonly code: string,
    message: string,
    public readonly detail: Record<string, unknown>
  ) {
    super(message);
    this.name = "StartupError";
  }
}

export const prepare = async ({
  db,
  st,
  metadata,
  logger,
  middleware,
  supportsReturn,
  complexResources,
  hardDelete,
  permissions,
  pageLimit,
  grpcPort,
  redactedFields,
  readiness = {},
  servedByHeader = true,
}: any) => {
  // these are specific to the db engine version
  const {
    dbSurveyQuery,
    versionQuery,
    joiBase,
    toSchemaScalar,
    toProtoScalar,
    dbGeometryColumns,
  } = getDatabaseResources({
    db,
  });

  const getRows = (item) => (item.hasOwnProperty("rows") ? item.rows : item);

  const [dbResourceRawRows, dbVersionRawRows] = await Promise.all([
    db.raw(dbSurveyQuery),
    db.raw(versionQuery),
  ]).then((payload: any) => payload.map(getRows));

  metadata.db_info = {
    dialect: db.client.config.client,
    version: dbVersionRawRows[0].db_version,
    pageLimit,
  };

  const fields = ["resource_schema", "resource_name", "resource_column_name"];

  const REGEX_LEGAL_SDL = /[0-9a-zA-Z_]+/g;
  const flagNonSupportedSchemaChars = (record) =>
    Object.entries(record).filter(([key, value]) => {
      return (
        fields.includes(key) &&
        value.toString().length &&
        // more than one run of legal characters (e.g. "bad-name"), or none at
        // all (e.g. "-": match() returns null, which used to crash here)
        (value.toString().match(REGEX_LEGAL_SDL) || []).length !== 1
      );
    }).length > 0;

  // resources with no permitted operation are never published (no GraphQL
  // types, proto messages or routes), so their names cannot break the
  // schema: `permit().none()` is the documented way to keep an unsupported
  // name out of the service. Resources a complex resource uses are still
  // checked, as it can publish their input types.
  const allow = permitted(permissions);
  const usedByComplexResources = new Set(
    (complexResources || []).flatMap(({ topResourceName, subResourceName }) => [
      topResourceName,
      subResourceName,
    ])
  );
  const unpublished = ({ resource_schema, resource_name }) => {
    const name = `${resource_schema}_${resource_name}`;
    return (
      !usedByComplexResources.has(name) &&
      !["create", "read", "update", "delete"].some((op) => allow(name, op))
    );
  };
  const problemResources = dbResourceRawRows
    .filter((row) => !unpublished(row))
    .filter(flagNonSupportedSchemaChars);
  if (problemResources.length) {
    logger.fatal(
      {
        summary: "unsupported character breaking GraphqL Schema",
        detail: UNSUPPORTED_CHARACTER_IN_DB,
        problemResources,
        fieldsOfConcern: fields,
      },
      STARTUP_FAILED
    );
    throw new StartupError(
      "UNSUPPORTED_CHARACTER_IN_DB",
      UNSUPPORTED_CHARACTER_IN_DB,
      { problemResources, fieldsOfConcern: fields }
    );
  }

  const { validators, dbResources } = await genDatabaseResourceValidators({
    db,
    dbResourceRawRows,
    joiBase,
  });

  // once validators have been created -- remove any redacted fields.
  // prevents publication to GraphQL, gRPC & REST responses.
  Object.entries(redactedFields).forEach(
    ([resourceName, columns]: [string, string[]]) => {
      columns.forEach((column) => {
        if (dbResources[resourceName] && dbResources[resourceName][column]) {
          delete dbResources[resourceName][column];
        }
      });
    }
  );

  // two resources can publish the same name (`a_b.c` and `a.b_c` are both
  // `a_b_c`). An edge case: warn and carry on (P16)
  for (const collision of resourceNameCollisions(dbResourceRawRows)) {
    logger.warn(
      collision,
      `resource name collision: ${collision.resources.join(" and ")} are both published as "${collision.publishedName}". Queries go to ${collision.used} and the columns of all of them are merged. Rename one, or keep it out of the service with permissions.`
    );
  }

  const mapSchemaResources = dbResourceRawRows.reduce(
    (resourceMap, { resource_schema, resource_name }) => ({
      ...resourceMap,
      [`${resource_schema}_${resource_name}`]: {
        resource_schema,
        resource_name,
      },
    }),
    {}
  );

  let geoFields = {};
  if (dbGeometryColumns && mapSchemaResources.public_geometry_columns) {
    const _results = await db.raw(dbGeometryColumns);
    const geoRows = _results.hasOwnProperty("rows") ? _results.rows : _results;

    const fn = (accum, { type, srid, ...curr }) => {
      const resourceName = `${curr.resource_schema}_${curr.resource_name}`;
      if (!accum[resourceName]) {
        accum[resourceName] = {};
      }
      accum[resourceName][curr.resource_column_name] = {
        type,
        srid,
      };
      return accum;
    };

    geoFields = geoRows.reduce(fn, {});
  }

  // this has other uses -- needs to be isolated
  const Resources = Object.entries(validators).map(
    ([name, validator]: TDatabaseResources) => [
      name,
      new Resource({
        db,
        st,
        logger,
        name,
        validator,
        schemaResource: mapSchemaResources[name],
        middlewareFn:
          middleware && middleware[name] ? middleware[name] : undefined,
        geoFields: geoFields[name] || undefined,
        supportsReturn,
        pageLimit,
        redactedFields: redactedFields[name] || [],
      }),
    ]
  );

  // build the complex resources based on the provided configs
  (complexResources || []).forEach(
    ({ topResourceName, subResourceName, calculatedFields, groupBy }) => {
      // confirm they exist else
      if (!dbResources[topResourceName] || !dbResources[subResourceName]) {
        logger.fatal(
          {
            summary: "bad configuration",
            detail: BAD_CONFIG_COMPLEX_RESOURCE,
            complex_query: { topResourceName, subResourceName },
          },
          STARTUP_FAILED
        );
        throw new StartupError(
          "BAD_CONFIG_COMPLEX_RESOURCE",
          BAD_CONFIG_COMPLEX_RESOURCE,
          { complex_query: { topResourceName, subResourceName } }
        );
      }

      const name = `${topResourceName}:${subResourceName}`;
      Resources.push([
        name,
        new Resource({
          db,
          st,
          logger,
          name,
          validator: validators[topResourceName],
          schemaResource: mapSchemaResources[topResourceName],
          middlewareFn:
            middleware && middleware[name] ? middleware[name] : undefined,
          subResourceName,
          aggregationFn: aggregationFnBuilder(db)(calculatedFields, groupBy),
          geoFields: geoFields[name] || undefined,
          supportsReturn,
          pageLimit,
          // a complex resource renders its top resource's columns, so it
          // inherits the top's redactions (plus its own `top:sub` entry).
          // Without them a column redacted on the top resource could be
          // returned through the complex resource, and OpenAPI generation
          // crashed looking it up (P10)
          redactedFields: [
            ...new Set([
              ...(redactedFields[topResourceName] || []),
              ...(redactedFields[name] || []),
            ]),
          ],
        }),
      ]);
    }
  );

  // complex resources expose their subresource's data: without their own
  // permission entry they are only published when the subresource is
  const policy = publicationPolicy(permissions, dbResources);
  for (const [resourceName] of Resources) {
    const name = resourceName as string;
    if (!name.includes(":") || policy(name).search) continue;
    const subResource = name.split(":")[1];
    if (
      permissions.resourcePermissions[name] === undefined &&
      permitted(permissions)(name, "read") &&
      !policy(subResource).search
    ) {
      logger.warn(
        { complexResource: name, subResource },
        `complex resource not published: its subresource is not readable. Grant it explicitly to publish it: resourcePermissions: { "${name}": permit().read() }`
      );
    }
  }

  // built once: the schema Apollo executes and the SDL served at /schema
  const { AppModule, typeDefsString } = await gqlModule({
    dbResources,
    Resources,
    toSchemaScalar,
    hardDelete,
    metadata,
    supportsReturn,
    permissions,
  }).catch((err) => {
    if (err?.code !== "INVALID_GRAPHQL_SCHEMA") throw err;
    logger.fatal(
      {
        summary: "invalid GraphQL schema",
        detail: INVALID_GRAPHQL_SCHEMA,
        error: err.message,
        sdl: err.sdl,
      },
      STARTUP_FAILED
    );
    throw new StartupError("INVALID_GRAPHQL_SCHEMA", INVALID_GRAPHQL_SCHEMA, {
      error: err.message,
    });
  });

  const AppShortName = pascalCase(metadata.appShortName);

  const { protoString, grpcMethods } = await grpcModule({
    dbResources,
    Resources,
    toProtoScalar,
    hardDelete,
    metadata,
    supportsReturn,
    permissions,
    AppShortName,
    logger,
  });

  // readiness: `/readyz` and grpc.health.v1 share one check
  const grpcState: IGrpcState = { port: grpcPort, serving: false };
  const checkReadiness = readinessCheck({
    db,
    logger,
    grpcState,
    options: readiness,
  });

  const { appRouter, serviceRouter } = await serviceRouters({
    db,
    st,
    logger,
    metadata,
    validators,
    dbResources,
    dbResourceRawRows,
    Resources,
    protoString,
    typeDefsString,
    hardDelete,
    supportsReturn,
    permissions,
    checkReadiness,
  });

  // setup grpc service

  // built from the proto text in memory: nothing is written to disk. It
  // used to write `service.proto` into the package's own directory and load
  // it back, which fails on a read-only filesystem (EROFS) and races between
  // processes sharing one install (P14)
  const packageDefinition = packageDefinitionFromString(protoString);
  const protoService = grpc.loadPackageDefinition(packageDefinition).service;
  const grpcService = new grpc.Server();
  const health = grpcHealthService(checkReadiness, [
    "",
    `service.${AppShortName}`,
  ]);
  // every handler is guarded against escaping errors (P3)
  const handlers = (methods) => {
    const guarded = withErrorGuard(methods, logger);
    return servedByHeader ? withServedBy(guarded) : guarded;
  };
  grpcService.addService(
    protoService[AppShortName].service,
    handlers(grpcMethods)
  );
  grpcService.addService(health.service, handlers(health.implementation));
  // ignite() resolves once the port is bound (grpc-js >= 1.10 starts serving
  // on bind; Server#start() is deprecated), and rejects if it cannot be
  await new Promise<void>((resolve, reject) =>
    grpcService.bindAsync(
      `0.0.0.0:${grpcPort}`,
      grpc.ServerCredentials.createInsecure(),
      (err, port) => {
        if (!err) {
          grpcState.port = port;
          grpcState.serving = true;
          return resolve();
        }
        logger.fatal(
          {
            summary: "gRPC service not bound to port",
            detail: BAD_GRPC_BIND,
            error: err,
            port,
          },
          STARTUP_FAILED
        );
        reject(
          new StartupError("BAD_GRPC_BIND", BAD_GRPC_BIND, {
            port: grpcPort,
            error: err,
          })
        );
      }
    )
  );

  // readiness reports gRPC down once the consumer shuts the server down
  for (const method of ["tryShutdown", "forceShutdown"] as const) {
    const original = grpcService[method].bind(grpcService);
    grpcService[method] = ((...args: any[]) => {
      grpcState.serving = false;
      return (original as any)(...args);
    }) as any;
  }

  return { appRouter, serviceRouter, AppModule, AppShortName, grpcService };
};
