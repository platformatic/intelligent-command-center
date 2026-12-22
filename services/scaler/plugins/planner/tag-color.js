'use strict'

// A tag made with no color (with a schedule naming it, e.g. sent by a deploy, or through the
// API): one of the tags' colors, picked from its name; changed on the Tags page
// (the frontend's tagColors.js, kept the same by its tagColorsParity.test.js: none of the
// categories' colors the schedules are filled with)
const TAG_COLORS = ['#7c3aed', '#db2777', '#ea580c', '#84cc16', '#64748b', '#92400e']

function getTagColor (name) {
  let hash = 0
  for (const character of name.toLowerCase()) {
    hash = (hash * 31 + character.codePointAt(0)) >>> 0
  }
  return TAG_COLORS[hash % TAG_COLORS.length]
}

module.exports = { TAG_COLORS, getTagColor }
