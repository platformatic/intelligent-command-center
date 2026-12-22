'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { getTagColor } = require('../../plugins/planner/tag-color')

test('a tag\'s color from its name, whatever its case', () => {
  assert.equal(getTagColor('fridays'), getTagColor('Fridays'))
  assert.equal(getTagColor('fridays'), '#64748b')
  assert.equal(getTagColor('sale'), '#db2777')
})
