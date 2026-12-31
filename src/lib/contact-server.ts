// Server-side handling for /api/contact. Kept free of Next.js and Resend imports so it can be
// tested with plain Node (`npm test`) and a mocked email sender.

import {
  CONTACT_LIMITS,
  HONEYPOT_FIELD,
  normaliseContactFields,
  serviceLabel,
  validateContactFields,
  type ContactFields,
  type ContactResponse,
} from './contact.ts'

export type ContactConfig = {
  apiKey: string
  from: string
  to: string
}

export type OutgoingEmail = {
  from: string
  to: string
  replyTo: string
  subject: string
  html: string
  text: string
}

export type SendResult = { ok: true } | { ok: false; reason: string }

export type ContactDeps = {
  config: ContactConfig | null
  send: (email: OutgoingEmail, idempotencyKey: string) => Promise<SendResult>
  rateLimiter: RateLimiter
  now?: () => number
}

const ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/
// Either "address" or "Display Name <address>", with no line breaks anywhere.
const FROM = /^(?:[^<>\r\n"]{1,80} <[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+>|[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+)$/

/** Reads Resend settings from the environment. Returns null if anything is missing or malformed. */
export function readContactConfig(env: Record<string, string | undefined>): ContactConfig | null {
  const apiKey = env.RESEND_API_KEY?.trim() ?? ''
  const from = env.CONTACT_FROM_EMAIL?.trim() ?? ''
  const to = env.CONTACT_TO_EMAIL?.trim() ?? ''
  if (!apiKey || !FROM.test(from) || !ADDRESS.test(to)) return null
  return { apiKey, from, to }
}

// ---------------------------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------------------------

export type RateLimiter = (key: string, now: number) => { allowed: true } | { allowed: false; retryAfterSeconds: number }

/**
 * Fixed-window limiter held in memory. On Vercel each serverless instance has its own memory,
 * so this is a best-effort, per-instance guard; the Resend idempotency key and the Vercel
 * Firewall rate-limit rule described in the README cover the distributed case.
 */
export function createRateLimiter(limit: number, windowMs: number, maxKeys = 5000): RateLimiter {
  const hits = new Map<string, { count: number; resetAt: number }>()
  return (key, now) => {
    if (hits.size >= maxKeys) {
      for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k)
      if (hits.size >= maxKeys) hits.delete(hits.keys().next().value as string)
    }
    const entry = hits.get(key)
    if (!entry || entry.resetAt <= now) {
      hits.set(key, { count: 1, resetAt: now + windowMs })
      return { allowed: true }
    }
    entry.count += 1
    if (entry.count > limit) return { allowed: false, retryAfterSeconds: Math.ceil((entry.resetAt - now) / 1000) }
    return { allowed: true }
  }
}

// ---------------------------------------------------------------------------------------------
// Request checks
// ---------------------------------------------------------------------------------------------

function json(body: ContactResponse, status: number, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } })
}

/** Accepts only browser requests made by a page served from this same host. */
function isSameOrigin(request: Request) {
  const fetchSite = request.headers.get('sec-fetch-site')
  if (fetchSite && fetchSite !== 'same-origin') return false
  const origin = request.headers.get('origin')
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host')
  if (!origin || !host) return false
  try {
    return new URL(origin).host === host.split(',')[0].trim()
  } catch {
    return false
  }
}

function clientIp(request: Request) {
  const forwarded = request.headers.get('x-forwarded-for')
  return forwarded?.split(',')[0].trim() || request.headers.get('x-real-ip')?.trim() || 'unknown'
}

/** Reads the body as text, stopping as soon as it exceeds `limit` bytes. */
async function readLimitedBody(request: Request, limit: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (declared > limit) return null
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return null
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

const SUBMISSION_ID = /^[A-Za-z0-9-]{16,64}$/

// ---------------------------------------------------------------------------------------------
// Email content
// ---------------------------------------------------------------------------------------------

export function escapeHtml(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function dublinTime(now: number) {
  return new Intl.DateTimeFormat('en-IE', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone: 'Europe/Dublin',
  }).format(new Date(now))
}

export function buildEnquiryEmail(fields: ContactFields, config: ContactConfig, now: number): OutgoingEmail {
  const name = `${fields.firstName} ${fields.lastName}`
  const service = serviceLabel(fields.service) || 'Not specified'
  const phone = fields.phone || 'Not provided'
  const received = dublinTime(now)
  // Single-line values were stripped of CR/LF during normalisation, so the subject cannot
  // carry extra headers. The length cap keeps it readable in an inbox.
  const subject = `New website enquiry: ${name}${fields.service ? ` (${service})` : ''}`.slice(0, 150)

  const rows: [string, string, string?][] = [
    ['Name', escapeHtml(name)],
    ['Email', escapeHtml(fields.email), `mailto:${encodeURIComponent(fields.email)}`],
    ['Phone', escapeHtml(phone), fields.phone ? `tel:${fields.phone.replace(/[^\d+]/g, '')}` : undefined],
    ['Service', escapeHtml(service)],
    ['Received', escapeHtml(received)],
  ]

  const rowHtml = rows
    .map(
      ([label, value, href]) => `
          <tr>
            <td style="padding:10px 0;border-bottom:1px solid #ECE7E1;width:110px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#8C1022;vertical-align:top;">${label}</td>
            <td style="padding:10px 0;border-bottom:1px solid #ECE7E1;font-size:15px;color:#111111;">${
              href ? `<a href="${escapeHtml(href)}" style="color:#111111;">${value}</a>` : value
            }</td>
          </tr>`,
    )
    .join('')

  const html = `<!DOCTYPE html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#F7F4F0;font-family:Arial,Helvetica,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#FFFFFF;border:1px solid #E6E0D9;">
      <tr>
        <td style="background:#111111;padding:20px 28px;color:#FFFFFF;font-size:13px;letter-spacing:.16em;text-transform:uppercase;">
          T.A.C Construction &middot; New website enquiry
        </td>
      </tr>
      <tr>
        <td style="padding:24px 28px 8px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rowHtml}
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:16px 28px 8px;font-size:11px;letter-spacing:.12em;text-transform:uppercase;color:#8C1022;">Message</td>
      </tr>
      <tr>
        <td style="padding:0 28px 24px;font-size:15px;line-height:1.6;color:#111111;white-space:pre-wrap;">${escapeHtml(fields.message)}</td>
      </tr>
      <tr>
        <td style="padding:16px 28px;border-top:1px solid #ECE7E1;font-size:12px;color:#6B6B6B;">
          Sent from the contact form on tacconstruction.ie. Reply to this email to respond directly to ${escapeHtml(fields.firstName)}.
        </td>
      </tr>
    </table>
  </body>
</html>`

  const text = [
    'New website enquiry - T.A.C Construction',
    '',
    `Name: ${name}`,
    `Email: ${fields.email}`,
    `Phone: ${phone}`,
    `Service: ${service}`,
    `Received: ${received}`,
    '',
    'Message:',
    fields.message,
    '',
    '--',
    `Sent from the contact form on tacconstruction.ie. Reply to this email to respond directly to ${fields.firstName}.`,
  ].join('\n')

  return { from: config.from, to: config.to, replyTo: fields.email, subject, html, text }
}

// ---------------------------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------------------------

export async function handleContactRequest(request: Request, deps: ContactDeps): Promise<Response> {
  const now = deps.now?.() ?? Date.now()

  if (!isSameOrigin(request)) return json({ ok: false, code: 'rejected' }, 403)

  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
    return json({ ok: false, code: 'bad_request' }, 415)

  const raw = await readLimitedBody(request, CONTACT_LIMITS.body)
  if (raw === null) return json({ ok: false, code: 'bad_request' }, 413)

  let payload: Record<string, unknown>
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    payload = parsed as Record<string, unknown>
  } catch {
    return json({ ok: false, code: 'bad_request' }, 400)
  }

  const limit = deps.rateLimiter(clientIp(request), now)
  if (!limit.allowed)
    return json({ ok: false, code: 'rate_limited' }, 429, { 'Retry-After': String(limit.retryAfterSeconds) })

  const submissionId = payload.submissionId
  const startedAt = payload.startedAt
  if (typeof submissionId !== 'string' || !SUBMISSION_ID.test(submissionId) || typeof startedAt !== 'number')
    return json({ ok: false, code: 'bad_request' }, 400)

  // Spam signals: a filled honeypot, or a form completed faster than a person can type.
  const honeypot = payload[HONEYPOT_FIELD]
  if ((typeof honeypot === 'string' && honeypot.trim() !== '') || now - startedAt < CONTACT_LIMITS.minFillMs)
    return json({ ok: false, code: 'rejected' }, 400)

  const fields = normaliseContactFields(payload)
  const errors = validateContactFields(fields)
  if (Object.keys(errors).length > 0) return json({ ok: false, code: 'invalid', errors }, 422)

  if (!deps.config) {
    console.error('[contact] Email delivery is not configured (RESEND_API_KEY / CONTACT_FROM_EMAIL / CONTACT_TO_EMAIL).')
    return json({ ok: false, code: 'unavailable' }, 503)
  }

  const email = buildEnquiryEmail(fields, deps.config, now)
  let result: SendResult
  try {
    result = await deps.send(email, `contact-form/${submissionId}`)
  } catch {
    result = { ok: false, reason: 'exception' }
  }

  if (!result.ok) {
    // Only the provider's error code is logged: never names, addresses or message content.
    console.error(`[contact] Email provider rejected the enquiry (${result.reason}).`)
    return json({ ok: false, code: 'send_failed' }, 502)
  }

  return json({ ok: true }, 200)
}
