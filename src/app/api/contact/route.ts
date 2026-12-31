import { Resend } from 'resend'
import { createRateLimiter, handleContactRequest, readContactConfig, type ContactConfig } from '@/lib/contact-server'

// 5 enquiries per IP address per 10 minutes, per serverless instance.
const rateLimiter = createRateLimiter(5, 10 * 60 * 1000)

let client: { apiKey: string; resend: Resend } | null = null

function resendFor(config: ContactConfig) {
  if (!client || client.apiKey !== config.apiKey) client = { apiKey: config.apiKey, resend: new Resend(config.apiKey) }
  return client.resend
}

export async function POST(request: Request) {
  const config = readContactConfig(process.env)

  return handleContactRequest(request, {
    config,
    rateLimiter,
    send: async (email, idempotencyKey) => {
      if (!config) return { ok: false, reason: 'not_configured' }
      const { error } = await resendFor(config).emails.send(email, { idempotencyKey })
      return error ? { ok: false, reason: error.name } : { ok: true }
    },
  })
}
