import assert from 'node:assert/strict'
import test from 'node:test'
import 'dotenv/config'
import {
  ENGLISH_SPEAKER_FEMALE,
  ENGLISH_SPEAKER_MALE,
  SARVAM_MODEL,
  TAMIL_SPEAKER,
  isSarvamConfigured,
  resolveSpeechProfile,
  sanitizeSarvamMessage,
  synthesizeSpeech,
  synthesizeTamilTestClip,
} from './sarvam.js'

test('environment loads SARVAM_API_KEY without exposing its value', () => {
  assert.equal(isSarvamConfigured(), true)
  const key = process.env.SARVAM_API_KEY || ''
  assert.ok(key.length > 10)
  assert.equal(key.includes('YOUR_SARVAM'), false)
  // Keep Gemini as conversation provider / working model.
  assert.equal(process.env.GEMINI_MODEL, 'gemini-3.5-flash-lite')
})

test('Tamil script selects ta-IN and a Tamil v4 Flash speaker', () => {
  const profile = resolveSpeechProfile('வணக்கம் அம்மா')
  assert.equal(profile.language_code, 'ta-IN')
  assert.equal(profile.speaker, TAMIL_SPEAKER)
  assert.equal(profile.profile, 'tamil')
})

test('English selects en-IN and gender-aware English v4 Flash speakers', () => {
  const female = resolveSpeechProfile('How is Ananya doing in class?', 'en', 'female')
  const male = resolveSpeechProfile('How is Ananya doing in class?', 'en', 'male')
  assert.equal(female.language_code, 'en-IN')
  assert.equal(female.speaker, ENGLISH_SPEAKER_FEMALE)
  assert.equal(female.genderApplied, true)
  assert.equal(male.speaker, ENGLISH_SPEAKER_MALE)
})

test('Latin Tanglish keeps en-IN carefully instead of forcing a Tamil speaker', () => {
  const profile = resolveSpeechProfile('Ananya ku maths la progress iruka?')
  assert.equal(profile.language_code, 'en-IN')
  assert.equal(profile.speaker, ENGLISH_SPEAKER_FEMALE)
  assert.equal(profile.profile, 'english_or_tanglish_latin')
})

test('Tamil gender preference does not invent a female catalog speaker', () => {
  const female = resolveSpeechProfile('வணக்கம்', 'ta', 'female')
  const male = resolveSpeechProfile('வணக்கம்', 'ta', 'male')
  assert.equal(female.speaker, TAMIL_SPEAKER)
  assert.equal(male.speaker, TAMIL_SPEAKER)
  assert.equal(female.genderApplied, false)
})

test('preferred Tamil language overrides Latin Tanglish auto detection', () => {
  const profile = resolveSpeechProfile('vanakkam', 'ta')
  assert.equal(profile.language_code, 'ta-IN')
  assert.equal(profile.speaker, TAMIL_SPEAKER)
})

test('sanitizeSarvamMessage redacts subscription key material', () => {
  const secret = 'sk_test_secret_value'
  const cleaned = sanitizeSarvamMessage(`failed api-subscription-key: ${secret}`, secret)
  assert.equal(cleaned.includes(secret), false)
  assert.ok(cleaned.includes('[redacted]'))
})

test('synthesizeSpeech posts Bulbul v4 Flash payload and returns audio', async () => {
  const calls = []
  const result = await synthesizeSpeech(
    { text: 'Hello from Swotify', language: 'en' },
    {
      fetch: async (url, options) => {
        calls.push({ url, options })
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ audios: ['UklGRiQAAAA='] }),
        }
      },
    },
  )

  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.sarvam.ai/text-to-speech')
  const headers = calls[0].options.headers
  assert.equal(typeof headers['api-subscription-key'], 'string')
  assert.ok(headers['api-subscription-key'].length > 10)
  const body = JSON.parse(calls[0].options.body)
  assert.equal(body.model, SARVAM_MODEL)
  assert.equal(body.language_code, 'en-IN')
  assert.equal(body.speaker, ENGLISH_SPEAKER_FEMALE)
  assert.equal(result.audioBase64, 'UklGRiQAAAA=')
  assert.equal(result.mimeType, 'audio/wav')
})

test('Tamil test clip forces ta-IN and Tamil speaker', async () => {
  let body
  const result = await synthesizeTamilTestClip({
    fetch: async (_url, options) => {
      body = JSON.parse(options.body)
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ audios: ['dGVzdA=='] }),
      }
    },
  })
  assert.equal(body.model, SARVAM_MODEL)
  assert.equal(body.language_code, 'ta-IN')
  assert.equal(body.speaker, TAMIL_SPEAKER)
  assert.match(body.text, /[\u0B80-\u0BFF]/)
  assert.equal(result.audioBase64, 'dGVzdA==')
})

test('old Tanglish message played in Tamil mode is converted to Tamil Unicode before Sarvam ta-IN synthesis', async () => {
  const tanglish = 'Diya Krishnan-nukku drawing romba pudikkum poradhhu romba nalla irukku.'
  const tamil = 'தியா கிருஷ்ணனுக்கு ஓவியம் வரைவது மிகவும் பிடிக்கும்.'
  let sentBody = null
  const result = await synthesizeSpeech(
    { text: tanglish, language: 'ta' },
    {
      convertToTamil: async (input) => {
        assert.equal(input, tanglish)
        return tamil
      },
      fetch: async (_url, options) => {
        sentBody = JSON.parse(options.body)
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ audios: ['dGFtaWw='] }),
        }
      },
    },
  )

  assert.equal(sentBody.language_code, 'ta-IN')
  assert.equal(sentBody.speaker, TAMIL_SPEAKER)
  assert.equal(sentBody.model, SARVAM_MODEL)
  assert.equal(sentBody.text, tamil)
  assert.equal(result.language_code, 'ta-IN')
  assert.equal(result.speaker, TAMIL_SPEAKER)
  assert.equal(result.convertedToTamil, true)
})

test('missing Sarvam configuration returns 503', async () => {
  const previous = process.env.SARVAM_API_KEY
  delete process.env.SARVAM_API_KEY
  try {
    await assert.rejects(
      () => synthesizeSpeech({ text: 'hi' }, { fetch: async () => assert.fail('should not fetch') }),
      (error) => error.statusCode === 503,
    )
  } finally {
    process.env.SARVAM_API_KEY = previous
  }
})
