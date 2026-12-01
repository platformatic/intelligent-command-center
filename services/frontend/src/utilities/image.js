// Human-readable label for a container image reference, e.g.
// `123456789012.dkr.ecr.eu-west-1.amazonaws.com/app:v1.2.3` -> `v1.2.3`.
// Falls back to a short digest, then to `latest` (the implicit tag).
export function imageTag (image) {
  if (!image) return null
  const [name, digest] = image.split('@')
  // The tag is after the last `:` of the last path segment: a registry
  // port (`host:5000/app`) is in an earlier segment
  const lastSegment = name.slice(name.lastIndexOf('/') + 1)
  const colon = lastSegment.indexOf(':')
  if (colon !== -1) return lastSegment.slice(colon + 1)
  if (digest) {
    const [algorithm, hash = ''] = digest.split(':')
    return `${algorithm}:${hash.slice(0, 12)}`
  }
  return 'latest'
}
