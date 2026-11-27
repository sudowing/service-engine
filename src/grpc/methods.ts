import { randomUUID as uuidv4 } from "node:crypto";

import { status as GrpcStatus } from "@grpc/grpc-js";

import {
  NON_RETURNING_SUCCESS_RESPONSE,
  NON_RETURNING_FAILURE_RESPONSE,
  UNIQUE_RECORD_NOT_FOUND_WITH_KEYS,
} from "../const";
import { genCountQuery } from "../database";
import { IServiceResolverResponseBase, IClassResourceMap } from "../interfaces";
import {
  contextTransformer,
  callComplexResource,
  transformNameforResolver,
  genResourcesMap,
  gqlParsePayload,
  publicationPolicy,
  normalizeContextAliases,
} from "../utils";

import { encodeStruct, encodeValue } from "../utils";

const nonReturningResponse = (val: any) =>
  val ? NON_RETURNING_SUCCESS_RESPONSE : NON_RETURNING_FAILURE_RESPONSE;

const apiType = "GRPC";

/**
 * @description gRPC error with a meaningful status code. `details` carries
 * the same JSON body as 1.x (which always answered UNKNOWN).
 * @param {GrpcStatus} code
 * @param {object} body
 */
export const grpcError = (code: GrpcStatus, body: Record<string, any>) =>
  Object.assign(new Error(JSON.stringify(body)), {
    code,
    details: JSON.stringify(body),
  });

const DEFAULT_INPUT = () => ({
  payload: {},
  context: {},
  options: {},
  subquery: {},
});

export const grpcMethodGenerator =
  (resourcesMap: IClassResourceMap) =>
  (resource, hardDelete: boolean) =>
  (operation: string) => {
    // every error becomes a gRPC status, never an exception: grpc-js ignores
    // the promise a handler returns, so a throw here was an unhandled
    // rejection that ended the process (P3), e.g. from a throwing
    // resourceSearchMiddleware
    const handler = async ({ request: args }, callback) => {
      const reqId = uuidv4();
      try {
        await serve(args, callback, reqId);
      } catch (err) {
        resource.logger.error(
          {
            message: "INTERNAL_SERVER_ERROR",
            reqId,
            err,
            detail: err?.message,
          },
          "grpc method call error"
        );
        callback(
          grpcError(GrpcStatus.INTERNAL, {
            message: "INTERNAL_SERVER_ERROR",
            reqId,
            detail: err?.message,
          })
        );
      }
    };

    const serve = async (args, callback, reqId: string) => {
      const report = resource.report[operation];
      const resourceFields = Object.keys(report);

      const singleRecord = ["read", "update"].includes(operation); // used to id if response needs to pluck first item in array
      const argKeys = ["read", "delete"].includes(operation); // used to id if response needs to pluck first item in array

      const input = argKeys
        ? { ...DEFAULT_INPUT(), payload: args }
        : { ...DEFAULT_INPUT(), ...args };

      const { payload, options, keys, subquery } = input;
      const context = normalizeContextAliases(input.context);

      context.fields = context.fields
        ? contextTransformer("fields", context.fields)
        : resourceFields;

      if (
        !resource.supportsReturn &&
        ["create", "update"].includes(operation)
      ) {
        context.fields = [];
      }

      if (context.orderBy) {
        context.orderBy = contextTransformer("orderBy", context.orderBy);
      }
      const query = {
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
        payload: gqlParsePayload(subquery), // subquery has `payload` & `context` keys. needs to be typed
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
          // the count is built from the validated search query itself and runs
          // alongside it (it used to re-run the whole search pipeline after)
          const countQuery =
            operation === "search" && options.count
              ? genCountQuery(resource.db, serviceResponse.result.sql)
              : undefined;
          const [_records, countRows] = await Promise.all([
            serviceResponse.result.sql,
            countQuery,
          ]);

          const data =
            !resource.supportsReturn && ["create", "update"].includes(operation)
              ? operation === "update"
                ? [nonReturningResponse(_records)]
                : nonReturningResponse(_records)
              : resource.transformRecords(_records);

          // TODO: add error logging and `dbCallSuccessful` type flag (like in routers) to prevent count if db call failed

          // update & delete will one day support search query for bulk mutation (already supported in the class I think)

          delete serviceResponse.result.sql;

          // send count as additional field
          const response: IServiceResolverResponseBase = {
            data: singleRecord ? (data.length ? data[0] : null) : data,
          };

          if (countRows) {
            response.count = countRows[0].count;
          }

          const transformJson = (record) => {
            for (const key of Object.keys(record)) {
              if (!report[key]) continue;
              if (report[key].geoqueryType) {
                // GeoJSON is always an object: google.protobuf.Struct
                record[key] = encodeStruct(record[key]);
              } else if (report[key].jsonType) {
                // a JSON column may hold any JSON value:
                // google.protobuf.Value (P11: arrays and scalars were
                // mangled into a Struct)
                record[key] = encodeValue(record[key]);
              }
            }
            return {
              ...record,
            };
          };

          const jsonToStructs = ({ data: _data, ...other }) => {
            let output = { ..._data, ...other };
            if (_data) {
              output = {
                ...other,
                data: Array.isArray(_data)
                  ? _data.map(transformJson)
                  : transformJson(_data),
              };
            }

            return output;
          };

          let final;

          if (
            !resource.supportsReturn &&
            ["create", "update"].includes(operation)
          ) {
            final = response.data;
          } else if (operation === "delete") {
            final = { number: response.data };
          } else if (operation === "read") {
            if (!response.data) {
              throw new Error(UNIQUE_RECORD_NOT_FOUND_WITH_KEYS);
            }
            final = transformJson(response.data);
          } else if (operation === "update") {
            // no row matched: NOT_FOUND, like read (P13: the null record
            // crashed the JSON transform and answered INTERNAL)
            if (!response.data) {
              throw new Error(UNIQUE_RECORD_NOT_FOUND_WITH_KEYS);
            }
            final = transformJson(response.data);
          } else if (operation === "create") {
            // need to check create one-and-many
            final = Array.isArray(response.data)
              ? { data: response.data.map(transformJson) }
              : jsonToStructs(response).data[0];
          } else if (operation === "search") {
            // need to check create one-and-many
            final = { ...response, data: response.data.map(transformJson) };
          }

          callback(null, final);

          // if single record searched and not returned -- 404
          // if ([null, undefined].includes(output)) {
        } catch (err) {
          const notFound = err.message === UNIQUE_RECORD_NOT_FOUND_WITH_KEYS;
          const message = notFound ? "BAD_REQUEST" : "INTERNAL_SERVER_ERROR";

          resource.logger.error(
            {
              message,
              reqId,
              err,
              detail: err.message,
            },
            "grpc method call error"
          );

          callback(
            grpcError(notFound ? GrpcStatus.NOT_FOUND : GrpcStatus.INTERNAL, {
              message,
              reqId,
              err,
              detail: err.message,
            })
          );
        }
      } else {
        resource.logger.error(
          {
            message: "BAD_REQUEST",
            detail: serviceResponse,
            reqId,
          },
          "grpc method call error: bad request"
        );

        callback(
          grpcError(GrpcStatus.INVALID_ARGUMENT, {
            message: "BAD_REQUEST",
            detail: serviceResponse,
            reqId,
          })
        );
      }
    };

    return handler;
  };

/**
 * @description Safety net for every gRPC handler (service methods,
 * `service_healthz`, grpc.health.v1): a synchronous throw or a rejected
 * promise is logged and answered with INTERNAL instead of escaping into
 * grpc-js, which would leave an unhandled rejection that ends the process.
 * The callback can only be called once.
 * @param {Record<string, Function>} handlers
 * @param {*} logger
 */
export const withErrorGuard = (handlers: Record<string, any>, logger) =>
  Object.fromEntries(
    Object.entries(handlers).map(([name, handler]) => [
      name,
      (call, callback?) => {
        let answered = false;
        const once =
          callback &&
          ((...args) => {
            if (answered) return;
            answered = true;
            callback(...args);
          });
        const fail = (err) => {
          logger.error(
            { method: name, err, detail: err?.message },
            "grpc handler error"
          );
          const error = grpcError(GrpcStatus.INTERNAL, {
            message: "INTERNAL_SERVER_ERROR",
            detail: err?.message,
          });
          if (once) once(error);
          else call.emit("error", error); // streaming: end the call with it
        };
        try {
          const result = handler(call, once);
          if (result && typeof result.then === "function") result.catch(fail);
        } catch (err) {
          fail(err);
        }
      },
    ])
  );

export const grpcMethodFactory = ({
  Resources,
  dbResources,
  hardDelete,
  permissions,
}) => {
  // export const grpcMethodGenerator = (resourcesMap: IClassResourceMap, logger) => (
  //     resource,
  //     hardDelete: boolean,
  //     supportsReturn: boolean
  //   ) => (operation: string) => async (args, callback) => {

  const policy = publicationPolicy(permissions, dbResources);
  const resourcesMap = genResourcesMap(Resources);
  const grpcMethods: Record<string, any> = {};
  for (const [name, resource] of Resources) {
    const published = policy(name);
    const ResourceName = transformNameforResolver(name);
    const resolver = grpcMethodGenerator(resourcesMap)(resource, hardDelete);
    for (const operation of ["read", "search", "create", "update", "delete"]) {
      if (published[operation]) {
        const method = operation[0].toUpperCase() + operation.slice(1);
        grpcMethods[`${method}${ResourceName}`] = resolver(operation);
      }
    }
  }

  return grpcMethods;
};
