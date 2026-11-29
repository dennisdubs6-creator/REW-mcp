/**
 * REW API Error Types
 *
 * Discriminated error codes for structured error handling.
 * Enables tools to distinguish between different failure modes.
 */

export type REWApiErrorCode =
  | 'NOT_FOUND'
  | 'CONNECTION_REFUSED'
  | 'TIMEOUT'
  | 'INTERNAL_ERROR'
  | 'INVALID_RESPONSE'
  /** An id or path was rejected before any request was sent. */
  | 'INVALID_ID'
  /** REW refused a command that needs its Pro upgrade licence (HTTP 401 or 403). */
  | 'PRO_LICENSE_REQUIRED'
  /** REW rejected the request (any other 4xx); the message carries REW's text. */
  | 'BAD_REQUEST';

/**
 * REW API Error Class
 *
 * Thrown by API client methods on failure instead of returning null.
 * Contains discriminated error code for type-safe error handling in tools.
 */
export class REWApiError extends Error {
  constructor(
    message: string,
    public readonly code: REWApiErrorCode,
    public readonly httpStatus: number
  ) {
    super(message);
    this.name = 'REWApiError';
  }
}
