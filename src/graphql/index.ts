import { Readable } from "node:stream";

import { HeaderMap } from "@apollo/server";
import type { ApolloServer } from "@apollo/server";
import { makeExecutableSchema } from "@graphql-tools/schema";
import type { GraphQLFormattedError } from "graphql";
import { GraphQLJSON } from "graphql-scalars";
import type { Context, Middleware } from "koa";

import { SERVICE_VERSION } from "../const";
import {
  getFirstIfSeparated,
  genResourcesMap,
  transformNameforResolver,
  permitted,
} from "../utils";

import { makeServiceResolver } from "./resolvers";
import { gqlSchema } from "./schema";

export const gqlModule = async ({
  dbResources,
  Resources,
  toSchemaScalar,
  hardDelete,
  metadata,
  supportsReturn,
  permissions,
}) => {
  // resolvers are built. now just need to add gqlschema for complexResources
  const { typeDefsString, typeDefs } = await gqlSchema({
    dbResources,
    Resources,
    toSchemaScalar,
    metadata,
    supportsReturn,
    permissions,
  });

  const serviceResolvers = Resources
    // .filter(
    //   (item: any) => ![...item[1].name].includes(":")
    // ) // temp -- will remove when integrating complex into GraphQL
    .reduce(
      ({ Query, Mutation }, [name, resource]) => {
        const allow = permitted(permissions);
        const permit = {
          create: allow(name, "create"),
          read: allow(name, "read"),
          update: allow(name, "update"),
          delete: allow(name, "delete"),
          any: true,
        };
        permit.any =
          permit.create || permit.read || permit.update || permit.delete;

        const ResourceName = transformNameforResolver(name);
        const resourcesMap = genResourcesMap(Resources);

        const resolver = makeServiceResolver(resourcesMap)(
          resource,
          hardDelete,
          resource.supportsReturn
        );

        const output = {
          Query: {
            ...Query,
            [`Read${ResourceName}`]: resolver("read"),
            [`Search${ResourceName}`]: resolver("search"),
          },
          Mutation: {
            ...Mutation,
            [`Create${ResourceName}`]: resolver("create"),
            [`Update${ResourceName}`]: resolver("update"),
            [`Delete${ResourceName}`]: resolver("delete"),
          },
        };

        const keys = Object.values(
          dbResources[getFirstIfSeparated(name)]
        ).filter((item: any) => item.primarykey);

        // if resource lacks keys -- delete resolvers for unique records
        if (!keys.length) {
          delete output.Query[`Read${ResourceName}`];
          delete output.Mutation[`Update${ResourceName}`];
          delete output.Mutation[`Delete${ResourceName}`];
        } else {
          if (!permit.read) {
            delete output.Query[`Read${ResourceName}`];
          }
          if (!permit.update) {
            delete output.Mutation[`Update${ResourceName}`];
          }
          if (!permit.delete) {
            delete output.Mutation[`Delete${ResourceName}`];
          }
        }
        if (!permit.create) {
          delete output.Mutation[`Create${ResourceName}`];
        }
        if (!permit.read) {
          delete output.Query[`Search${ResourceName}`];
        }
        return output;
      },
      { Query: {}, Mutation: {} }
    );

  const appResolvers = {
    JSONB: GraphQLJSON,
    Query: {
      service_healthz(obj, args, context, info) {
        const { db_info, ...rest } = metadata;
        return {
          serviceVersion: SERVICE_VERSION,
          timestamp: Date.now(),
          metadata: rest,
          db_info,
        };
      },
    },
  };

  const resolvers = [appResolvers, serviceResolvers];

  // shape kept from the previous `GraphQLModule` ({ schema, context }) so
  // callers of `gqlModule` see the same interface
  const AppModule = {
    typeDefs,
    resolvers,
    schema: makeExecutableSchema({
      typeDefs,
      resolvers,
      // resolvers are generated for every operation and pruned by permission;
      // a few (e.g. Create* on read-only resources) can outlive their schema
      // field. graphql-modules ignored these, so do the same.
      resolverValidationOptions: { requireResolversToMatchSchema: "ignore" },
    }),
    context({ ctx }: { ctx: Context }) {
      const reqId = ctx.response.header["x-request-id"] || "uuidv4()";
      return {
        reqId,
      };
    },
  };

  return {
    AppModule,
    typeDefsString,
  };
};

/**
 * @description Apollo Server 2 nested an error's custom extensions (and, in
 * non-production, its stacktrace) under `extensions.exception`. Apollo
 * Server 4+ flattened that. Clients written against earlier releases may read
 * either location, so the legacy `exception` mirror is restored here.
 * @param {GraphQLFormattedError} formatted
 * @returns {GraphQLFormattedError}
 */
export const formatLegacyError = (
  formatted: GraphQLFormattedError
): GraphQLFormattedError => {
  const { code, stacktrace, ...rest } = (formatted.extensions || {}) as Record<
    string,
    unknown
  >;
  return {
    ...formatted,
    extensions: {
      ...rest,
      code,
      exception: { ...rest, ...(stacktrace ? { stacktrace } : {}) },
    },
  };
};

export const APOLLO_HEALTH_CHECK_PATH = "/.well-known/apollo/server-health";

/**
 * @description Koa handler for a started Apollo Server, built on Apollo's
 * public `executeHTTPGraphQLRequest` integration API. (The official
 * `@as-integrations/koa` is ESM-only, which would load a second, ESM copy of
 * `@apollo/server` alongside this CommonJS build, and it still relies on the
 * deprecated `url.parse`.)
 * @param {ApolloServer<any>} apolloServer
 * @param {(arg: { ctx: Context }) => any} context
 * @returns {Middleware}
 */
export const apolloKoaHandler =
  (
    apolloServer: ApolloServer<any>,
    context: (arg: { ctx: Context }) => any
  ): Middleware =>
  async (ctx) => {
    if (ctx.method === "POST" && !ctx.request.body) {
      ctx.status = 500;
      ctx.body =
        "`ctx.request.body` is not set; a body parser must run before the GraphQL middleware.";
      return;
    }

    const headers = new HeaderMap();
    for (const [key, value] of Object.entries(ctx.headers)) {
      if (value !== undefined) {
        headers.set(key, Array.isArray(value) ? value.join(", ") : value);
      }
    }

    const response = await apolloServer.executeHTTPGraphQLRequest({
      httpGraphQLRequest: {
        method: ctx.method.toUpperCase(),
        headers,
        search: ctx.querystring ? `?${ctx.querystring}` : "",
        body: ctx.request.body,
      },
      context: async () => context({ ctx }),
    });

    if (response.body.kind === "complete") {
      ctx.body = response.body.string;
    } else {
      // incremental delivery (@defer / @stream)
      ctx.body = Readable.from(response.body.asyncIterator);
    }
    if (response.status !== undefined) {
      ctx.status = response.status;
    }
    for (const [key, value] of response.headers) {
      ctx.set(key, value);
    }
  };

/**
 * @description Mounts an Apollo Server (v5) on koa exactly where
 * `apollo-server-koa@2`'s `applyMiddleware` used to: an exact match on
 * `path` (trailing slash included), `OPTIONS` answered with a bare 204, and
 * the `/.well-known/apollo/server-health` check.
 * @param {ApolloServer<any>} apolloServer must already be started
 * @param {string} path
 * @param {(arg: { ctx: Context }) => any} context
 * @returns {Middleware}
 */
export const graphqlMiddleware = (
  apolloServer: ApolloServer<any>,
  path: string,
  context: (arg: { ctx: Context }) => any
): Middleware => {
  apolloServer.assertStarted("graphqlMiddleware()");
  const handler = apolloKoaHandler(apolloServer, context);

  return async (ctx, next) => {
    if (ctx.path === APOLLO_HEALTH_CHECK_PATH) {
      // apollo-server-koa@2 set application/health+json, but assigning an
      // object body made koa@2 respond as application/json; keep the latter
      ctx.body = { status: "pass" };
      return;
    }
    if (ctx.path !== path) {
      return next();
    }
    if (ctx.method === "OPTIONS") {
      ctx.status = 204;
      ctx.body = "";
      return;
    }
    return handler(ctx, next);
  };
};
