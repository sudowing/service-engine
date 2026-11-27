import { randomUUID } from "node:crypto";

import type { Context, Next } from "koa";

import { HEADER_REQUEST_ID, HEADER_SERVED_BY } from "./const";

/**
 * @description This middleware adds a UUID to each request and generates a log statement for each service all (for REST and GraphQL)
 * @param {*} logger
 */
export const prepRequestForService =
  (logger) =>
  async (ctx: Context, next: Next): Promise<void> => {
    // assign request uuid & set in state for logs and response header
    const reqId = randomUUID();
    ctx.response.set(HEADER_REQUEST_ID, reqId);
    ctx.state = { reqId };

    logger.debug(
      {
        reqId,
        method: ctx.method,
        url: ctx.request.url,
      },
      "service_call"
    );

    await next();
  };

/**
 * @description Sends `x-served-by: <hostname>` on every response, error
 * responses included. Koa clears headers set before an error and re-applies
 * `err.headers`, so the header is attached to the error as well.
 * @param {string} value
 */
export const servedBy =
  (value: string) =>
  async (ctx: Context, next: Next): Promise<void> => {
    ctx.set(HEADER_SERVED_BY, value);
    try {
      await next();
    } catch (err) {
      if (err && typeof err === "object") {
        err.headers = { ...err.headers, [HEADER_SERVED_BY]: value };
      }
      throw err;
    }
  };
