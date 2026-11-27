import { ApolloServerErrorCode } from "@apollo/server/errors";
import { GraphQLError } from "graphql";

import { NON_RETURNING_SUCCESS_RESPONSE } from "../const";
import { genCountQuery } from "../database";
import { IServiceResolverResponse, IClassResourceMap } from "../interfaces";
import {
  contextTransformer,
  callComplexResource,
  extractSelectedFields,
  gqlParsePayload,
  normalizeContextAliases,
} from "../utils";

const apiType = "GRAPHQL";

// GraphQL errors carrying the service response (`detail`) and request id.
// Invalid requests use BAD_USER_INPUT; database / server faults use
// INTERNAL_SERVER_ERROR (1.x labelled both BAD_USER_INPUT).
const serviceError =
  (code: ApolloServerErrorCode) =>
  (message: string, extensions: Record<string, any>) =>
    new GraphQLError(message, { extensions: { ...extensions, code } });
const badRequest = serviceError(ApolloServerErrorCode.BAD_USER_INPUT);
const internalError = serviceError(ApolloServerErrorCode.INTERNAL_SERVER_ERROR);
export const makeServiceResolver =
  (resourcesMap: IClassResourceMap) =>
  (resource, hardDelete: boolean, supportsReturn: boolean) =>
  (operation: string) =>
  async (obj, args, ctx, info) => {
    const reqId = ctx.reqId || "reqId no issued";
    const defaultInput = {
      payload: {},
      context: {},
      options: {},
      subquery: {},
    };

    const input = { ...defaultInput, ...args };
    const { payload, options, keys, subquery } = input;
    const context = normalizeContextAliases(input.context);

    const selected = extractSelectedFields(info);
    const { props } = selected;
    let { fields } = selected;
    const callDatabase = props.includes("data");

    if (!supportsReturn && ["create", "update"].includes(operation)) {
      fields = [];
    }
    context.fields = fields;

    if (context.orderBy) {
      context.orderBy = contextTransformer("orderBy", context.orderBy);
    }

    const query = {
      // render the SQL only when the `sql` field is selected
      includeSql: props.includes("sql"),
      payload:
        operation === "update"
          ? { ...payload, ...keys }
          : operation === "search"
            ? gqlParsePayload(payload, context.separator)
            : payload,
      context,
      requestId: reqId,
      apiType,
      hardDelete,
    };

    const subPayload = {
      ...subquery, // subquery has `payload` & `context` keys. needs to be typed
      requestId: reqId,
      apiType,
    };

    const _serviceResponse = resource.hasSubquery
      ? callComplexResource(
          resourcesMap,
          resource.name,
          operation,
          query,
          subPayload
        )
      : resource[operation](query);

    const serviceResponse = await _serviceResponse;

    if (serviceResponse.result) {
      try {
        const sql = serviceResponse.result.sqlString;
        const _records = callDatabase ? await serviceResponse.result.sql : [];
        const data =
          !supportsReturn && ["create", "update"].includes(operation)
            ? operation === "update"
              ? [NON_RETURNING_SUCCESS_RESPONSE]
              : NON_RETURNING_SUCCESS_RESPONSE
            : resource.transformRecords(_records);

        // TODO: add error logging and `dbCallSuccessful` type flag (like in routers) to prevent count if db call failed

        // update & delete will one day support search query for bulk mutation (already supported in the class I think)
        const singleRecord = ["read", "update"].includes(operation); // used to id if response needs to pluck first item in array

        delete serviceResponse.result.sql;
        delete serviceResponse.result.sqlString; // returned as `sql`
        const debug: any = {
          now: Date.now(),
          reqId,
          input: {
            payload,
            context,
            options,
          },
          serviceResponse,
        };

        if (subquery) {
          debug.input.subPayload = subPayload;
        }

        // send count as additional field
        const response: IServiceResolverResponse = {
          data: singleRecord ? (data.length ? data[0] : null) : data,
          sql,
          debug,
        };

        if (callDatabase && operation === "search" && options.count) {
          // later could apply to update & delete

          const {
            separator,
            notWhere,
            statementContext,
            distinct,
            fields: _fields,
          } = query.context;
          query.context = {
            separator,
            notWhere,
            statementContext,
            distinct,
            fields: _fields,
          };
          query.includeSql = false; // the count's SQL is never returned

          const _searchCountResult = resource.hasSubquery
            ? callComplexResource(
                resourcesMap,
                resource.name,
                operation,
                query,
                subPayload
              )
            : resource[operation](query);

          const { result: searchCountResult } = await _searchCountResult; // validation is now async!

          const sqlSearchCount = genCountQuery(
            resource.db,
            searchCountResult.sql
          );

          const [{ count }] = await sqlSearchCount; // can/should maybe log this

          response.count = count;
        }

        return response;

        // if single record searched and not returned -- 404
        // if ([null, undefined].includes(output)) {
      } catch (err) {
        // a failed db call leaves the live knex query on the response; it is
        // circular and broke serialization (HTTP 500 instead of this error)
        if (serviceResponse.result) {
          delete serviceResponse.result.sql;
        }
        resource.logger.error(
          { reqId, resource: resource.name, operation, err },
          "graphql resolver error"
        );
        throw internalError("Internal server error", {
          detail: serviceResponse,
          reqId,
        });
      }
    } else {
      // e.g. "Bad request: validation_error" / "Bad request: context_errors"
      throw badRequest(`Bad request: ${serviceResponse.errorType}`, {
        detail: serviceResponse,
        reqId,
      });
    }
  };
