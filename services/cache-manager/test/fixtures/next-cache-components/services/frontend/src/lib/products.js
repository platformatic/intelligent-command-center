import { cacheLife, cacheTag } from 'next/cache'

export async function getProducts (category) {
  'use cache'

  cacheLife({ revalidate: 120, expire: 300 })
  cacheTag('products')

  return [{ category, version: Date.now() }]
}
