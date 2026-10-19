// "5 min" / "30 s" / "1 h": the averaging window behind the version manager's
// traffic column, so a figure that lags a rollout is not read as live traffic.
export function formatTrafficWindow (windowMs) {
  if (!windowMs) return null
  const seconds = Math.round(windowMs / 1000)
  if (seconds % 3600 === 0) return `${seconds / 3600} h`
  if (seconds % 60 === 0) return `${seconds / 60} min`
  return `${seconds} s`
}
