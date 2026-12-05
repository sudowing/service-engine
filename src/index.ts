import cors from "@koa/cors";
import { ApolloServer } from "@apollo/server";
import { createLogger } from "bunyan";
import knexPostgis from "knex-postgis";
import Koa from "koa";
import { bodyParser } from "@koa/bodyparser";
import compress from "koa-compress";
import { status as HTTP_STATUS } from "http-status";

import {
  SOFT_DELETE_REMOVED,
  STARTUP_FAILED,
  DEFAULT_PAGINATION_LIMIT,
  PERMIT_CRUD,
  DEFAULT_GRPC_PORT,
} from "./const";
import { author } from "./credit";
import { formatLegacyError, graphqlMiddleware } from "./graphql";
import {
  IObjectTransformerMap,
  IComplexResourceConfig,
  IObjectStringByGeneric,
  IServicePermission,
  IConfigServicePermission,
  IReadinessOptions,
} from "./interfaces";
import { HOSTNAME } from "./health";
import { prepRequestForService, servedBy } from "./middleware";
import { StartupError, prepare } from "./setup";

export { StartupError } from "./setup";
import {
  castBoolean,
  supportsReturnOnCreateAndUpdate,
  extractPermissions,
} from "./utils";

export {
  initPostProcessing,
  permit,
  genNextMigrationName,
  modularMigration,
} from "./utils";

export const ignite = async ({
  db,
  metadata,
  resourceSearchMiddleware,
  complexResources,
  systemPermissions,
  resourcePermissions,
  paginationLimit,
  grpcPort,
  redactedFields,
  readiness,
  servedByHeader = true,
}: {
  db: any;
  metadata: any;
  resourceSearchMiddleware?: IObjectTransformerMap;
  complexResources?: IComplexResourceConfig[];
  systemPermissions?: IServicePermission;
  resourcePermissions?: IObjectStringByGeneric<IServicePermission>;
  paginationLimit?: string | number;
  grpcPort?: string | number;
  redactedFields?: IObjectStringByGeneric<string[]>;
  /** `/readyz` and gRPC health thresholds */
  readiness?: IReadinessOptions;
  /** send `x-served-by: <hostname>` on every response (default true) */
  servedByHeader?: boolean;
}) => {
  // only if db is postgres. will have to alter for mysql etc
  const st = knexPostgis(db);

  const supportsReturn = supportsReturnOnCreateAndUpdate(
    db.client.config.client
  );

  const permissions: IConfigServicePermission = {
    systemPermissions: systemPermissions
      ? extractPermissions({ systemPermissions }).systemPermissions
      : PERMIT_CRUD,
    resourcePermissions: extractPermissions(resourcePermissions || {}),
  };

  // this is set here as it is used by the router && the openapi doc generator, gRPC and GraphQL
  metadata.appName = metadata.appShortName || "service-engine-app";
  metadata.routerPrefix = `/${metadata.appName}`;

  const logger = createLogger({
    name: metadata.appName,
    level: 0,
  });

  // soft delete was removed in 2.0 (bug O15). Refuse to start rather than
  // silently turning flag-flipping deletes into permanent ones.
  const { ENABLE_HARD_DELETE } = process.env;
  if (ENABLE_HARD_DELETE !== undefined && !castBoolean(ENABLE_HARD_DELETE)) {
    logger.fatal(
      { summary: "soft delete removed", detail: SOFT_DELETE_REMOVED },
      STARTUP_FAILED
    );
    throw new StartupError("SOFT_DELETE_REMOVED", SOFT_DELETE_REMOVED, {
      ENABLE_HARD_DELETE,
    });
  }

  const pageLimit = paginationLimit
    ? Number(paginationLimit)
    : DEFAULT_PAGINATION_LIMIT;

  const { appRouter, serviceRouter, AppModule, AppShortName, grpcService } =
    await prepare({
      db,
      st,
      metadata,
      logger,
      middleware: resourceSearchMiddleware,
      supportsReturn,
      complexResources,
      hardDelete: true,
      permissions,
      pageLimit,
      grpcPort: grpcPort || DEFAULT_GRPC_PORT,
      redactedFields: redactedFields || {},
      readiness: readiness || {},
      servedByHeader,
    });

  const { schema, context } = AppModule;
  const graphqlPath = `/${metadata.appName}/graphql/`;
  const apolloServer = Object.assign(
    new ApolloServer({
      schema,
      formatError: formatLegacyError,
      // apollo-server@2 had no CSRF prevention and served GET queries to any
      // client; keep that so existing GET consumers are not rejected
      csrfPrevention: false,
    }),
    // set by apollo-server-koa@2's applyMiddleware; kept for consumers
    { graphqlPath }
  );
  await apolloServer.start();

  const App = new Koa();
  // first, so every response carries it (404s and errors included)
  if (servedByHeader) App.use(servedBy(HOSTNAME));
  App.use(cors())
    .use(
      bodyParser({
        // koa-bodyparser@4 assigned `ctx.request.body = {}` for every method;
        // REST DELETE (and debug routes) read the body, so keep parsing them all
        parsedMethods: [
          "POST",
          "PUT",
          "PATCH",
          "DELETE",
          "GET",
          "HEAD",
          "OPTIONS",
        ],
        onError(err, ctx) {
          // want to log the error
          const message = "body parse error";

          logger.error({ err }, message);

          ctx.response.status = HTTP_STATUS.UNPROCESSABLE_ENTITY;
          ctx.response.body = {
            message,
            error: err,
          };

          // ctx.throw replaces the body set above with the plaintext message
          ctx.throw(HTTP_STATUS.UNPROCESSABLE_ENTITY, message);
        },
      })
    )
    .use(prepRequestForService(logger))
    .use(compress())
    .use(appRouter.routes())
    .use(appRouter.allowedMethods())
    .use(serviceRouter.routes())
    .use(serviceRouter.allowedMethods())
    .use(graphqlMiddleware(apolloServer, graphqlPath, context));

  // little self promotion for all my effort :+1:
  logger.info(author, `🤝 Let's do some work together!`);

  return { App, logger, apolloServer, AppShortName, grpcService };
};
