import Router from "@koa/router";

import * as cnst from "../const";
import { gqlModule } from "../graphql";
import { HOSTNAME } from "../health";

import { genResourcesMap, publicationPolicy } from "../utils";

import { genDatabaseResourceOpenApiDocs } from "./openapi";
import { serviceView } from "./views";

const j = JSON.stringify; // convience
const operations = new Map();
operations.set(j({ method: "POST", record: false }), "create");
operations.set(j({ method: "GET", record: false }), "search");
operations.set(j({ method: "PUT", record: true }), "update");
operations.set(j({ method: "DELETE", record: true }), "delete");
operations.set(j({ method: "GET", record: true }), "read");

export const serviceRouters = async ({
  db,
  st,
  logger,
  metadata,
  validators,
  dbResources,
  dbResourceRawRows,
  Resources,
  toSchemaScalar,
  protoString,
  hardDelete,
  supportsReturn,
  permissions,
  checkReadiness,
}: any) => {
  const appRouter = new Router();
  const serviceRouter = new Router({
    prefix: metadata.routerPrefix,
  });

  const ResourceReports = Resources.map(([name, resource]) => [
    name,
    resource.report,
  ]);

  // these two below are very similar.  difference is one returns only the `.report`
  const resourcesMap = genResourcesMap(Resources);
  // listings describe only what is published
  const policy = publicationPolicy(permissions, dbResources);
  const published = (name: string) => policy(name).any;
  const resourcesReports = Object.fromEntries(
    Resources.filter(([name]) => published(name)).map(
      ([name, _Resource]: any) => [name, _Resource.report]
    )
  );

  const apiDocs = await genDatabaseResourceOpenApiDocs({
    db,
    st,
    logger,
    metadata,
    validators,
    dbResources,
    ResourceReports,
    debugMode: false,
    supportsReturn,
    permissions,
  });
  const apiDocsDebug = await genDatabaseResourceOpenApiDocs({
    db,
    st,
    logger,
    metadata,
    validators,
    dbResources,
    ResourceReports,
    debugMode: true,
    supportsReturn,
    permissions,
  });

  const { typeDefsString } = await gqlModule({
    dbResources,
    Resources,
    toSchemaScalar,
    hardDelete,
    metadata,
    supportsReturn,
    permissions,
  });

  appRouter.get("/proto", async (ctx) => {
    ctx.response.body = protoString;
  });

  appRouter.get("/schema", async (ctx) => {
    ctx.response.body = typeDefsString;
  });

  // liveness: the process is up. Never checks the database, so an outage
  // takes instances out of rotation (`/readyz`) instead of restarting them
  appRouter.get("/healthz", (ctx) => {
    const { db_info, ...rest } = metadata;
    ctx.response.body = {
      serviceVersion: cnst.SERVICE_VERSION,
      hostname: HOSTNAME,
      timestamp: Date.now(),
      metadata: rest,
      db_info,
    };
  });

  // readiness: 200 for ready / degraded, 503 for not_ready
  appRouter.get("/readyz", async (ctx) => {
    const report = await checkReadiness();
    ctx.set("Cache-Control", "no-store");
    ctx.response.status = report.status === "not_ready" ? 503 : 200;
    ctx.response.body = report;
  });

  appRouter.get("/openapi", async (ctx) => {
    const { debug } = ctx.request.query;
    const docs = debug ? apiDocsDebug : apiDocs;
    ctx.response.body = docs;
  });

  appRouter.get("/db_resources", async (ctx) => {
    const resource = ctx.request.query.resource as string; // little helper functionality to speed debugging
    const publishedResources = Object.fromEntries(
      Object.entries(dbResources).filter(([name]) => published(name))
    );
    ctx.response.body =
      resource && publishedResources[resource]
        ? { [resource]: publishedResources[resource] }
        : publishedResources;
  });

  const publishedRawRows = dbResourceRawRows.filter(
    ({ resource_schema, resource_name }) =>
      published(`${resource_schema}_${resource_name}`)
  );
  appRouter.get("/db_resources/raw", async (ctx) => {
    ctx.response.body = publishedRawRows;
  });

  appRouter.get("/resources", async (ctx) => {
    ctx.response.body = resourcesReports;
  });

  const resourceView = serviceView({
    operations,
    permissions,
    resourcesMap,
    dbResources,
    hardDelete,
    logger,
    db,
    supportsReturn,
  });

  serviceRouter.get("/:category/:resource", resourceView);
  serviceRouter.post("/:category/:resource", resourceView);

  serviceRouter.get("/:category/:resource/record", resourceView);
  serviceRouter.post("/:category/:resource/record", resourceView);
  serviceRouter.put("/:category/:resource/record", resourceView);
  serviceRouter.delete("/:category/:resource/record", resourceView);

  return { appRouter, serviceRouter };
};
