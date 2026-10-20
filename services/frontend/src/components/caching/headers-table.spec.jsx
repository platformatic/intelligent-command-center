import React from 'react'
import { test, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import HeadersTable from '~/components/caching/HeadersTable'

test('shows one line per value of a header with multiple values', () => {
  const html = renderToStaticMarkup(
    <HeadersTable headers={{ 'set-cookie': ['a=1', 'b=2'], 'content-type': 'text/html' }} />
  )

  expect(html.match(/set-cookie:/g)).toHaveLength(2)
  expect(html).toContain('>a=1<')
  expect(html).toContain('>b=2<')
  expect(html).toContain('>text/html<')
})
