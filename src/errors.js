/**
 * Application errors carry an HTTP status and a machine readable code so the
 * HTTP layer can render a consistent `{ error: { code, message, details } }`.
 */
export class AppError extends Error {
  /**
   * @param {number} status HTTP status code.
   * @param {string} code Stable machine readable error code.
   * @param {string} message Human readable message.
   * @param {{ details?: unknown, headers?: Record<string, string> }} [options]
   */
  constructor(status, code, message, { details, headers } = {}) {
    super(message);
    this.name = new.target.name;
    this.status = status;
    this.code = code;
    this.details = details;
    this.headers = headers ?? {};
  }
}

export class ValidationError extends AppError {
  /**
   * @param {string} message
   * @param {Array<{ field: string, message: string }>} details
   */
  constructor(message, details) {
    super(400, 'validation_error', message, { details });
  }
}

export class NotFoundError extends AppError {
  /**
   * @param {string} resource Resource kind, e.g. "subscriber".
   * @param {string} id
   */
  constructor(resource, id) {
    super(404, 'not_found', `${resource} '${id}' was not found`);
  }
}

export class ConflictError extends AppError {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(409, code, message);
  }
}

export class PayloadTooLargeError extends AppError {
  /** @param {number} limitBytes */
  constructor(limitBytes) {
    super(413, 'payload_too_large', `Request body exceeds ${limitBytes} bytes`);
  }
}

export class MethodNotAllowedError extends AppError {
  /** @param {string[]} allowed */
  constructor(allowed) {
    const list = allowed.join(', ');
    super(405, 'method_not_allowed', `Method not allowed. Allowed: ${list}`, {
      headers: { allow: list },
    });
  }
}
