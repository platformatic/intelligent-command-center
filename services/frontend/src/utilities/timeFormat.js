// How ICC shows times of day: '12h' (5 PM) or '24h' (17:00), PLT_ICC_TIME_FORMAT as /api/config
// gives it (`time-format`), set when the config loads (useICCStore's setConfig). Every time shown
// goes through here.
let timeFormat = '24h'

export function setTimeFormat (format) {
  timeFormat = format === '12h' ? '12h' : '24h'
}

export function is24Hour () {
  return timeFormat === '24h'
}

const pad = (number) => String(number).padStart(2, '0')

// Minutes from midnight, wrapped into the day: 810 → '1:30 PM' or '13:30', 780 → '1 PM' or '13:00'
export function formatClock (minutes) {
  const dayMinutes = ((minutes % 1440) + 1440) % 1440
  const hours = Math.floor(dayMinutes / 60)
  const hourMinutes = dayMinutes % 60
  if (is24Hour()) return `${pad(hours)}:${pad(hourMinutes)}`
  const clock = hours % 12 === 0 ? 12 : hours % 12
  return `${clock}${hourMinutes ? `:${pad(hourMinutes)}` : ''} ${hours < 12 ? 'AM' : 'PM'}`
}

// An hour boundary as a clock time: 13 → '1 PM' or '13:00'; the day's end, 24 → '12 AM' or '24:00'
export function formatHourBoundary (hour) {
  if (is24Hour() && hour === 24) return '24:00'
  return formatClock(hour * 60)
}

// The hour starting at `hour` as a range: 9 → '9 AM – 10 AM' or '09:00 – 10:00'; 23 → '…– 24:00'
export function formatHourSpan (hour) {
  return `${formatHourBoundary(hour)} – ${formatHourBoundary(hour + 1)}`
}

// A Date's time of day, in the viewer's zone: '1:05 PM' or '13:05' (`seconds`: '1:05:09 PM')
export function formatTime (date, { seconds = false } = {}) {
  return new Date(date).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
    hourCycle: is24Hour() ? 'h23' : 'h12'
  })
}

// A Date's date and time, in the viewer's zone: 'Nov 16, 2026, 1:05 PM' or '…, 13:05'
export function formatDateTime (date, { seconds = false } = {}) {
  return new Date(date).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
    hourCycle: is24Hour() ? 'h23' : 'h12'
  })
}

// The dayjs pattern of a time of day: 'h:mm A' or 'HH:mm' (`seconds`, `milliseconds` added)
export function getDayjsTimePattern ({ seconds = false, milliseconds = false } = {}) {
  const secondsPattern = `${seconds || milliseconds ? ':ss' : ''}${milliseconds ? '.SSS' : ''}`
  return is24Hour() ? `HH:mm${secondsPattern}` : `h:mm${secondsPattern} A`
}

// The d3 time pattern of a time of day: '%I:%M %p' or '%H:%M' (`seconds`, `milliseconds` added)
export function getD3TimePattern ({ seconds = false, milliseconds = false } = {}) {
  const secondsPattern = `${seconds || milliseconds ? ':%S' : ''}${milliseconds ? '.%L' : ''}`
  return is24Hour() ? `%H:%M${secondsPattern}` : `%I:%M${secondsPattern} %p`
}
