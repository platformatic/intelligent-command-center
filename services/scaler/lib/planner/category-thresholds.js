'use strict'

// Splits an application's pod counts into four color categories. Green (2) is the main load: the windows' median
// pod count ± noise. Everything below it is one category (1): how high a load is matters more than how low. The
// distinct pod counts above green are split by natural breaks into at most two groups (3 and 4, or only 3). Natural
// breaks count each distinct pod count once, so a long tail of rare spikes is grouped as finely as a busy range.
//
// The result is three increasing thresholds: a pod count's category is 1 + the index of the first threshold it is
// below; at or above the last, it is 4.

const MIN_NOISE_PODS = 2
const NOISE_FRACTION = 0.2
const MIN_GROUP_WIDTH_PODS = 3

// The lowest pod count that covers at least half of the windows.
function getWeightedMedianPods (podWindowCounts) {
  const totalWindows = podWindowCounts.reduce((sum, { windows }) => sum + windows, 0)
  let cumulativeWindows = 0
  for (const { pods, windows } of podWindowCounts) {
    cumulativeWindows += windows
    if (cumulativeWindows >= totalWindows / 2) return pods
  }
}

// Sum of squared deviations from the mean of values[from..to), from prefix sums of values and squares.
function getSquaredDeviation (prefixSums, prefixSquareSums, from, to) {
  const count = to - from
  const sum = prefixSums[to] - prefixSums[from]
  const squareSum = prefixSquareSums[to] - prefixSquareSums[from]
  return squareSum - (sum * sum) / count
}

function getGroupWidth (group) {
  return group.at(-1) - group[0] + 1
}

// Optimal 1-D split of sorted distinct values into at most two groups (minimum within-group squared deviation).
// Falls back to one group when either half of the best split is narrower than MIN_GROUP_WIDTH_PODS.
function splitPodsByNaturalBreaks (sortedPods) {
  if (sortedPods.length === 0) return []
  if (sortedPods.length === 1) return [sortedPods]

  const prefixSums = [0]
  const prefixSquareSums = [0]
  for (const pods of sortedPods) {
    prefixSums.push(prefixSums.at(-1) + pods)
    prefixSquareSums.push(prefixSquareSums.at(-1) + pods * pods)
  }

  let bestSplitIndex = 1
  let bestSquaredDeviation = Infinity
  for (let splitIndex = 1; splitIndex < sortedPods.length; splitIndex++) {
    const lowerSquaredDeviation = getSquaredDeviation(prefixSums, prefixSquareSums, 0, splitIndex)
    const upperSquaredDeviation = getSquaredDeviation(
      prefixSums,
      prefixSquareSums,
      splitIndex,
      sortedPods.length
    )
    const squaredDeviation = lowerSquaredDeviation + upperSquaredDeviation
    if (squaredDeviation < bestSquaredDeviation) {
      bestSquaredDeviation = squaredDeviation
      bestSplitIndex = splitIndex
    }
  }

  const lowerGroup = sortedPods.slice(0, bestSplitIndex)
  const upperGroup = sortedPods.slice(bestSplitIndex)
  const isSplitWideEnough = getGroupWidth(lowerGroup) >= MIN_GROUP_WIDTH_PODS &&
    getGroupWidth(upperGroup) >= MIN_GROUP_WIDTH_PODS
  return isSplitWideEnough ? [lowerGroup, upperGroup] : [sortedPods]
}

// Groups separated by a gap meet at the ceiling of the gap's midpoint; contiguous groups at the upper group's start.
function getGroupBorder (lowerGroup, upperGroup) {
  return Math.ceil((lowerGroup.at(-1) + upperGroup[0]) / 2)
}

function buildCategoryThresholds (podWindowCounts) {
  const medianPods = getWeightedMedianPods(podWindowCounts)
  const noisePods = Math.max(MIN_NOISE_PODS, NOISE_FRACTION * medianPods)
  const greenLowPods = Math.max(0, Math.ceil(medianPods - noisePods))
  const greenHighPods = Math.floor(medianPods + noisePods)

  const distinctPods = podWindowCounts.map(({ pods }) => pods)
  const aboveGroups = splitPodsByNaturalBreaks(distinctPods.filter((pods) => pods > greenHighPods))

  let lastThreshold = greenHighPods + 1
  if (aboveGroups.length === 2) {
    lastThreshold = getGroupBorder(aboveGroups[0], aboveGroups[1])
  }
  if (aboveGroups.length === 1) {
    lastThreshold = aboveGroups[0].at(-1) + 1
  }

  return [greenLowPods, greenHighPods + 1, lastThreshold]
}

module.exports = { buildCategoryThresholds }
