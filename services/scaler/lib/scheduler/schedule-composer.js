'use strict'

function isStrictSubset (keys, otherKeys) {
  if (keys.length >= otherKeys.length) return false

  const otherKeySet = new Set(otherKeys)
  return keys.every((key) => otherKeySet.has(key))
}

function clampMinPods (minPods, hardMinPods, hardMaxPods) {
  if (hardMinPods != null && minPods < hardMinPods) return hardMinPods
  if (hardMaxPods != null && minPods > hardMaxPods) return hardMaxPods
  return minPods
}

function selectSlotCandidate (slotCandidates) {
  const highestPriority = Math.max(...slotCandidates.map((candidate) => candidate.priority))
  const priorityCandidates = slotCandidates.filter((candidate) => {
    return candidate.priority === highestPriority
  })
  const specificCandidates = priorityCandidates.filter((candidate) => {
    return !priorityCandidates.some((otherCandidate) => {
      return candidate !== otherCandidate &&
        isStrictSubset(candidate.keys, otherCandidate.keys)
    })
  })

  specificCandidates.sort((firstCandidate, secondCandidate) => {
    const minPodsDifference = secondCandidate.minPods - firstCandidate.minPods
    if (minPodsDifference !== 0) return minPodsDifference
    return firstCandidate.scheduleId.localeCompare(secondCandidate.scheduleId)
  })

  return specificCandidates[0]
}

function composeScheduleSlots (slotCandidates, hardLimits = {}) {
  const slotCandidatesByStartTs = new Map()
  for (const slotCandidate of slotCandidates) {
    const candidates = slotCandidatesByStartTs.get(slotCandidate.slotStart) ?? []
    candidates.push(slotCandidate)
    slotCandidatesByStartTs.set(slotCandidate.slotStart, candidates)
  }

  const scheduledSlots = []
  for (const candidates of slotCandidatesByStartTs.values()) {
    const selectedCandidate = selectSlotCandidate(candidates)
    const unclampedMinPods = selectedCandidate.minPods
    const minPods = clampMinPods(
      unclampedMinPods,
      hardLimits.minPods,
      hardLimits.maxPods
    )

    scheduledSlots.push({
      scheduleId: selectedCandidate.scheduleId,
      slotStart: selectedCandidate.slotStart,
      slotEnd: selectedCandidate.slotEnd,
      minPods,
      unclampedMinPods
    })
  }

  scheduledSlots.sort((firstSlot, secondSlot) => {
    return firstSlot.slotStart - secondSlot.slotStart
  })
  return scheduledSlots
}

module.exports = {
  composeScheduleSlots,
  isStrictSubset
}
