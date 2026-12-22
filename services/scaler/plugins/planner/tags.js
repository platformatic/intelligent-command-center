'use strict'

const fp = require('fastify-plugin')
const errors = require('../../lib/errors')
const { lockApplicationPlanner } = require('./utils')
const { getTagColor } = require('./tag-color')

// The application's tags, managed as GitHub's labels: made (with a color), renamed or recolored
// (on every schedule that has it at once), deleted (taken off them). Serialized with the schedules'
// writes. A schedule's own tags are set with it (schedules.js).
module.exports = fp(async function (app) {
  if (app.env.PLT_SCALER_ALGORITHM_VERSION === 'v1') {
    return
  }

  const { db, sql, entities } = app.platformatic

  // A tag's name taken by another of the application's, whatever its case: refused
  async function validateTagNameFree (applicationId, name, exceptTagId, tx) {
    const [takenTag] = await tx.query(sql`
      SELECT id FROM tags
      WHERE application_id = ${applicationId} AND lower(name) = lower(${name})
        AND id IS DISTINCT FROM ${exceptTagId}::uuid
    `)
    if (takenTag) {
      throw new errors.TAG_NAME_TAKEN(name)
    }
  }

  async function validateTagExists (applicationId, tagId, tx) {
    const [tag] = await entities.tag.find({
      fields: ['id'],
      where: { id: { eq: tagId }, applicationId: { eq: applicationId } },
      tx
    })
    if (!tag) {
      throw new errors.TAG_NOT_FOUND(tagId)
    }
  }

  // An application's tags, in name order: [{ id, name, color }]
  app.decorate('getTags', async (applicationId) => {
    const tags = await entities.tag.find({
      fields: ['id', 'name', 'color'],
      where: { applicationId: { eq: applicationId } },
      paginate: false
    })
    return tags.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()))
  })

  // `color` left out: picked from its name, as a tag made with a schedule
  app.decorate('createTag', async (applicationId, { name, color }) => {
    const tagName = name.trim()
    const tagColor = color ?? getTagColor(tagName)
    return db.tx(async (tx) => {
      await lockApplicationPlanner(applicationId, tx, sql)
      await validateTagNameFree(applicationId, tagName, null, tx)
      return entities.tag.save({
        input: { applicationId, name: tagName, color: tagColor },
        fields: ['id', 'name', 'color'],
        tx
      })
    })
  })

  // `tagChange`: { name?, color? }
  app.decorate('updateTag', async (applicationId, tagId, tagChange) => {
    await db.tx(async (tx) => {
      await lockApplicationPlanner(applicationId, tx, sql)
      await validateTagExists(applicationId, tagId, tx)
      const tagInput = { id: tagId }
      if (tagChange.name !== undefined) {
        await validateTagNameFree(applicationId, tagChange.name.trim(), tagId, tx)
        tagInput.name = tagChange.name.trim()
      }
      if (tagChange.color !== undefined) {
        tagInput.color = tagChange.color
      }
      await entities.tag.save({ input: tagInput, fields: ['id'], tx })
    })
  })

  app.decorate('deleteTag', async (applicationId, tagId) => {
    await db.tx(async (tx) => {
      await lockApplicationPlanner(applicationId, tx, sql)
      await validateTagExists(applicationId, tagId, tx)
      await entities.scheduleTag.delete({ where: { tagId: { eq: tagId } }, fields: ['tagId'], tx })
      await entities.tag.delete({ where: { id: { eq: tagId } }, fields: ['id'], tx })
    })
  })
}, {
  name: 'tags',
  dependencies: ['env']
})
