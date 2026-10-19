import { describe, test } from 'node:test'
import assert from 'node:assert'
import { gzipSync, zstdCompressSync } from 'node:zlib'
import { stringify as devalueStringify } from 'devalue'
import { decodeEventData, decodeStreamChunks } from '../src/components/workflows/utils.js'

// The SDK serializes payloads as a "devl" header followed by devalue, then
// base64s the result. This is how the workflow service hands them back.
function encodeDevl (value) {
  const payload = 'devl' + devalueStringify(value)
  return Buffer.from(payload, 'binary').toString('base64')
}

// @workflow/core 5 can compress a payload: a "zstd" or "gzip" header followed
// by the compressed "devl" payload.
function encodeCompressed (header, compress, value) {
  const devl = Buffer.from('devl' + devalueStringify(value))
  return Buffer.concat([Buffer.from(header), compress(devl)]).toString('base64')
}

function streamBuffer (payloads) {
  const parts = []
  for (const payload of payloads) {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(payload.length)
    parts.push(len, payload)
  }
  const buf = Buffer.concat(parts)
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
}

describe('decodeEventData', () => {
  test('decodes an error payload, which used to render as raw base64', () => {
    const encoded = encodeDevl({ message: 'run orphaned', name: 'Error' })
    const decoded = decodeEventData({ token: 'wrun_x:turn-control:0', error: encoded })

    assert.notEqual(decoded.error, encoded, 'error must not stay base64')
    assert.deepEqual(decoded.error, { message: 'run orphaned', name: 'Error' })
  })

  test('still decodes the other payload fields', () => {
    const decoded = decodeEventData({
      input: encodeDevl(['ORD-42']),
      output: encodeDevl({ ok: true })
    })

    assert.deepEqual(decoded.input, ['ORD-42'])
    assert.deepEqual(decoded.output, { ok: true })
  })

  test('leaves non-payload fields untouched', () => {
    const token = 'wrun_01KXZSB7TEQJVYT36SKAXSVNF9:turn-control:0'
    assert.equal(decodeEventData({ token }).token, token)
  })

  test('returns the original string when it is not a devalue payload', () => {
    const plain = 'boom: something went wrong'
    assert.equal(decodeEventData({ error: plain }).error, plain)
    assert.equal(decodeEventData({ error: 'bm90LWRldmFsdWU=' }).error, 'bm90LWRldmFsdWU=')
  })

  test('decodes a zstd-compressed error, which used to render as raw base64', () => {
    const error = { message: 'Step failed after 3 retries: HTTP 413', name: 'FatalError' }
    const encoded = encodeCompressed('zstd', zstdCompressSync, error)
    assert.equal(Buffer.from(encoded, 'base64').subarray(0, 4).toString(), 'zstd')

    assert.deepEqual(decodeEventData({ error: encoded }).error, error)
  })

  test('decodes gzip-compressed payloads', () => {
    const output = { image: 'data:image/png;base64,AAAA', ok: true }
    assert.deepEqual(decodeEventData({ output: encodeCompressed('gzip', gzipSync, output) }).output, output)
  })

  test('decodes non-ASCII text inside a payload', () => {
    const value = { message: 'Buon compleanno, caffe e torta' + String.fromCharCode(0xe8) }
    assert.deepEqual(decodeEventData({ result: encodeCompressed('zstd', zstdCompressSync, value) }).result, value)
  })

  test('returns the original string when a compressed payload is corrupt', () => {
    const corrupt = Buffer.concat([Buffer.from('zstd'), Buffer.from('not zstd data')]).toString('base64')
    assert.equal(decodeEventData({ error: corrupt }).error, corrupt)
  })
})

describe('decodeEventData with SDK types', () => {
  // The SDK serializes its own classes through devalue reducers, the way
  // @workflow/core does for errors, requests, streams and step functions.
  class FatalError extends Error {}
  const reducers = {
    FatalError: (v) => v instanceof FatalError && { message: v.message, stack: 'FatalError: boom', cause: v.cause },
    Error: (v) => v instanceof Error && !(v instanceof FatalError) && { message: v.message, stack: 'Error: inner' },
    StepFunction: (v) => typeof v === 'function' && v.stepId
  }
  const encode = (value) => Buffer.concat([
    Buffer.from('zstd'),
    zstdCompressSync(Buffer.from('devl' + devalueStringify(value, reducers)))
  ]).toString('base64')

  test('decodes an SDK error, which threw "Unknown type" and stayed raw', () => {
    const err = new FatalError('Step failed after 3 retries: HTTP 413', { cause: new Error('HTTP 413') })
    const decoded = decodeEventData({ error: encode(err) }).error

    assert.equal(decoded.name, 'FatalError')
    assert.equal(decoded.message, 'Step failed after 3 retries: HTTP 413')
    assert.equal(decoded.cause.name, 'Error')
    assert.equal(decoded.cause.message, 'HTTP 413')
  })

  test('keeps non-object SDK values with their type', () => {
    const step = Object.assign(() => {}, { stepId: 'step//./app//generateImage' })
    assert.deepEqual(decodeEventData({ input: encode([step]) }).input, [{ type: 'StepFunction', value: 'step//./app//generateImage' }])
  })

  test('still revives devalue built-in types', () => {
    const decoded = decodeEventData({ output: encode({ at: new Date(0), tags: new Set(['a']) }) }).output
    assert.ok(decoded.at instanceof Date)
    assert.ok(decoded.tags instanceof Set)
  })
})

describe('decodeStreamChunks', () => {
  test('decodes plain and compressed chunks', () => {
    const devl = (value) => Buffer.from('devl' + devalueStringify(value))
    const zstd = (value) => Buffer.concat([Buffer.from('zstd'), zstdCompressSync(devl(value))])

    const chunks = decodeStreamChunks(streamBuffer([
      devl({ step: 'generate-prompts', status: 'completed' }),
      zstd({ step: 'generate-image', status: 'completed', image: 'data:image/png;base64,' + 'A'.repeat(4096) })
    ]))

    assert.deepEqual(chunks[0], { step: 'generate-prompts', status: 'completed' })
    assert.equal(chunks[1].step, 'generate-image')
    assert.equal(chunks[1].image.length, 'data:image/png;base64,'.length + 4096)
  })

  test('falls back to raw text for unframed data', () => {
    const buf = Buffer.from('hi')
    assert.deepEqual(decodeStreamChunks(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)), ['hi'])
  })
})
