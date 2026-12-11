import { convertToTamilScript } from './chat.js'
import { isProperTamilReply } from './language.js'

const SARVAM_TTS_URL = 'https://api.sarvam.ai/text-to-speech'
export const SARVAM_MODEL = 'bulbul:v4-flash'

/** Documented Bulbul v4 Flash Tamil speakers are male narration/ads personas only. */
export const TAMIL_SPEAKER = 'gokul_ta_narration'
export const TAMIL_SPEAKER_ALT = 'vijay_ta_narration'
/** Documented English edtech personas. */
export const ENGLISH_SPEAKER_FEMALE = 'simran_en_edtech'
export const ENGLISH_SPEAKER_MALE = 'kalpit_en_edtech'
/** @deprecated use ENGLISH_SPEAKER_FEMALE — kept for existing tests */
export const ENGLISH_SPEAKER = ENGLISH_SPEAKER_FEMALE

const TAMIL_SCRIPT = /[\u0B80-\u0BFF]/
const MAX_TTS_CHARS = 2500
const REQUEST_TIMEOUT_MS = 30000

/**
 * Resolve language_code + speaker for Sarvam Bulbul v4 Flash.
 * Tamil script → ta-IN + Tamil speaker.
 * Latin Tanglish (no Tamil script) → en-IN + English speaker so Latin text is not forced through a Tamil persona.
 * Explicit preferredLanguage overrides auto detection when set to ta|en|ta-IN|en-IN.
 * Gender changes English speakers. Tamil v4 Flash has no female persona in the catalog.
 */
export function resolveSpeechProfile(text, preferredLanguage = 'auto', gender = 'female') {
  const preferred = normalizePreferredLanguage(preferredLanguage)
  const voiceGender = gender === 'male' ? 'male' : 'female'
  const englishSpeaker = voiceGender === 'male' ? ENGLISH_SPEAKER_MALE : ENGLISH_SPEAKER_FEMALE

  if (preferred === 'ta') {
    return {
      language_code: 'ta-IN',
      speaker: TAMIL_SPEAKER,
      profile: 'tamil',
      genderApplied: false,
    }
  }
  if (preferred === 'en') {
    return {
      language_code: 'en-IN',
      speaker: englishSpeaker,
      profile: 'english',
      genderApplied: true,
    }
  }

  const sample = String(text || '')
  if (TAMIL_SCRIPT.test(sample)) {
    return {
      language_code: 'ta-IN',
      speaker: TAMIL_SPEAKER,
      profile: 'tamil',
      genderApplied: false,
    }
  }
  return {
    language_code: 'en-IN',
    speaker: englishSpeaker,
    profile: 'english_or_tanglish_latin',
    genderApplied: true,
  }
}

export function isSarvamConfigured(env = process.env) {
  const key = env.SARVAM_API_KEY || ''
  return typeof key === 'string' && key.trim().length > 10 && !key.includes('YOUR_SARVAM')
}

export function sanitizeSarvamMessage(message, secret = '') {
  let text = String(message || '')
  if (secret) text = text.split(secret).join('[redacted]')
  text = text.replace(/api-subscription-key["'\s:=]+[^\s"',}]+/gi, 'api-subscription-key:[redacted]')
  return text.replace(/\s+/g, ' ').trim().slice(0, 240)
}

/**
 * Call Sarvam text-to-speech (Bulbul v4 Flash). Returns base64 WAV audio.
 * deps.fetch can be injected for tests. Never logs the API key.
 */
export async function synthesizeSpeech({ text, language, speaker, gender }, deps = {}) {
  const apiKey = process.env.SARVAM_API_KEY || ''
  if (!isSarvamConfigured()) {
    const error = new Error('Voice synthesis is not configured yet.')
    error.statusCode = 503
    throw error
  }

  const cleaned = String(text || '').trim()
  if (!cleaned) {
    const error = new Error('Text is required for speech synthesis.')
    error.statusCode = 400
    throw error
  }
  if (cleaned.length > MAX_TTS_CHARS) {
    const error = new Error('Text is too long for speech synthesis.')
    error.statusCode = 400
    throw error
  }

  const profile = resolveSpeechProfile(cleaned, language, gender)
  let speechText = cleaned
  let convertedToTamil = false

  if (profile.language_code === 'ta-IN' && !isProperTamilReply(cleaned)) {
    // Old Tanglish or non-Tamil message played while Tamil mode is selected:
    // convert to proper Tamil Unicode script before synthesis without altering stored chat history.
    const convert = deps.convertToTamil || ((value) => convertToTamilScript(value))
    try {
      const converted = await convert(cleaned)
      if (!converted || !isProperTamilReply(converted)) {
        const error = new Error('Could not prepare Tamil voice for this message.')
        error.statusCode = 502
        throw error
      }
      speechText = converted
      convertedToTamil = true
    } catch (err) {
      if (err?.statusCode) throw err
      const error = new Error('Could not prepare Tamil voice for this message.')
      error.statusCode = 502
      throw error
    }
  }

  const body = {
    text: speechText,
    language_code: profile.language_code,
    speaker: speaker || profile.speaker,
    model: SARVAM_MODEL,
  }

  const fetchFn = deps.fetch || globalThis.fetch
  const log = deps.log || console.error
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs || REQUEST_TIMEOUT_MS)

  let response
  try {
    response = await fetchFn(SARVAM_TTS_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api-subscription-key': apiKey,
      },
      body: JSON.stringify(body),
      signal: deps.signal || controller.signal,
    })
  } catch (err) {
    clearTimeout(timer)
    log(`[sarvam] request failed: ${sanitizeSarvamMessage(err.message, apiKey)}`)
    const error = new Error('Voice synthesis failed. Please try again.')
    error.statusCode = 502
    throw error
  } finally {
    clearTimeout(timer)
  }

  const raw = await response.text()
  if (!response.ok) {
    log(`[sarvam] status=${response.status} ${sanitizeSarvamMessage(raw, apiKey)}`)
    const error = new Error(
      response.status === 401 || response.status === 403
        ? 'Voice synthesis is not authorized.'
        : 'Voice synthesis failed. Please try again.',
    )
    error.statusCode = response.status === 401 || response.status === 403 ? 503 : 502
    throw error
  }

  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    const error = new Error('Voice synthesis returned an invalid response.')
    error.statusCode = 502
    throw error
  }

  const audioBase64 = extractAudioBase64(payload)
  if (!audioBase64) {
    const error = new Error('Voice synthesis returned no audio.')
    error.statusCode = 502
    throw error
  }

  return {
    audioBase64,
    mimeType: 'audio/wav',
    model: SARVAM_MODEL,
    language_code: body.language_code,
    speaker: body.speaker,
    profile: profile.profile,
    genderApplied: profile.genderApplied,
    convertedToTamil,
  }
}

export async function synthesizeTamilTestClip(deps = {}) {
  return synthesizeSpeech(
    {
      text: 'வணக்கம். இது சுவாட்டிஃபை AI தமிழ் குரல் சோதனை.',
      language: 'ta',
    },
    deps,
  )
}

function extractAudioBase64(payload) {
  if (!payload || typeof payload !== 'object') return ''
  if (Array.isArray(payload.audios) && typeof payload.audios[0] === 'string') {
    return payload.audios[0]
  }
  if (typeof payload.audio === 'string') return payload.audio
  return ''
}

function normalizePreferredLanguage(value) {
  const raw = String(value || 'auto').trim().toLowerCase()
  if (raw === 'ta' || raw === 'ta-in' || raw === 'tamil') return 'ta'
  if (raw === 'en' || raw === 'en-in' || raw === 'english') return 'en'
  return 'auto'
}
