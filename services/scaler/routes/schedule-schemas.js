'use strict'

// The schedule body shared by the UI's routes and the public (deploy-token) ones: Google Calendar's event shape, plus
// the pre-filled-from-a-suggestion mark for the UI.

const { MAX_SCHEDULE_PODS } = require('../plugins/planner/utils')

// Unknown fields are refused with `propertyNames`, not `additionalProperties: false`: Fastify's Ajv removes additional
// properties instead of refusing them, and inside `oneOf` a failing branch would strip a valid operation's fields.
function buildObjectSchema (properties, required = []) {
  return { type: 'object', required, properties, propertyNames: { enum: Object.keys(properties) } }
}

const localDateTimeSchema = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}(:\\d{2})?$' }
const recurrenceSchema = { type: 'array', items: { type: 'string', minLength: 1 }, maxItems: 50 }

const scheduleFieldsSchema = {
  timeZone: { type: 'string', maxLength: 64 },
  start: localDateTimeSchema,
  end: localDateTimeSchema,
  recurrence: recurrenceSchema,
  pods: { type: 'integer', minimum: 1, maximum: MAX_SCHEDULE_PODS },
  // its tags' names: the application's, or new ones made with it; left out of a patch: kept
  tags: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 50 }, maxItems: 20 }
}

// The UI always sends a name: the one it generated as the schedule was set, or the user's.
const uiScheduleSchema = buildObjectSchema(
  {
    ...scheduleFieldsSchema,
    name: { type: 'string', minLength: 1, maxLength: 255 },
    // (where it came from, 'user' when left out)
    source: { enum: ['user', 'suggestion'] }
  },
  ['name', 'start', 'end', 'pods']
)

// A deploy may leave the name out (or null): the backend generates it
// (plugins/planner/schedule-name.js).
const publicScheduleSchema = buildObjectSchema(
  { ...scheduleFieldsSchema, name: { type: ['string', 'null'], maxLength: 255 } },
  ['start', 'end', 'pods']
)

// A change carries the schedule's fields, all optional. Its source only becomes 'user': an
// applied suggestion changed by the user, theirs.
function buildScheduleChangesSchema (scheduleSchema) {
  const changesProperties = { ...scheduleSchema.properties }
  if (changesProperties.source) {
    changesProperties.source = { const: 'user' }
  }
  return { ...buildObjectSchema(changesProperties), minProperties: 1 }
}

// The UI's batch. Each operation is checked against its own `op`'s schema only, so an error names
// the real problem. A create's `placement` and a patch's: where it goes in the priorities
// (lib/planner/schedule-priorities.js getPlacedPosition). `order`: a priority list's schedules, top
// first, and the day it shows (`from`–`to`), the priorities re-sorted to it; a schedule made by
// this batch is named "$<its operation's index>".
const scheduleIdSchema = { type: 'string', format: 'uuid' }
const orderedIdSchema = { anyOf: [scheduleIdSchema, { type: 'string', pattern: '^\\$\\d+$' }] }
const operationSchemaByOp = {
  order: buildObjectSchema(
    {
      op: { const: 'order' },
      ids: { type: 'array', items: orderedIdSchema, minItems: 2, maxItems: 50, uniqueItems: true },
      from: { type: 'string', format: 'date-time' },
      to: { type: 'string', format: 'date-time' }
    },
    ['op', 'ids', 'from', 'to']
  ),
  create: buildObjectSchema(
    {
      op: { const: 'create' },
      schedule: uiScheduleSchema,
      placement: {
        anyOf: [
          { enum: ['top', 'pods', 'suggestion'] },
          buildObjectSchema({ under: scheduleIdSchema }, ['under'])
        ]
      }
    },
    ['op', 'schedule']
  ),
  patch: buildObjectSchema(
    {
      op: { const: 'patch' },
      id: scheduleIdSchema,
      changes: buildScheduleChangesSchema(uiScheduleSchema),
      placement: { const: 'top' }
    },
    ['op', 'id', 'changes']
  ),
  delete: buildObjectSchema({ op: { const: 'delete' }, id: scheduleIdSchema }, ['op', 'id'])
}
const opConditionSchemas = Object.entries(operationSchemaByOp).map(([op, operationSchema]) => ({
  if: { required: ['op'], properties: { op: { const: op } } },
  then: operationSchema
}))
const scheduleOperationSchema = {
  type: 'object',
  required: ['op'],
  properties: { op: { enum: Object.keys(operationSchemaByOp) } },
  allOf: opConditionSchemas
}
const scheduleOperationsSchema = buildObjectSchema(
  { operations: { type: 'array', minItems: 1, maxItems: 50, items: scheduleOperationSchema } },
  ['operations']
)

// Fastify's default message, naming an unknown property instead of Ajv's "property name must be valid", and without
// the "must match then schema" echo of the operation's own error.
function formatScheduleSchemaErrors (schemaErrors, dataVar) {
  const schemaErrorMessages = []
  for (const schemaError of schemaErrors) {
    const dataPath = dataVar + schemaError.instancePath
    if (schemaError.keyword === 'propertyNames') {
      schemaErrorMessages.push(`${dataPath} has an unknown property "${schemaError.params.propertyName}"`)
    } else if (schemaError.keyword !== 'if' && schemaError.propertyName === undefined) {
      schemaErrorMessages.push(`${dataPath} ${schemaError.message}`)
    }
  }
  return new Error(schemaErrorMessages.join(', '))
}

const responseRecurrenceSchema = { type: 'array', items: { type: 'string' } }
// The deploy-token API's: only the user's own schedules (it never sees applied suggestions),
// without its place in the priorities, which it neither sees nor changes
const publicScheduleResponseSchema = {
  type: 'object',
  properties: {
    source: { type: 'string', const: 'user' },
    id: { type: 'string' },
    name: { type: 'string' },
    timeZone: { type: 'string' },
    start: { type: 'string' },
    end: { type: 'string' },
    recurrence: responseRecurrenceSchema,
    pods: { type: 'integer' },
    tags: { type: 'array', items: { type: 'string' } }
  }
}
const uiScheduleResponseSchema = {
  type: 'object',
  properties: {
    // its place in the priorities, 1 the top
    position: { type: 'integer' },
    ...publicScheduleResponseSchema.properties,
    // where it came from: 'suggestion' (a suggestion applied) or 'user'
    source: { type: 'string' }
  }
}

const applicationParamsSchema = {
  type: 'object',
  properties: { applicationId: { type: 'string', format: 'uuid' } },
  required: ['applicationId']
}
const scheduleParamsSchema = {
  type: 'object',
  properties: { scheduleId: scheduleIdSchema },
  required: ['scheduleId']
}

module.exports = {
  publicScheduleSchema,
  uiScheduleResponseSchema,
  publicScheduleResponseSchema,
  applicationParamsSchema,
  scheduleParamsSchema,
  buildScheduleChangesSchema,
  scheduleOperationsSchema,
  formatScheduleSchemaErrors
}
