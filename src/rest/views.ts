import { status as HTTP_STATUS } from "http-status";

import * as cnst from "../const";
import { genCountQuery } from "../database";
import * as ts from "../interfaces";
import { callComplexResource, publicationPolicy } from "../utils";

const j = JSON.stringify; // convience

const uniqueResource = (tail: string, pathname: string) =>
  pathname.endsWith(tail);

// can maybe add prefix to fn signature and use to parse out subquery payload
const separateQueryAndContext = (input) =>
  Object.entries(input).reduce(
    (query, [key, value]) => {
      const info = key.startsWith(cnst.PIPE) ? query.context : query.payload;
      info[key.replace(cnst.PIPE, "")] = value;
      return query;
    },
    { payload: {}, context: {}, apiType: "REST" } // apiType -- needed for correct queryContext parsing
  );

export const serviceView = ({
  operations,
  permissions,
  resourcesMap,
  dbResources,
  hardDelete,
  logger,
  db,
  supportsReturn,
}) => {
  const policy = publicationPolicy(permissions, dbResources);
  return async (ctx) => {
    const { reqId } = ctx.state;
    let records = null;

    // '/:category/:resource/record
    const { category, resource } = ctx.params;
    const method = ctx.method;
    const url = ctx.request.url;
    const record = uniqueResource("/record", ctx.path);

    const operation = operations.get(j({ method, record }));

    // the same publication policy as OpenAPI, GraphQL and gRPC
    const permit =
      !!operation &&
      resourcesMap.hasOwnProperty(resource) &&
      policy(resource)[operation];

    // only process for /service & /debug, resource && CRUD operation exists, and 404 trailing slashes.
    // `/record` routes need a primary key: without one an update/delete has
    // no key condition and would apply to every row (O24); GraphQL, gRPC and
    // OpenAPI already omit these operations for keyless resources
    if (
      (category !== "service" && category !== "debug") ||
      !operations.has(j({ method, record })) ||
      !permit ||
      !resourcesMap.hasOwnProperty(resource) ||
      (record && !resourcesMap[resource].meta.uniqueKeyComponents.length) ||
      uniqueResource("/record/", ctx.path) // no trailing slash
    ) {
      ctx.response.status = HTTP_STATUS.NOT_FOUND;
      ctx.response.body = cnst.SERVICE_RESOURCE_NOT_FOUND_BODY;
      return;
    }

    const stripKeys = (keys: string[], obj: object) =>
      Object.fromEntries(
        Object.entries(obj).filter(([key]) => !keys.includes(key))
      );

    // TODO: clean this mess up. can be much simplier I think
    const input = separateQueryAndContext(ctx.request.query);

    if (method !== "GET") {
      input.payload =
        method === "POST"
          ? ctx.request.body
          : {
              ...stripKeys(
                resourcesMap[resource].meta.uniqueKeyComponents,
                ctx.request.body
              ),
              ...input.payload, // keys are in payload --> sent from qs
            };
    }

    const payload:
      | ts.IParamsProcessBase
      | ts.IParamsProcessWithSearch
      | ts.IParamsProcessDelete = {
      ...input,
      requestId: reqId,
      // render the SQL only when asked for: `x-get-sql`, or the debug
      // category (which returns it)
      includeSql: category === "debug" || !!ctx.get(cnst.HEADER_GET_SQL),
    };

    if (operation === cnst.DELETE.toLowerCase()) {
      // fighting typescript a little here. a bit tired to work out the details
      // tslint:disable-next-line: no-string-literal
      payload["hardDelete"] = !!hardDelete;
    }

    const asyncServiceResponse = resourcesMap[resource].hasSubquery
      ? callComplexResource(resourcesMap, resource, operation, payload)
      : resourcesMap[resource][operation]({ ...payload });
    const serviceResponse = await asyncServiceResponse; // validation is now async!

    // do not report success (204) or try to get a count if the db call fails
    let dbCallSuccessful = true;

    // insert db, components
    if (serviceResponse.result) {
      if (ctx.get(cnst.HEADER_GET_SQL)) {
        ctx.set(cnst.HEADER_SQL, serviceResponse.result.sqlString);
      }

      if (category === "service") {
        try {
          const _records = await serviceResponse.result.sql;
          records = resourcesMap[resource].transformRecords(_records);
        } catch (err) {
          records = [
            {
              error: err,
              request_detail: {
                category,
                resource,
                method,
                record,
                reqId,
                operation,
                sql: serviceResponse.result.sql.toString(),
              },
            },
          ]; // put in array so `output` defined correcly with `record` ternary
          logger.error(records[0], cnst.DB_CALL_FAILED);
          ctx.response.status = HTTP_STATUS.INTERNAL_SERVER_ERROR;
          dbCallSuccessful = false;
        }

        if (
          dbCallSuccessful &&
          operation === "search" &&
          ctx.get(cnst.HEADER_GET_COUNT)
        ) {
          // TODO: instead of building new object `args` -- can prob just delete keys from `payload`
          const args = {
            ...payload,
            reqId,
            includeSql: false, // the count's SQL is never returned
          };

          const unsupportedSearchContextKeys = ["orderBy", "page", "limit"];
          unsupportedSearchContextKeys.forEach((key) => {
            if (args.context.hasOwnProperty(key)) {
              delete args.context[key];
            }
          });

          const _asyncServiceResponseCount = resourcesMap[resource].hasSubquery
            ? callComplexResource(resourcesMap, resource, operation, args)
            : resourcesMap[resource][operation](args);

          const { result: searchCountResult } =
            await _asyncServiceResponseCount;

          const sqlSearchCount = genCountQuery(db, searchCountResult.sql);
          const [{ count }] = await sqlSearchCount; // can/should maybe log this
          ctx.set(cnst.HEADER_COUNT, count);
        }
      }
      delete serviceResponse.result.sql;
    } else {
      ctx.response.status = HTTP_STATUS.BAD_REQUEST;
      ctx.response.body = serviceResponse;
      return;
    }

    let output;
    if (category === "service") {
      output = record
        ? Array.isArray(records)
          ? records[0]
          : { count: records } // unique resources that are not arrays are only delete
        : method !== "POST"
          ? records
          : Array.isArray(payload.payload)
            ? records
            : records[0];
    } else {
      // 'debug' only
      output = {
        now: Date.now(),
        reqId,
        url,
        record,
        method,
        category,
        resource,
        operation,
        input,
        serviceResponse,
      };
    }

    // not all dialects return data. for those that dont -- send 204 & NOBODY.
    // checked before the empty-output 404: some drivers (oracledb) report an
    // empty result for a successful single-record insert. `debug` never
    // writes, so it always returns its payload.
    if (
      category === "service" &&
      dbCallSuccessful &&
      !supportsReturn &&
      [cnst.CREATE.toLowerCase(), cnst.UPDATE.toLowerCase()].includes(operation)
    ) {
      ctx.status = HTTP_STATUS.NO_CONTENT;
      return;
    }

    if ([null, undefined].includes(output)) {
      ctx.status = HTTP_STATUS.NOT_FOUND;
      return;
    }

    ctx.response.body = output;
  };
};
