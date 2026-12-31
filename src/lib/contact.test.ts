// Run with `npm test` (Node's built-in test runner). Email delivery is always mocked here.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { HONEYPOT_FIELD, normaliseContactFields, validateContactFields } from './contact.ts'
import {
  createRateLimiter,
  handleContactRequest,
  readContactConfig,
  type ContactConfig,
  type OutgoingEmail,
  type SendResult,
} from './contact-server.ts'

const NOW = 1_800_000_000_000
const CONFIG: ContactConfig = {
  apiKey: 're_test_key',
  from: 'TAC Construction Website <website@tacconstruction.ie>',
  to: 'inbox@example.com',
}

const VALID = {
  firstName: 'Seán',
  lastName: "O'Brien",
  email: 'Sean@Example.ie',
  phone: '+353 85 123 4567',
  service: 'roofing',
  message: 'We need a new roof on a semi-detached house in Dublin 12.',
}

function payload(overrides: Record<string, unknown> = {}) {
  return {
    ...VALID,
    [HONEYPOT_FIELD]: '',
    startedAt: NOW - 60_000,
    submissionId: '3f1c2b9e-7a4d-4c1e-9b2f-0a1b2c3d4e5f',
    ...overrides,
  }
}

function request(body: unknown, headers: Record<string, string> = {}) {
  return new Request('https://tacconstruction.ie/api/contact', {
    method: 'POST',
    headers: {
      host: 'tacconstruction.ie',
      origin: 'https://tacconstruction.ie',
      'sec-fetch-site': 'same-origin',
      'content-type': 'application/json',
      'x-forwarded-for': '203.0.113.7',
      ...headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function setup(options: { config?: ContactConfig | null; result?: SendResult | Error } = {}) {
  const sent: { email: OutgoingEmail; key: string }[] = []
  const deps = {
    config: options.config === undefined ? CONFIG : options.config,
    rateLimiter: createRateLimiter(5, 10 * 60 * 1000),
    now: () => NOW,
    send: async (email: OutgoingEmail, key: string): Promise<SendResult> => {
      sent.push({ email, key })
      if (options.result instanceof Error) throw options.result
      return options.result ?? { ok: true }
    },
  }
  const call = async (req: Request) => {
    const res = await handleContactRequest(req, deps)
    return { status: res.status, body: await res.json(), headers: res.headers }
  }
  return { sent, call }
}

// Keep the handler's error logging out of the test output.
console.error = () => {}

describe('validation', () => {
  it('accepts a complete enquiry and normalises the email', () => {
    const fields = normaliseContactFields(VALID)
    assert.deepEqual(validateContactFields(fields), {})
    assert.equal(fields.email, 'sean@example.ie')
  })

  it('reports every required field when empty', () => {
    const errors = validateContactFields(normaliseContactFields({}))
    assert.deepEqual(Object.keys(errors).sort(), ['email', 'firstName', 'lastName', 'message'])
  })

  it('rejects malformed values', () => {
    const errors = validateContactFields(
      normaliseContactFields({ ...VALID, email: 'not-an-email', phone: 'call me', service: 'hacking', message: 'hi' }),
    )
    assert.deepEqual(Object.keys(errors).sort(), ['email', 'message', 'phone', 'service'])
  })

  it('rejects messages over the length limit', () => {
    const errors = validateContactFields(normaliseContactFields({ ...VALID, message: 'x'.repeat(5001) }))
    assert.ok(errors.message)
  })

  it('strips line breaks from single-line fields (header injection)', () => {
    const fields = normaliseContactFields({ ...VALID, email: 'a@b.com\r\nBcc: victim@example.com' })
    assert.ok(!/[\r\n]/.test(fields.email))
    assert.ok(validateContactFields(fields).email)
  })
})

describe('POST /api/contact', () => {
  it('sends a valid enquiry with the customer only as Reply-To', async () => {
    const { sent, call } = setup()
    const res = await call(request(payload()))
    assert.equal(res.status, 200)
    assert.deepEqual(res.body, { ok: true })
    assert.equal(sent.length, 1)
    const { email, key } = sent[0]
    assert.equal(email.from, CONFIG.from)
    assert.equal(email.to, CONFIG.to)
    assert.equal(email.replyTo, 'sean@example.ie')
    assert.match(email.subject, /^New website enquiry: Seán O'Brien \(Roofing\)$/)
    assert.match(email.text, /Phone: \+353 85 123 4567/)
    assert.equal(key, 'contact-form/3f1c2b9e-7a4d-4c1e-9b2f-0a1b2c3d4e5f')
    assert.equal(res.headers.get('cache-control'), 'no-store')
  })

  it('escapes HTML in the email body', async () => {
    const { sent, call } = setup()
    await call(request(payload({ message: '<script>alert(1)</script> <img src=x onerror=alert(1)>' })))
    const html = sent[0].email.html
    assert.ok(!html.includes('<script>'))
    assert.ok(!html.includes('<img'))
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  })

  it('returns field errors and does not send invalid enquiries', async () => {
    const { sent, call } = setup()
    const res = await call(request(payload({ email: 'bad', firstName: '' })))
    assert.equal(res.status, 422)
    assert.equal(res.body.code, 'invalid')
    assert.ok(res.body.errors.email && res.body.errors.firstName)
    assert.equal(sent.length, 0)
  })

  it('rejects a name carrying an injected header', async () => {
    const { sent, call } = setup()
    const res = await call(request(payload({ lastName: "O'Brien\r\nBcc: victim@example.com" })))
    assert.equal(res.status, 422)
    assert.equal(sent.length, 0)
  })

  it('reports unavailable (never success) when Resend is not configured', async () => {
    const { sent, call } = setup({ config: null })
    const res = await call(request(payload()))
    assert.equal(res.status, 503)
    assert.deepEqual(res.body, { ok: false, code: 'unavailable' })
    assert.equal(sent.length, 0)
  })

  it('reports a failure when the provider rejects the email', async () => {
    const { call } = setup({ result: { ok: false, reason: 'validation_error' } })
    const res = await call(request(payload()))
    assert.equal(res.status, 502)
    assert.equal(res.body.code, 'send_failed')
  })

  it('reports a failure when the provider throws', async () => {
    const { call } = setup({ result: new Error('network down') })
    const res = await call(request(payload()))
    assert.equal(res.status, 502)
    assert.equal(res.body.code, 'send_failed')
  })

  it('rejects a filled honeypot without sending', async () => {
    const { sent, call } = setup()
    const res = await call(request(payload({ [HONEYPOT_FIELD]: 'https://spam.example' })))
    assert.equal(res.status, 400)
    assert.equal(res.body.code, 'rejected')
    assert.equal(sent.length, 0)
  })

  it('rejects forms submitted faster than a person can type', async () => {
    const { sent, call } = setup()
    const res = await call(request(payload({ startedAt: NOW - 500 })))
    assert.equal(res.status, 400)
    assert.equal(sent.length, 0)
  })

  it('rejects cross-site and origin-less requests', async () => {
    const { sent, call } = setup()
    assert.equal((await call(request(payload(), { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }))).status, 403)
    assert.equal((await call(request(payload(), { origin: 'https://evil.example', 'sec-fetch-site': '' }))).status, 403)
    const noOrigin = request(payload())
    noOrigin.headers.delete('origin')
    assert.equal((await call(noOrigin)).status, 403)
    assert.equal(sent.length, 0)
  })

  it('rejects oversized, non-JSON and malformed bodies', async () => {
    const { sent, call } = setup()
    assert.equal((await call(request(payload({ message: 'x'.repeat(20_000) })))).status, 413)
    assert.equal((await call(request(payload(), { 'content-type': 'text/plain' }))).status, 415)
    assert.equal((await call(request('{not json'))).status, 400)
    assert.equal((await call(request('[1,2,3]'))).status, 400)
    assert.equal((await call(request(payload({ submissionId: 'short' })))).status, 400)
    assert.equal(sent.length, 0)
  })

  it('rate-limits repeated submissions from the same IP', async () => {
    const { sent, call } = setup()
    for (let i = 0; i < 5; i++) assert.equal((await call(request(payload()))).status, 200)
    const blocked = await call(request(payload()))
    assert.equal(blocked.status, 429)
    assert.equal(blocked.body.code, 'rate_limited')
    assert.ok(Number(blocked.headers.get('retry-after')) > 0)
    assert.equal(sent.length, 5)
    // A different visitor is unaffected.
    assert.equal((await call(request(payload(), { 'x-forwarded-for': '198.51.100.20' }))).status, 200)
  })

  it('reuses the idempotency key for duplicate requests so Resend sends once', async () => {
    const { sent, call } = setup()
    await call(request(payload()))
    await call(request(payload()))
    assert.equal(sent[0].key, sent[1].key)
  })
})

describe('configuration', () => {
  it('requires all three variables in a safe format', () => {
    assert.equal(readContactConfig({}), null)
    assert.equal(readContactConfig({ RESEND_API_KEY: 'k', CONTACT_FROM_EMAIL: '', CONTACT_TO_EMAIL: 'a@b.ie' }), null)
    assert.equal(
      readContactConfig({ RESEND_API_KEY: 'k', CONTACT_FROM_EMAIL: 'Name <a@b.ie>\r\nBcc: x@y.ie', CONTACT_TO_EMAIL: 'a@b.ie' }),
      null,
    )
    assert.deepEqual(
      readContactConfig({ RESEND_API_KEY: ' k ', CONTACT_FROM_EMAIL: 'TAC <web@tacconstruction.ie>', CONTACT_TO_EMAIL: 'a@b.ie' }),
      { apiKey: 'k', from: 'TAC <web@tacconstruction.ie>', to: 'a@b.ie' },
    )
  })
})
