// Whether a Watt card opens its detail page. Extracted from WattCard so it can
// be unit tested: it regressed once already (#872 dropped the not-deployed case
// and every new Watt became a dead "is loading..." alert).
//
// A Watt that was created but never deployed has no state to wait for, and its
// page is where the deploy token lives (Settings only), so it always opens. A
// deployed Watt opens once its state has loaded; until then it is starting up.
export function hasValidState (state) {
  return state?.services?.length > 0
}

export function canOpenWatt ({ isDeployed = true, state } = {}) {
  return !isDeployed || hasValidState(state)
}
