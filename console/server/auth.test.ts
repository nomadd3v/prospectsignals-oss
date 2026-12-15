// Tests for the optional console token check. Run: npm run test-console-auth (repo root).

import assert from 'node:assert/strict'
import { safeEqual, tokenOk, TOKEN_HEADER } from './auth.ts'

assert.equal(safeEqual('abc', 'abc'), true)
assert.equal(safeEqual('abc', 'abd'), false)
assert.equal(safeEqual('abc', 'abcd'), false)

// No token configured: open (loopback gate only).
assert.equal(tokenOk(undefined, {}), true)
assert.equal(tokenOk('', {}), true)

// Token configured: header required and must match.
assert.equal(tokenOk('s3cret', {}), false)
assert.equal(tokenOk('s3cret', { [TOKEN_HEADER]: 'wrong' }), false)
assert.equal(tokenOk('s3cret', { [TOKEN_HEADER]: ['s3cret', 'x'] }), false)
assert.equal(tokenOk('s3cret', { [TOKEN_HEADER]: 's3cret' }), true)

console.log('console auth: all assertions passed')
