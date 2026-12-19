import http from 'node:http';
import { DeliveryStatus } from './constants.js';
import { AppError, MethodNotAllowedError, PayloadTooLargeError } from './errors.js';
import { noopLogger } from './logger.js';
import { presentDelivery, presentEvent, presentSubscriber } from './presenters.js';
import {
  parseListQuery,
  validateEventInput,
  validateIdempotencyKey,
  validateSubscriberInput,
} from './validation.js';

const STATUS_OK = 200;
const STATUS_CREATED = 201;
const STATUS_ACCEPTED = 202;
const STATUS_NO_CONTENT = 204;
const PLACEHOLDER_BASE_URL = 'http://hookrelay.local';

/**
 * Reads the whole request body. When the limit is exceeded the remaining data
 * is drained and discarded (not buffered), and the promise rejects at the end.
 * We deliberately do NOT destroy the socket: that would reset the connection
 * and the client would never see the 413 response.
 *
 * @param {http.IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<Buffer>}
 */
function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => (tooLarge ? reject(new PayloadTooLargeError(maxBytes)) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

/**
 * @param {http.IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<unknown>}
 */
async function readJsonBody(req, maxBytes) {
  const buffer = await readBody(req, maxBytes);
  if (buffer.length === 0) throw new AppError(400, 'invalid_json', 'Request body is required');
  try {
    return JSON.parse(buffer.toString('utf8'));
  } catch {
    throw new AppError(400, 'invalid_json', 'Request body is not valid JSON');
  }
}

/**
 * Converts "/subscribers/:id" into a RegExp plus the list of parameter names.
 * @param {string} template
 */
function compilePath(template) {
  const names = [];
  const source = template.replace(/:([A-Za-z]+)/g, (_match, name) => {
    names.push(name);
    return '([^/]+)';
  });
  return { regex: new RegExp(`^${source}$`), names };
}

/** @param {string | undefined} rawUrl */
function parseRequestUrl(rawUrl) {
  try {
    return new URL(rawUrl ?? '/', PLACEHOLDER_BASE_URL);
  } catch {
    throw new AppError(400, 'bad_request', 'Malformed request URL');
  }
}

/**
 * Decodes one percent-encoded path segment. `decodeURIComponent` throws a
 * URIError on malformed input (e.g. "%E0%A4%A" or a lone "%FF"); that is a
 * client mistake, so it must surface as 400 and not as an internal 500.
 *
 * @param {string} segment
 * @returns {string}
 */
function decodePathParam(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new AppError(400, 'bad_request', 'Malformed percent-encoding in request path');
  }
}

/**
 * @param {Array<ReturnType<typeof buildRoute>>} routes
 * @param {string} method
 * @param {string} pathname
 */
function resolveRoute(routes, method, pathname) {
  const allowedMethods = [];
  for (const route of routes) {
    const match = route.regex.exec(pathname);
    if (!match) continue;
    if (route.method === method) {
      const params = Object.fromEntries(route.names.map((name, index) => [name, decodePathParam(match[index + 1])]));
      return { route, params, allowedMethods };
    }
    allowedMethods.push(route.method);
  }
  return { route: null, params: {}, allowedMethods };
}

/**
 * @param {string} method
 * @param {string} template
 * @param {Function} handler
 */
function buildRoute(method, template, handler) {
  return { method, handler, ...compilePath(template) };
}

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {unknown} [body]
 * @param {Record<string, string>} [extraHeaders]
 */
function sendJson(res, status, body, extraHeaders = {}) {
  if (body === undefined) {
    res.writeHead(status, extraHeaders);
    res.end();
    return;
  }
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

/**
 * Consistent error envelope: `{ "error": { "code", "message", "details"? } }`.
 * @param {unknown} error
 * @param {import('./logger.js').Logger} logger
 */
function toErrorResponse(error, logger) {
  if (error instanceof AppError) {
    const body = { error: { code: error.code, message: error.message } };
    if (error.details !== undefined) body.error.details = error.details;
    return { status: error.status, body, headers: error.headers };
  }
  logger.error('unhandled error', { error: error?.message ?? String(error) });
  return {
    status: 500,
    body: { error: { code: 'internal_error', message: 'Internal server error' } },
    headers: {},
  };
}

/**
 * Creates the HTTP server (not yet listening).
 *
 * @param {object} deps
 * @param {import('./services/subscriber-service.js').SubscriberService} deps.subscriberService
 * @param {import('./services/event-service.js').EventService} deps.eventService
 * @param {import('./services/delivery-service.js').DeliveryService} deps.deliveryService
 * @param {import('./config.js').Config} deps.config
 * @param {import('./logger.js').Logger} [deps.logger]
 * @returns {http.Server}
 */
export function createApp({ subscriberService, eventService, deliveryService, config, logger = noopLogger }) {
  const listLimits = { defaultLimit: config.listDefaultLimit, maxLimit: config.listMaxLimit };

  const routes = [
    buildRoute('GET', '/health', () => ({ status: STATUS_OK, body: { status: 'ok' } })),

    buildRoute('POST', '/subscribers', async ({ readJson }) => {
      const input = validateSubscriberInput(await readJson());
      const subscriber = subscriberService.create(input);
      return { status: STATUS_CREATED, body: presentSubscriber(subscriber, { includeSecret: true }) };
    }),
    buildRoute('GET', '/subscribers', () => ({
      status: STATUS_OK,
      body: { data: subscriberService.list().map((subscriber) => presentSubscriber(subscriber)) },
    })),
    buildRoute('GET', '/subscribers/:id', ({ params }) => ({
      status: STATUS_OK,
      body: presentSubscriber(subscriberService.get(params.id)),
    })),
    buildRoute('PATCH', '/subscribers/:id', async ({ params, readJson }) => {
      const patch = validateSubscriberInput(await readJson(), { partial: true });
      return { status: STATUS_OK, body: presentSubscriber(subscriberService.update(params.id, patch)) };
    }),
    buildRoute('DELETE', '/subscribers/:id', ({ params }) => {
      subscriberService.remove(params.id);
      return { status: STATUS_NO_CONTENT };
    }),

    buildRoute('POST', '/events', async ({ headers, readJson }) => {
      const input = validateEventInput(await readJson());
      const idempotencyKey = validateIdempotencyKey(headers['idempotency-key']);
      const result = eventService.ingest({ ...input, idempotencyKey });
      return {
        status: result.deduplicated ? STATUS_OK : STATUS_ACCEPTED,
        body: {
          event: presentEvent(result.event),
          deliveryIds: result.deliveries.map((delivery) => delivery.id),
          deduplicated: result.deduplicated,
        },
      };
    }),
    buildRoute('GET', '/events/:id', ({ params }) => ({
      status: STATUS_OK,
      body: presentEvent(eventService.get(params.id)),
    })),

    buildRoute('GET', '/deliveries', ({ query }) => ({
      status: STATUS_OK,
      body: { data: deliveryService.list(parseListQuery(query, listLimits)).map(presentDelivery) },
    })),
    buildRoute('GET', '/deliveries/:id', ({ params }) => ({
      status: STATUS_OK,
      body: presentDelivery(deliveryService.get(params.id)),
    })),

    buildRoute('GET', '/dead-letters', ({ query }) => {
      const filters = { ...parseListQuery(query, listLimits), status: DeliveryStatus.DEAD };
      return { status: STATUS_OK, body: { data: deliveryService.list(filters).map(presentDelivery) } };
    }),
    buildRoute('POST', '/dead-letters/:id/replay', ({ params }) => ({
      status: STATUS_ACCEPTED,
      body: presentDelivery(deliveryService.replay(params.id)),
    })),
  ];

  /**
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   */
  async function dispatch(req, res) {
    const startedAt = performance.now();
    res.on('finish', () =>
      logger.info('request', {
        method: req.method,
        path: req.url,
        status: res.statusCode,
        durationMs: Math.round(performance.now() - startedAt),
      }),
    );

    try {
      const url = parseRequestUrl(req.url);
      const { route, params, allowedMethods } = resolveRoute(routes, req.method ?? 'GET', url.pathname);
      if (route === null) {
        if (allowedMethods.length > 0) throw new MethodNotAllowedError(allowedMethods);
        throw new AppError(404, 'route_not_found', `No route for ${req.method} ${url.pathname}`);
      }
      const result = await route.handler({
        params,
        query: url.searchParams,
        headers: req.headers,
        readJson: () => readJsonBody(req, config.maxBodyBytes),
      });
      sendJson(res, result.status, result.body);
    } catch (error) {
      const { status, body, headers } = toErrorResponse(error, logger);
      sendJson(res, status, body, headers);
    }
  }

  return http.createServer((req, res) => {
    dispatch(req, res).catch((error) => {
      logger.error('failed to send response', { error: error?.message ?? String(error) });
      res.destroy();
    });
  });
}
