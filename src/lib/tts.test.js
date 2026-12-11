import assert from 'node:assert/strict'
import test from 'node:test'
import {
  base64ToAudioObjectUrl,
  detectTtsLanguage,
  fetchSpeechAudio,
  getPlaybackState,
  pauseSarvamPlayback,
  resolveTtsRequestLanguage,
  setVoiceEnabled,
  setVoiceGender,
  stopSarvamPlayback,
} from './tts.js'

test('detectTtsLanguage picks Tamil for Tamil script', () => {
  assert.equal(detectTtsLanguage('வணக்கம் அம்மா'), 'ta')
})

test('detectTtsLanguage picks English for Latin text including Tanglish', () => {
  assert.equal(detectTtsLanguage('Ananya ku maths la progress iruka?'), 'en')
  assert.equal(detectTtsLanguage('How is class going?'), 'en')
  assert.equal(detectTtsLanguage('En paiyanukku maths romba kashtama irukku.'), 'en')
})

test('resolveTtsRequestLanguage respects selected Tamil mode even for legacy Tanglish text', () => {
  assert.equal(
    resolveTtsRequestLanguage('Diya Krishnan-nukku drawing romba pudikkum.', 'ta'),
    'ta',
  )
  assert.equal(
    resolveTtsRequestLanguage('தியாவுக்கு ஓவியம் பிடிக்கும்.', 'ta'),
    'ta',
  )
  assert.equal(
    resolveTtsRequestLanguage('How is Diya doing in maths?', 'en'),
    'en',
  )
  assert.equal(
    resolveTtsRequestLanguage('தியாவுக்கு ஓவியம் பிடிக்கும்.', 'en'),
    'en',
  )
})

test('fetchSpeechAudio sends language=ta in Tamil mode without downgrading to English', async () => {
  const originalFetch = globalThis.fetch
  let sentBody = null
  globalThis.fetch = async (_url, options) => {
    sentBody = JSON.parse(options.body)
    return {
      ok: true,
      text: async () => JSON.stringify({
        ok: true,
        audioBase64: 'UklGRiQAAAA=',
        mimeType: 'audio/wav',
        language_code: 'ta-IN',
        speaker: 'gokul_ta_narration',
        model: 'bulbul:v4-flash',
        convertedToTamil: true,
      }),
    }
  }
  try {
    const result = await fetchSpeechAudio('Diya Krishnan-nukku drawing romba pudikkum.', { language: 'ta' })
    assert.equal(sentBody.language, 'ta')
    assert.equal(result.language_code, 'ta-IN')
    assert.equal(result.speaker, 'gokul_ta_narration')
    assert.equal(result.convertedToTamil, true)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('base64ToAudioObjectUrl builds a blob URL for WAV data', () => {
  const sample = Buffer.from('RIFF....WAVEfmt ').toString('base64')
  globalThis.atob = (value) => Buffer.from(value, 'base64').toString('binary')
  globalThis.URL = {
    createObjectURL: (blob) => {
      assert.equal(blob.type, 'audio/wav')
      return 'blob:mock'
    },
  }
  globalThis.Blob = class {
    constructor(parts, options) {
      this.parts = parts
      this.type = options.type
    }
  }
  assert.equal(base64ToAudioObjectUrl(sample, 'audio/wav'), 'blob:mock')
})

test('voice prefs update shared playback state without speechSynthesis', () => {
  setVoiceEnabled(false)
  setVoiceGender('male')
  assert.equal(getPlaybackState().enabled, false)
  assert.equal(getPlaybackState().gender, 'male')
  setVoiceGender('female')
  setVoiceEnabled(false)
  stopSarvamPlayback()
  assert.equal(pauseSarvamPlayback(), false)
  assert.equal(getPlaybackState().status, 'idle')
})
