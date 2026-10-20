import { getProducts } from '../lib/products.js'

export default async function Home () {
  const products = await getProducts('shoes')

  return (
    <div>
      {JSON.stringify(products)}
    </div>
  )
}
