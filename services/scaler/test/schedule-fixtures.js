'use strict'

const {
  getSuggestionId,
  suggestionIdentity
} = require('../lib/ids')

async function seedAlgorithmSuggestion (
  server,
  applicationId,
  {
    timeWindowNumber,
    keys,
    minPods,
    unclampedMinPods = minPods,
    distribution = [],
    confidence = 0.9,
    name = 'Algorithm suggestion'
  }
) {
  const identity = suggestionIdentity(timeWindowNumber, keys)
  const generatedSuggestion = {
    identity,
    slotOfDay: timeWindowNumber,
    scopeKeys: keys,
    value: minPods,
    unclampedValue: unclampedMinPods,
    details: {
      title: name,
      when: name,
      baseline: minPods,
      confidence,
      effects: []
    },
    distribution
  }
  return server.platformatic.entities.suggestion.save({
    input: {
      id: getSuggestionId(applicationId, identity),
      applicationId,
      identity,
      name,
      timeWindowNumber,
      scopeKeys: keys,
      minPods,
      unclampedMinPods,
      status: 'suggested',
      details: JSON.stringify(generatedSuggestion.details),
      distribution: JSON.stringify(distribution)
    }
  })
}

async function getAppScheduledSlots (server, applicationId, fromTs, toTs) {
  await server.updateAppScheduledSlots(applicationId)
  return server.platformatic.entities.scheduledSlot.find({
    where: {
      applicationId: { eq: applicationId },
      slotStart: { gte: new Date(fromTs), lte: new Date(toTs) }
    },
    orderBy: [{ field: 'slotStart', direction: 'asc' }],
    limit: 5000
  })
}

module.exports = {
  getAppScheduledSlots,
  seedAlgorithmSuggestion
}
