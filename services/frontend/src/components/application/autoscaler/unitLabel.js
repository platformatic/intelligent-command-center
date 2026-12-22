const raw = import.meta.env.VITE_AUTOSCALER_UNIT ?? 'pod'
// A deployment that does not set VITE_AUTOSCALER_UNIT serves the build-time
// placeholder unsubstituted (see entrypoint.sh): fall back to the default
// unit instead of showing the placeholder in the UI.
const unit = raw.startsWith('VITE_AUTOSCALER_UNIT') ? 'pod' : raw.toLowerCase()
const cap = unit.charAt(0).toUpperCase() + unit.slice(1)

export const unitSingular = unit
export const unitSingularCap = cap
export const unitPlural = unit + 's'
export const unitPluralCap = cap + 's'
export const unitPluralUpper = (unit + 's').toUpperCase()
