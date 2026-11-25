import { randomUUID } from "node:crypto";

import type { Context, Next } from "koa";

import { HEADER_REQUEST_ID } from "./const";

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
