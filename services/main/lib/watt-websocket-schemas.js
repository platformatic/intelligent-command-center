'use strict'

const Ajv = require('ajv/dist/2020')
const schema = require('../../../docs/schemas/watt-websocket.json')

const ajv = new Ajv({ strict: false })
ajv.addSchema(schema)

function compile (definition) {
  return ajv.compile({ $ref: `${schema.$id}#/definitions/${definition}` })
}

const validators = {
  command: compile('outgoingCommand'),
  result: compile('commandResult'),
  subscription: compile('subscriptionCommand'),
  ack: compile('ack')
}

function validate (type, payload) {
  const validator = validators[type]
  if (!validator(payload)) {
    return ajv.errorsText(validator.errors, { separator: '; ' })
  }
  return null
}

module.exports = { validate }
