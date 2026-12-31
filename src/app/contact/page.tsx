'use client'

import Image from 'next/image'
import Link from 'next/link'
import { motion } from 'framer-motion'
import { useRef, useState } from 'react'
import Navbar from '@/components/Navbar'
import Footer from '@/components/Footer'
import { EMAIL, EMAIL_URL, PHONE_DISPLAY, PHONE_URL } from '@/lib/seo'
import { WHATSAPP_URL } from '@/components/WhatsAppWidget'
import { trackConsentedEvent } from '@/components/CookieConsent'
import {
  CONTACT_LIMITS,
  CONTACT_SERVICES,
  EMPTY_CONTACT_FIELDS,
  HONEYPOT_FIELD,
  normaliseContactFields,
  validateContactFields,
  type ContactErrors,
  type ContactField,
  type ContactResponse,
} from '@/lib/contact'

const F = 'var(--font-outfit), sans-serif'

const inputStyle: React.CSSProperties = {
  width: '100%',
  fontFamily: F,
  fontSize: 14,
  fontWeight: 500,
  padding: '16px 18px',
  background: '#FFFFFF',
  color: '#111111',
  outline: 'none',
  border: '1px solid rgba(17,17,17,0.12)',
  transition: 'border-color 0.2s, box-shadow 0.2s',
  boxSizing: 'border-box',
}

const labelStyle: React.CSSProperties = {
  fontFamily: F,
  fontSize: 10,
  fontWeight: 600,
  letterSpacing: '0.16em',
  textTransform: 'uppercase',
  color: 'rgba(17,17,17,0.48)',
  display: 'block',
  marginBottom: 10,
}

const fieldWrap: React.CSSProperties = { marginBottom: 24 }

const errorTextStyle: React.CSSProperties = {
  fontFamily: F,
  fontSize: 12,
  lineHeight: 1.5,
  color: '#B00D27',
  marginTop: 8,
}

const FIELD_ORDER: ContactField[] = ['firstName', 'lastName', 'email', 'phone', 'service', 'message']
const FIELD_IDS: Record<ContactField, string> = {
  firstName: 'contact-first-name',
  lastName: 'contact-last-name',
  email: 'contact-email',
  phone: 'contact-phone',
  service: 'contact-service',
  message: 'contact-message',
}

type Status = 'idle' | 'submitting' | 'success' | 'invalid' | 'rate_limited' | 'failed'

function newSubmissionId() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`
}

export default function ContactPage() {
  const [formData, setFormData] = useState(EMPTY_CONTACT_FIELDS)
  const [errors, setErrors] = useState<ContactErrors>({})
  const [status, setStatus] = useState<Status>('idle')
  const startedAt = useRef<number | null>(null)
  const honeypot = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const statusRef = useRef<HTMLDivElement>(null)

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const name = e.target.name as ContactField
    startedAt.current ??= Date.now()
    setFormData((prev) => ({ ...prev, [name]: e.target.value }))
    if (errors[name]) setErrors((prev) => ({ ...prev, [name]: undefined }))
    if (status === 'success') setStatus('idle')
  }

  const onFocus = (e: React.FocusEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    startedAt.current ??= Date.now()
    e.currentTarget.style.borderColor = '#C8102E'
    e.currentTarget.style.boxShadow = '0 0 0 3px rgba(200,16,46,0.08)'
  }

  const onBlur = (e: React.FocusEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const invalid = Boolean(errors[e.currentTarget.name as ContactField])
    e.currentTarget.style.borderColor = invalid ? '#B00D27' : 'rgba(17,17,17,0.12)'
    e.currentTarget.style.boxShadow = 'none'
  }

  const focusFirstError = (found: ContactErrors) => {
    const first = FIELD_ORDER.find((field) => found[field])
    if (first) document.getElementById(FIELD_IDS[first])?.focus()
  }

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (submitting.current) return

    const fields = normaliseContactFields(formData)
    const found = validateContactFields(fields)
    if (Object.keys(found).length > 0) {
      setErrors(found)
      setStatus('invalid')
      focusFirstError(found)
      return
    }

    submitting.current = true
    setErrors({})
    setStatus('submitting')

    let next: Status = 'failed'
    try {
      const response = await fetch('/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...fields,
          [HONEYPOT_FIELD]: honeypot.current?.value ?? '',
          startedAt: startedAt.current ?? Date.now(),
          submissionId: newSubmissionId(),
        }),
      })
      const result = (await response.json().catch(() => null)) as ContactResponse | null

      if (response.ok && result?.ok) {
        next = 'success'
        setFormData(EMPTY_CONTACT_FIELDS)
        startedAt.current = null
        trackConsentedEvent('generate_lead', { form_id: 'contact_enquiry' })
      } else if (result && !result.ok && result.code === 'invalid' && result.errors) {
        next = 'invalid'
        setErrors(result.errors)
        focusFirstError(result.errors)
      } else if (result && !result.ok && result.code === 'rate_limited') {
        next = 'rate_limited'
      }
    } catch {
      next = 'failed'
    }

    submitting.current = false
    setStatus(next)
    if (next !== 'invalid') requestAnimationFrame(() => statusRef.current?.focus())
  }

  const fieldProps = (field: ContactField) => ({
    id: FIELD_IDS[field],
    name: field,
    value: formData[field],
    onChange: handleChange,
    onFocus,
    onBlur,
    'aria-invalid': errors[field] ? true : undefined,
    'aria-describedby': errors[field] ? `${FIELD_IDS[field]}-error` : undefined,
    style: errors[field] ? { ...inputStyle, border: '1px solid #B00D27' } : inputStyle,
  })

  const fieldError = (field: ContactField) =>
    errors[field] ? (
      <p id={`${FIELD_IDS[field]}-error`} style={errorTextStyle}>
        {errors[field]}
      </p>
    ) : null

  const isSubmitting = status === 'submitting'

  return (
    <>
      <Navbar />
      <main className="page-main" style={{ background: '#F7F4F0' }}>
        <section className="page-hero" aria-labelledby="contact-heading">
          <Image className="page-hero-image" src="/images/hero/hero-placeholder.jpg" alt="" fill preload sizes="100vw" />
          <div className="page-hero-overlay" aria-hidden="true" />
          <div className="page-hero-content">
            <h1 id="contact-heading" className="page-hero-title">Let&apos;s build something exceptional.</h1>
            <p className="page-hero-description">
              Tell us about your project and we&apos;ll get back to you within 24 hours.
            </p>
          </div>
        </section>

        <section className="section-shell" style={{ background: '#F7F4F0', borderBottom: '1px solid rgba(13,13,13,0.08)' }}>
          <div className="responsive-two-col" style={{ gap: 32, alignItems: 'start' }}>
            <div
              style={{
                background: '#FFFFFF',
                border: '1px solid rgba(17,17,17,0.08)',
                padding: 'clamp(22px, 5vw, 32px) clamp(18px, 5vw, 30px)',
              }}
            >
              <div style={{ fontFamily: F, fontSize: 10, fontWeight: 600, letterSpacing: '0.18em', textTransform: 'uppercase', color: '#8C1022', marginBottom: 22 }}>
                Direct Contact
              </div>

              <div style={{ display: 'grid', gap: 14 }}>
                {[
                  { label: 'Phone', val: PHONE_DISPLAY, href: PHONE_URL },
                  { label: 'WhatsApp', val: 'Chat With Us', href: WHATSAPP_URL, external: true },
                  { label: 'Email', val: EMAIL, href: EMAIL_URL },
                  { label: 'Location', val: 'Dublin, Ireland' },
                ].map((item) => (
                  <div
                    key={item.label}
                    style={{
                      border: '1px solid rgba(17,17,17,0.08)',
                      background: '#FCFCFC',
                      padding: '16px 18px',
                    }}
                  >
                    <div style={{ fontFamily: F, fontSize: 10, fontWeight: 600, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'rgba(17,17,17,0.44)', marginBottom: 6 }}>
                      {item.label}
                    </div>
                    <div style={{ fontFamily: F, fontSize: 15, fontWeight: 500, color: item.label === 'WhatsApp' ? '#1D7A47' : '#111111' }}>
                      {item.href ? (
                        <a
                          href={item.href}
                          style={{ color: 'inherit', textDecoration: 'none' }}
                          {...(item.external
                            ? {
                                target: '_blank',
                                rel: 'noopener noreferrer',
                                'aria-label': `${item.val} on WhatsApp (opens in a new tab)`,
                              }
                            : {})}
                        >
                          {item.val}
                        </a>
                      ) : (
                        item.val
                      )}
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ marginTop: 24, paddingTop: 22, borderTop: '1px solid rgba(17,17,17,0.08)' }}>
                <p style={{ fontFamily: F, fontSize: 14, lineHeight: 1.7, color: 'rgba(17,17,17,0.62)', marginBottom: 12 }}>
                  Response within <strong style={{ color: '#111111' }}>24 hours</strong> for new enquiries.
                </p>
                <div style={{ fontFamily: F, fontSize: 10, fontWeight: 600, letterSpacing: '0.16em', textTransform: 'uppercase', color: '#8C1022' }}>
                  100% Irish Owned
                </div>
              </div>
            </div>

            <div
              style={{
                background: '#FFFFFF',
                border: '1px solid rgba(17,17,17,0.08)',
                padding: 'clamp(24px, 5vw, 34px) clamp(18px, 5vw, 34px) clamp(22px, 5vw, 30px)',
              }}
            >
              <div style={{ fontFamily: F, fontSize: 10, fontWeight: 600, letterSpacing: '0.18em', textTransform: 'uppercase', color: '#8C1022', marginBottom: 28 }}>
                Project Enquiry
              </div>

              <form onSubmit={handleSubmit} noValidate aria-busy={isSubmitting} aria-describedby="contact-form-status">
                <div className="responsive-two-col" style={{ gap: 20 }}>
                  <div style={fieldWrap}>
                    <label htmlFor="contact-first-name" style={labelStyle}>First Name <span aria-hidden="true">*</span></label>
                    <input {...fieldProps('firstName')} autoComplete="given-name" required maxLength={CONTACT_LIMITS.name} placeholder="John" />
                    {fieldError('firstName')}
                  </div>
                  <div style={fieldWrap}>
                    <label htmlFor="contact-last-name" style={labelStyle}>Last Name <span aria-hidden="true">*</span></label>
                    <input {...fieldProps('lastName')} autoComplete="family-name" required maxLength={CONTACT_LIMITS.name} placeholder="Murphy" />
                    {fieldError('lastName')}
                  </div>
                </div>

                <div className="responsive-two-col" style={{ gap: 20 }}>
                  <div style={fieldWrap}>
                    <label htmlFor="contact-email" style={labelStyle}>Email <span aria-hidden="true">*</span></label>
                    <input {...fieldProps('email')} type="email" autoComplete="email" required maxLength={CONTACT_LIMITS.email} placeholder="john@example.com" />
                    {fieldError('email')}
                  </div>
                  <div style={fieldWrap}>
                    <label htmlFor="contact-phone" style={labelStyle}>Phone</label>
                    <input {...fieldProps('phone')} type="tel" autoComplete="tel" maxLength={CONTACT_LIMITS.phone} placeholder="+353..." />
                    {fieldError('phone')}
                  </div>
                </div>

                <div style={fieldWrap}>
                  <label htmlFor="contact-service" style={labelStyle}>Service Required</label>
                  <select {...fieldProps('service')} style={{ ...fieldProps('service').style, appearance: 'none', cursor: 'pointer' }}>
                    <option value="">Select a service...</option>
                    {CONTACT_SERVICES.map((service) => (
                      <option key={service.value} value={service.value}>
                        {service.label}
                      </option>
                    ))}
                  </select>
                  {fieldError('service')}
                </div>

                <div style={fieldWrap}>
                  <label htmlFor="contact-message" style={labelStyle}>Message <span aria-hidden="true">*</span></label>
                  <textarea
                    {...fieldProps('message')}
                    style={{ ...fieldProps('message').style, minHeight: 144, resize: 'vertical' }}
                    required
                    maxLength={CONTACT_LIMITS.messageMax}
                    placeholder="Tell us about your project scope, timeline, and what kind of help you need."
                  />
                  {fieldError('message')}
                </div>

                {/* Honeypot: hidden from people and assistive technology; bots that fill every field are rejected. */}
                <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', width: 1, height: 1, overflow: 'hidden' }}>
                  <label htmlFor="contact-website-url">Leave this field empty</label>
                  <input ref={honeypot} id="contact-website-url" name={HONEYPOT_FIELD} type="text" tabIndex={-1} autoComplete="off" defaultValue="" />
                </div>

                <div
                  id="contact-form-status"
                  ref={statusRef}
                  tabIndex={-1}
                  role={status === 'success' ? 'status' : 'alert'}
                  style={{ outline: 'none' }}
                >
                  {status === 'success' && (
                    <div style={{ fontFamily: F, fontSize: 14, lineHeight: 1.6, color: '#14532D', background: '#F0F7F2', border: '1px solid rgba(29,122,71,0.3)', padding: '14px 16px', marginBottom: 20 }}>
                      <strong>Thank you, your enquiry has been sent.</strong> We&apos;ll get back to you within 24 hours.
                    </div>
                  )}
                  {status === 'invalid' && (
                    <p style={{ ...errorTextStyle, marginTop: 0, marginBottom: 16 }}>Please check the highlighted fields and try again.</p>
                  )}
                  {(status === 'failed' || status === 'rate_limited') && (
                    <div style={{ fontFamily: F, fontSize: 14, lineHeight: 1.6, color: '#7A0A1C', background: '#FDF2F3', border: '1px solid rgba(176,13,39,0.25)', padding: '14px 16px', marginBottom: 20 }}>
                      <strong>
                        {status === 'rate_limited'
                          ? 'You have sent several enquiries in a short time.'
                          : 'Sorry, we couldn\u2019t send your enquiry right now.'}
                      </strong>{' '}
                      Your details are still in the form{status === 'rate_limited' ? ', so you can try again in a few minutes' : ' so you can try again'}. You can also
                      call us on{' '}
                      <a href={PHONE_URL} style={{ color: 'inherit' }}>
                        {PHONE_DISPLAY}
                      </a>{' '}
                      or{' '}
                      <a href={WHATSAPP_URL} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>
                        message us on WhatsApp
                      </a>
                      .
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 20, flexWrap: 'wrap', marginTop: 8 }}>
                  <motion.button
                    type="submit"
                    disabled={isSubmitting}
                    aria-disabled={isSubmitting}
                    whileHover={isSubmitting ? undefined : { y: -1 }}
                    style={{
                      background: '#C8102E',
                      color: '#FFFFFF',
                      fontFamily: F,
                      fontSize: 11,
                      fontWeight: 600,
                      letterSpacing: '0.16em',
                      textTransform: 'uppercase',
                      padding: '15px 28px',
                      border: '1px solid #A80C24',
                      cursor: isSubmitting ? 'wait' : 'pointer',
                      opacity: isSubmitting ? 0.7 : 1,
                    }}
                  >
                    {isSubmitting ? 'Sending…' : 'Send Enquiry'}
                  </motion.button>
                  <div style={{ fontFamily: F, fontSize: 12, color: 'rgba(17,17,17,0.48)' }}>
                    Your details stay private and are used only for this enquiry.{' '}
                    <Link href="/privacy-policy" style={{ color: '#8C1022', textUnderlineOffset: 3 }}>
                      Privacy Policy
                    </Link>
                  </div>
                </div>
              </form>
            </div>
          </div>
        </section>

        <section className="section-shell" style={{ background: '#FFFFFF', borderBottom: '1px solid rgba(13,13,13,0.08)' }}>
          <div style={{ fontFamily: F, fontSize: 10, fontWeight: 600, letterSpacing: '0.18em', textTransform: 'uppercase', color: '#8C1022', marginBottom: 16 }}>
            Location
          </div>
          <div
            style={{
              minHeight: 320,
              border: '1px solid rgba(17,17,17,0.12)',
              background: 'linear-gradient(180deg, #EEF1F3, #E4E8EA)',
              position: 'relative',
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                position: 'absolute',
                inset: 0,
                backgroundImage: 'linear-gradient(rgba(17,17,17,0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(17,17,17,0.06) 1px, transparent 1px)',
                backgroundSize: '32px 32px',
              }}
            />
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 24,
              }}
            >
              <div
                style={{
                  textAlign: 'center',
                  background: 'rgba(255,255,255,0.85)',
                  border: '1px solid rgba(17,17,17,0.1)',
                  padding: '16px 22px',
                }}
              >
                <div style={{ fontFamily: F, fontSize: 10, fontWeight: 600, letterSpacing: '0.18em', textTransform: 'uppercase', color: '#111111' }}>
                  Google Map Placeholder — Dublin, Ireland
                </div>
                <div style={{ fontFamily: F, fontSize: 13, color: 'rgba(17,17,17,0.58)', marginTop: 8 }}>
                  Replace with an embedded map or static map image when ready.
                </div>
              </div>
            </div>
          </div>
        </section>

        <Footer />
      </main>
    </>
  )
}
