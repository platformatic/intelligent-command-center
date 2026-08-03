'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')

const SERVICE_ROOT = path.join(__dirname, '..')

// The OSS release deletes the commercial lib directories (COMMERCIAL_PATHS in
// oss/filter-commercial-features.js). Everything autoloaded from plugins/ and routes/ must
// therefore never require them at module scope — only lazily, behind a try/catch, after the
// algorithm-version guard. This test simulates the filtered tree by making those directories
// unresolvable and then loads every autoloaded module.
function commercialLibDirs () {
  try {
    const { getCommercialPaths } = require('../../../oss/filter-commercial-features')
    return getCommercialPaths()
      .filter((p) => p.startsWith('services/scaler/lib/'))
      .map((p) => path.join(SERVICE_ROOT, '..', '..', p, path.sep))
  } catch {
    // OSS build: oss/ itself is filtered out and the commercial dirs are genuinely absent,
    // so plain module resolution already enforces the rule.
    return []
  }
}

function collectJsFiles (dir, files = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collectJsFiles(full, files)
    else if (entry.name.endsWith('.js')) files.push(full)
  }
  return files
}

test('every autoloaded plugin and route loads without the commercial libs (simulated OSS build)', (t) => {
  const blockedDirs = commercialLibDirs()

  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    let resolved
    try {
      resolved = Module._resolveFilename(request, parent, isMain)
    } catch {
      return originalLoad.call(this, request, parent, isMain)
    }
    if (blockedDirs.some((dir) => resolved.startsWith(dir))) {
      const err = new Error(`Cannot find module '${request}' (deleted in the OSS build)`)
      err.code = 'MODULE_NOT_FOUND'
      throw err
    }
    return originalLoad.call(this, request, parent, isMain)
  }
  t.after(() => { Module._load = originalLoad })

  const failures = []
  for (const dir of ['plugins', 'routes']) {
    for (const file of collectJsFiles(path.join(SERVICE_ROOT, dir))) {
      try {
        require(file)
      } catch (err) {
        failures.push(`${path.relative(SERVICE_ROOT, file)}: ${err.message.split('\n')[0]}`)
      }
    }
  }

  assert.deepEqual(
    failures,
    [],
    'these autoloaded files require commercial-only libs at module scope'
  )
})
