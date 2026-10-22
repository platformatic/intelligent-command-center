'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { buildEmailNotification } = require('../lib/email-notification')

test('email renders each severity with a readable plain-text alternative', () => {
  for (const [level, label, color] of [
    ['info', 'Info', '#2563eb'],
    ['warn', 'Warning', '#b45309'],
    ['critical', 'Critical', '#b91c1c']
  ]) {
    const email = buildEmailNotification({
      level,
      sourceService: 'scaler',
      title: 'Application scaled',
      message: 'Replicas: 2 → 3\nReason: high CPU'
    })

    assert.equal(email.subject, `[${label}] Application scaled`)
    assert.equal(email.text, `${label} · Service: scaler\n\nApplication scaled\n\nReplicas: 2 → 3\nReason: high CPU`)
    assert.ok(email.html.includes(`border-top:4px solid ${color}`))
    assert.ok(email.html.includes('Replicas: 2 → 3<br>Reason: high CPU'))
  }
})

test('notification content cannot inject HTML into email', () => {
  const email = buildEmailNotification({
    level: 'warn',
    sourceService: 'scaler',
    title: '<img src=x onerror="alert(1)">',
    message: "<script>bad()</script> & 'quoted'\r\nSecond line"
  })

  assert.ok(!email.html.includes('<img'))
  assert.ok(!email.html.includes('<script>'))
  assert.ok(email.html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'))
  assert.ok(email.html.includes('&lt;script&gt;bad()&lt;/script&gt; &amp; &#39;quoted&#39;<br>Second line'))
})
