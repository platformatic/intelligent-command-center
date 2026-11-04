// The URL at which an application is served, or null when the control plane does
// not know it. Extracted from the Watt loader so it can be unit tested.
//
// The control plane records a hostname per version, from the `plt.dev/hostname`
// label of the pods, and routes the default rule of that hostname to the version
// serving traffic. So the application URL is the hostname of the version serving
// traffic: the active one, or the first version still routable in the order the
// control plane lists them (active, incoming, draining). An expired version has
// no backend left. Without a hostname the application is reached through the
// gateway's default host under a path prefix, which the control plane does not
// know, so there is no URL to show.
export function applicationUrl (versions) {
  if (!Array.isArray(versions)) return null
  const serving = versions.find(version => version?.hostname && version.status !== 'expired')
  if (!serving) return null
  return `https://${serving.hostname}${serving.pathPrefix || '/'}`
}
