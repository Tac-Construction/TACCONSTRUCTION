// Shared contact-form rules. Pure and dependency-free so the same validation runs in the
// browser (instant feedback) and on the server (the only check that can be trusted).

export const CONTACT_SERVICES = [
  { value: 'full-renovation', label: 'Full Renovation' },
  { value: 'heating-systems', label: 'Heating Systems' },
  { value: 'roofing', label: 'Roofing' },
  { value: 'plumbing', label: 'Plumbing' },
  { value: 'general-construction', label: 'General Construction' },
  { value: 'other', label: 'Other / Not Sure' },
] as const

export const CONTACT_LIMITS = {
  name: 60,
  email: 254,
  phone: 30,
  messageMin: 10,
  messageMax: 5000,
  /** Maximum accepted request body, in bytes. */
  body: 16 * 1024,
  /** Submissions completed faster than this are treated as automated. */
  minFillMs: 3000,
} as const

/** Name of the hidden honeypot field. Humans never see or fill it. */
export const HONEYPOT_FIELD = 'website_url'

export type ContactFields = {
  firstName: string
  lastName: string
  email: string
  phone: string
  service: string
  message: string
}

export type ContactField = keyof ContactFields
export type ContactErrors = Partial<Record<ContactField, string>>

export const EMPTY_CONTACT_FIELDS: ContactFields = {
  firstName: '',
  lastName: '',
  email: '',
  phone: '',
  service: '',
  message: '',
}

// Deliberately strict: one @, no whitespace, no CR/LF, no quotes or angle brackets, dotted domain.
const EMAIL_PATTERN = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/
const PHONE_PATTERN = /^\+?[0-9 ()./-]{6,30}$/
// Letters (any script), marks, spaces, apostrophes, hyphens and dots.
const NAME_PATTERN = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u

/** Single-line value: strip control characters (including CR/LF) and collapse whitespace. */
function cleanLine(value: unknown) {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Multi-line value: keep line breaks, drop every other control character. */
function cleanMultiline(value: unknown) {
  if (typeof value !== 'string') return ''
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029]/g, '')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
}

export function normaliseContactFields(input: Partial<Record<ContactField, unknown>>): ContactFields {
  return {
    firstName: cleanLine(input.firstName),
    lastName: cleanLine(input.lastName),
    email: cleanLine(input.email).toLowerCase(),
    phone: cleanLine(input.phone),
    service: cleanLine(input.service),
    message: cleanMultiline(input.message),
  }
}

function checkName(value: string, label: string) {
  if (!value) return `Please enter your ${label}.`
  if (value.length > CONTACT_LIMITS.name) return `Your ${label} must be ${CONTACT_LIMITS.name} characters or fewer.`
  if (!NAME_PATTERN.test(value)) return `Please enter a valid ${label}.`
  return undefined
}

/** Validates already-normalised fields. Returns an empty object when everything is valid. */
export function validateContactFields(fields: ContactFields): ContactErrors {
  const errors: ContactErrors = {}

  const firstName = checkName(fields.firstName, 'first name')
  if (firstName) errors.firstName = firstName
  const lastName = checkName(fields.lastName, 'last name')
  if (lastName) errors.lastName = lastName

  if (!fields.email) errors.email = 'Please enter your email address.'
  else if (fields.email.length > CONTACT_LIMITS.email || !EMAIL_PATTERN.test(fields.email))
    errors.email = 'Please enter a valid email address, for example john@example.com.'

  if (fields.phone) {
    const digits = fields.phone.replace(/\D/g, '').length
    if (fields.phone.length > CONTACT_LIMITS.phone || !PHONE_PATTERN.test(fields.phone) || digits < 6 || digits > 15)
      errors.phone = 'Please enter a valid phone number, or leave this field empty.'
  }

  if (fields.service && !CONTACT_SERVICES.some((s) => s.value === fields.service))
    errors.service = 'Please choose a service from the list.'

  if (!fields.message) errors.message = 'Please tell us about your project.'
  else if (fields.message.length < CONTACT_LIMITS.messageMin)
    errors.message = `Please add a little more detail (at least ${CONTACT_LIMITS.messageMin} characters).`
  else if (fields.message.length > CONTACT_LIMITS.messageMax)
    errors.message = `Your message must be ${CONTACT_LIMITS.messageMax} characters or fewer.`

  return errors
}

export function serviceLabel(value: string) {
  return CONTACT_SERVICES.find((s) => s.value === value)?.label ?? ''
}

/** Shape of every JSON response from /api/contact. */
export type ContactResponse =
  | { ok: true }
  | {
      ok: false
      code: 'invalid' | 'rejected' | 'rate_limited' | 'unavailable' | 'send_failed' | 'bad_request'
      errors?: ContactErrors
    }

/**
 * Set to true only after a real enquiry has been delivered end to end in production
 * (Resend domain verified, Vercel variables set, test email received). Until then the
 * Privacy Policy tells visitors the form is not yet confirmed to be working.
 */
export const CONTACT_FORM_VERIFIED = false
