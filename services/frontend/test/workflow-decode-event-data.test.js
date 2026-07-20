import { describe, test } from 'node:test'
import assert from 'node:assert'
import { stringify as devalueStringify } from 'devalue'
import { decodeEventData } from '../src/components/workflows/utils.js'

// The SDK serializes payloads as a "devl" header followed by devalue, then
// base64s the result. This is how the workflow service hands them back.
function encodeDevl (value) {
  const payload = 'devl' + devalueStringify(value)
  return Buffer.from(payload, 'binary').toString('base64')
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
})
