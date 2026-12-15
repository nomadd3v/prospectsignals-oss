// Optional shared-token check for the console's write endpoints. Pure so it can be
// unit-tested without starting Vite. The token comes from the CONSOLE_TOKEN env var.

import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'

/** Header the browser sends the token in. */
export const TOKEN_HEADER = 'x-console-token'

/** Constant-time string comparison (hashes both sides so lengths do not leak). */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest()
  const hb = createHash('sha256').update(b).digest()
  return timingSafeEqual(ha, hb)
}

/**
 * True when the request may use the write endpoints. With no token configured the
 * loopback/same-origin checks are the only gate (unchanged default); with one set,
 * the request must also carry it in the x-console-token header.
 */
export function tokenOk(expected: string | undefined, headers: IncomingHttpHeaders): boolean {
  if (!expected) return true
  const given = headers[TOKEN_HEADER]
  return typeof given === 'string' && safeEqual(given, expected)
}
