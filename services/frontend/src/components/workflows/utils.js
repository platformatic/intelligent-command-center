// Based on @vercel/workflow web package (https://github.com/vercel/workflow)
// Copyright 2025 Vercel Inc. Licensed under Apache License 2.0.
// Modified for Platformatic ICC integration.

import { parse as devalueParse } from 'devalue'
import { decompress as zstdDecompress } from 'fzstd'
import { gunzipSync } from 'fflate'

export function formatRelativeTime (dateStr) {
  if (!dateStr) return '-'
  const date = new Date(dateStr)
  const now = new Date()
  const diffMs = now - date
  const diffSec = Math.floor(diffMs / 1000)

  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDay = Math.floor(diffHr / 24)
  return `${diffDay}d ago`
}

export function formatDuration (startStr, endStr) {
  if (!startStr) return '-'
  const start = new Date(startStr)
  const end = endStr ? new Date(endStr) : new Date()
  const diffMs = end - start
  const diffSec = Math.floor(diffMs / 1000)

  if (diffMs < 1000) return `${diffMs}ms`
  if (diffSec < 60) return `${diffSec}s`
  const diffMin = Math.floor(diffSec / 60)
  const remainSec = diffSec % 60
  if (diffMin < 60) return `${diffMin}m ${remainSec}s`
  const diffHr = Math.floor(diffMin / 60)
  const remainMin = diffMin % 60
  return `${diffHr}h ${remainMin}m`
}

export function formatStepName (raw) {
  if (!raw) return '-'
  // __builtin_response_text → response text
  if (raw.startsWith('__builtin_')) {
    return raw.slice(10).replace(/_/g, ' ')
  }
  // step//./workflows/pipeline//validateInput → validateInput
  const parts = raw.split('//')
  const last = parts[parts.length - 1]
  return last || raw
}

export function formatWorkflowName (raw) {
  if (!raw) return '-'
  // workflow//./workflows/pipeline//orderPipeline → orderPipeline
  const parts = raw.split('//')
  const last = parts[parts.length - 1]
  return last || raw
}

export function formatApplicationName (raw, services) {
  if (!raw) return '-'
  // workflow//myservice/workflows/pipeline//orderPipeline → myservice
  // workflow//./workflows/pipeline//orderPipeline → entrypoint service name
  const parts = raw.split('//')
  if (parts.length < 2) return '-'
  const pathPart = parts[1]
  const firstSegment = pathPart.split('/')[0]
  if (!firstSegment) return '-'
  if (firstSegment === '.') {
    const entrypoint = services?.find((s) => s.entrypoint)
    return entrypoint?.id || '-'
  }
  return firstSegment
}

// The Vercel workflow SDK serializes data as: 4-byte "devl" header + devalue-encoded payload.
// Since @workflow/core 5 a payload can also be compressed: a 4-byte "zstd" or
// "gzip" header followed by the compressed "devl" payload. The browser has no
// zstd DecompressionStream, so both are inflated synchronously in JS.
// When stored as BYTEA and returned via the API, these appear as base64 strings.
// This function decodes them for human-readable display in the ICC dashboard.
const DEVL_HEADER = 'devl'
const ZSTD_HEADER = 'zstd'
const GZIP_HEADER = 'gzip'
const HEADER_LENGTH = 4

const textDecoder = new TextDecoder()

function base64ToBytes (str) {
  const binary = atob(str)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

// Strips a compression header and returns the inflated bytes, or the input
// unchanged when it is not compressed.
export function decompressPayload (bytes) {
  const header = textDecoder.decode(bytes.subarray(0, HEADER_LENGTH))
  if (header === ZSTD_HEADER) return zstdDecompress(bytes.subarray(HEADER_LENGTH))
  if (header === GZIP_HEADER) return gunzipSync(bytes.subarray(HEADER_LENGTH))
  return bytes
}

// Types devalue revives itself. Custom revivers are consulted first, so the
// catch-all below must not claim these.
const DEVALUE_BUILTIN_TYPES = new Set([
  'Date', 'Set', 'Map', 'RegExp', 'Object', 'BigInt', 'null',
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Float16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array',
  'BigInt64Array', 'BigUint64Array', 'DataView', 'ArrayBuffer', 'URL', 'URLSearchParams'
])

// The SDK registers its own types (Error, FatalError, Request, ReadableStream,
// StepFunction, ...) and devalue throws "Unknown type" for any it has no
// reviver for, which left whole payloads undecoded. For display, keep each
// one's reduced data, naming objects after their type so errors still show
// as `{ name: 'FatalError', message, stack }`.
function reviveForDisplay (type) {
  return (value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value.name === undefined ? { name: type, ...value } : value
    }
    return { type, value }
  }
}

const displayRevivers = new Proxy({}, {
  getOwnPropertyDescriptor (target, type) {
    if (typeof type !== 'string' || type.startsWith('Temporal.') || DEVALUE_BUILTIN_TYPES.has(type)) return undefined
    return { value: reviveForDisplay(type), enumerable: true, configurable: true, writable: true }
  },
  get (target, type) {
    return Object.getOwnPropertyDescriptor(displayRevivers, type)?.value
  }
})

export function parseDevalue (payload) {
  return devalueParse(payload, displayRevivers)
}

function tryDecodeBase64Devalue (str) {
  if (typeof str !== 'string' || str.length < 8) return str
  try {
    const text = textDecoder.decode(decompressPayload(base64ToBytes(str)))
    if (text.startsWith(DEVL_HEADER)) {
      return parseDevalue(text.slice(HEADER_LENGTH))
    }
    // Try plain JSON
    const first = text.charCodeAt(0)
    if (first === 0x7b || first === 0x5b || first === 0x22) {
      return JSON.parse(text)
    }
  } catch {
    // Not valid base64, compressed data, devalue, or JSON — return original
  }
  return str
}

// Each stream chunk is serialized as:
// [4-byte big-endian length][payload]
// where the payload is "devl" + devalue, optionally compressed ("zstd"/"gzip").
export function decodeStreamChunks (buffer) {
  const chunks = []
  const view = new DataView(buffer)
  let pos = 0

  while (pos + 4 <= buffer.byteLength) {
    const len = view.getUint32(pos, false) // big-endian
    pos += 4

    if (pos + len > buffer.byteLength) break

    let chunkStr
    try {
      chunkStr = textDecoder.decode(decompressPayload(new Uint8Array(buffer, pos, len)))
    } catch {
      chunkStr = textDecoder.decode(new Uint8Array(buffer, pos, len))
    }

    if (chunkStr.startsWith(DEVL_HEADER)) {
      const payload = chunkStr.slice(HEADER_LENGTH)
      try {
        chunks.push(parseDevalue(payload))
      } catch {
        chunks.push(payload)
      }
    } else {
      chunks.push(chunkStr)
    }

    pos += len
  }

  // If no structured chunks found, return the raw text
  if (chunks.length === 0) {
    chunks.push(textDecoder.decode(buffer))
  }

  return chunks
}

// Fields that contain base64-encoded SDK data in event payloads
const BINARY_FIELDS = new Set(['result', 'output', 'input', 'payload', 'metadata', 'error'])

// Recursively decode base64/devalue fields in event data for display
export function decodeEventData (data) {
  if (data === null || data === undefined) return data
  if (typeof data === 'string') return tryDecodeBase64Devalue(data)
  if (Array.isArray(data)) return data.map(decodeEventData)
  if (typeof data === 'object') {
    const decoded = {}
    for (const [key, value] of Object.entries(data)) {
      decoded[key] = BINARY_FIELDS.has(key) ? tryDecodeBase64Devalue(value) : value
    }
    return decoded
  }
  return data
}

// The workflow service knows only the Watts that registered with it, and
// answers 404 for any other one. ICC checks that the Watt exists before it
// proxies the call, so a 404 on the runs list means "this Watt has no
// workflows", not a failure. The service defines WF_APP_NOT_FOUND, but its
// error handler drops `code` from the body, so the status has to count too.
export function isWorkflowAppNotRegistered (err) {
  return err?.code === 'WF_APP_NOT_FOUND' || err?.status === 404
}
