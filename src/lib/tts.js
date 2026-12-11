const TAMIL_SCRIPT = /[\u0B80-\u0BFF]/
const STORAGE_KEY = 'swotify.voice.prefs'

let activeAudio = null
let activeObjectUrl = null
let activeMessageId = null
let activeText = ''
let loadingMessageId = null
let playbackStatus = 'idle' // idle | loading | playing | paused
let lastError = ''
let generation = 0
let voiceEnabled = false
let voiceGender = 'female'
const autoSpokenIds = new Set()
const listeners = new Set()

loadPrefs()

export function detectTtsLanguage(text) {
  return TAMIL_SCRIPT.test(String(text || '')) ? 'ta' : 'en'
}

/**
 * Resolve the language to send to /api/tts.
 * Respects the selected conversation language ('ta' or 'en') instead of
 * downgrading Tamil mode to English whenever Latin characters appear.
 */
export function resolveTtsRequestLanguage(text, preferredLanguage) {
  if (preferredLanguage === 'ta') return 'ta'
  if (preferredLanguage === 'en') return 'en'
  return detectTtsLanguage(text)
}

export function subscribePlayback(listener) {
  listeners.add(listener)
  listener(getPlaybackState())
  return () => listeners.delete(listener)
}

export function getPlaybackState() {
  return {
    messageId: activeMessageId || loadingMessageId,
    status: playbackStatus,
    error: lastError,
    enabled: voiceEnabled,
    gender: voiceGender,
    text: activeText,
  }
}

export function isVoiceEnabled() {
  return voiceEnabled
}

export function getVoiceGender() {
  return voiceGender
}

export function setVoiceEnabled(next) {
  voiceEnabled = Boolean(next)
  savePrefs()
  if (!voiceEnabled) stopSarvamPlayback()
  else emit()
}

export function setVoiceGender(next) {
  voiceGender = next === 'male' ? 'male' : 'female'
  savePrefs()
  emit()
}

function emit(extra = {}) {
  const state = { ...getPlaybackState(), ...extra }
  for (const listener of listeners) listener(state)
}

function setStatus(status, messageId = activeMessageId || loadingMessageId) {
  playbackStatus = status
  if (status === 'idle') {
    lastError = ''
  }
  emit({ messageId, status })
}

function clearAudioElement({ revokeUrl = true } = {}) {
  if (activeAudio) {
    activeAudio.onended = null
    activeAudio.onerror = null
    activeAudio.onpause = null
    activeAudio.onplay = null
    activeAudio.pause()
    activeAudio.removeAttribute('src')
    try {
      activeAudio.load()
    } catch {
      // ignore unload errors
    }
    activeAudio.remove()
    activeAudio = null
  }
  if (revokeUrl && activeObjectUrl) {
    URL.revokeObjectURL(activeObjectUrl)
    activeObjectUrl = null
  }
}

export function stopSarvamPlayback() {
  generation += 1
  const previousId = activeMessageId || loadingMessageId
  clearAudioElement()
  activeMessageId = null
  loadingMessageId = null
  activeText = ''
  playbackStatus = 'idle'
  lastError = ''
  if (previousId) emit({ messageId: previousId, status: 'idle' })
  else emit()
}

/**
 * Pause the current HTMLAudioElement.
 * Resume is supported for the same loaded clip via resumeSarvamPlayback().
 */
export function pauseSarvamPlayback() {
  if (!activeAudio || playbackStatus !== 'playing') return false
  activeAudio.pause()
  playbackStatus = 'paused'
  emit({ messageId: activeMessageId, status: 'paused' })
  return true
}

/**
 * Resume a paused HTMLAudioElement for the same message/clip.
 * This is reliable for blob WAV loaded into HTMLAudioElement.
 * It is not a restart-from-scratch of a cancelled clip.
 */
export async function resumeSarvamPlayback() {
  if (!activeAudio || playbackStatus !== 'paused' || !activeMessageId) {
    return { action: 'ignored' }
  }
  try {
    await activeAudio.play()
    playbackStatus = 'playing'
    emit({ messageId: activeMessageId, status: 'playing' })
    return { action: 'resumed' }
  } catch (err) {
    stopSarvamPlayback()
    throw err?.name === 'NotAllowedError'
      ? new Error('Browser blocked audio playback. Click play again.')
      : new Error('Audio playback failed in this browser.')
  }
}

export function base64ToAudioObjectUrl(audioBase64, mimeType = 'audio/wav') {
  const binary = atob(audioBase64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  const blob = new Blob([bytes], { type: mimeType || 'audio/wav' })
  return URL.createObjectURL(blob)
}

/**
 * Fetch TTS audio from the backend. The Sarvam API key never reaches the browser.
 */
export async function fetchSpeechAudio(text, options = {}) {
  const cleaned = String(text || '').trim()
  if (!cleaned) throw new Error('Nothing to play.')

  const language = resolveTtsRequestLanguage(cleaned, options.language)
  const gender = options.gender || voiceGender
  const response = await fetch('/api/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: cleaned, language, gender }),
    signal: options.signal,
  })

  const raw = await response.text()
  let payload = null
  try {
    payload = JSON.parse(raw)
  } catch {
    throw new Error(response.ok ? 'Voice response was invalid.' : 'Voice synthesis failed.')
  }

  if (!response.ok || !payload?.ok || !payload.audioBase64) {
    throw new Error(payload?.error || 'Voice synthesis failed.')
  }

  return {
    audioBase64: payload.audioBase64,
    mimeType: payload.mimeType || 'audio/wav',
    language_code: payload.language_code,
    speaker: payload.speaker,
    model: payload.model,
    genderApplied: payload.genderApplied,
    convertedToTamil: Boolean(payload.convertedToTamil),
  }
}

/**
 * Shared single-playback controller for header + message bubbles.
 * - Only one clip plays at a time across the app.
 * - Same message while playing → stop (manual toggle) unless options.mode === 'restart'.
 * - Same message while paused → resume.
 * - Loading the same message again is ignored.
 */
export async function playMessageSpeech(messageId, text, hooks = {}) {
  const id = String(messageId || '')
  if (!id) throw new Error('Missing message id.')
  const cleaned = String(text || '').trim()
  if (!cleaned) throw new Error('Nothing to play.')

  if (activeMessageId === id && playbackStatus === 'playing' && activeAudio && !hooks.forceRestart) {
    if (hooks.toggleStop !== false) {
      stopSarvamPlayback()
      return { action: 'stopped' }
    }
  }

  if (activeMessageId === id && playbackStatus === 'paused' && activeAudio && !hooks.forceRestart) {
    return resumeSarvamPlayback()
  }

  if (loadingMessageId === id) {
    return { action: 'ignored' }
  }

  stopSarvamPlayback()
  const token = generation
  loadingMessageId = id
  activeMessageId = id
  activeText = cleaned
  playbackStatus = 'loading'
  lastError = ''
  emit({ messageId: id, status: 'loading' })
  hooks.onLoading?.(id)

  let result
  try {
    result = await fetchSpeechAudio(cleaned, {
      language: hooks.language || detectTtsLanguage(cleaned),
      gender: hooks.gender || voiceGender,
      signal: hooks.signal,
    })
  } catch (error) {
    if (token !== generation) return { action: 'cancelled' }
    loadingMessageId = null
    activeMessageId = null
    activeText = ''
    playbackStatus = 'idle'
    lastError = error.message
    emit({ messageId: id, status: 'idle', error: error.message })
    throw error
  }

  if (token !== generation) return { action: 'cancelled' }

  loadingMessageId = null
  const objectUrl = base64ToAudioObjectUrl(result.audioBase64, result.mimeType)
  activeObjectUrl = objectUrl
  const audio = new Audio(objectUrl)
  audio.setAttribute('data-swotify-tts', id)
  audio.setAttribute('aria-hidden', 'true')
  audio.style.display = 'none'
  document.body.appendChild(audio)
  activeAudio = audio

  audio.onended = () => {
    if (token !== generation) return
    clearAudioElement()
    activeMessageId = null
    loadingMessageId = null
    activeText = ''
    playbackStatus = 'idle'
    emit({ messageId: id, status: 'idle' })
  }
  audio.onerror = () => {
    if (token !== generation) return
    clearAudioElement()
    activeMessageId = null
    loadingMessageId = null
    activeText = ''
    playbackStatus = 'idle'
    lastError = 'Audio playback failed in this browser.'
    emit({ messageId: id, status: 'idle', error: lastError })
  }

  playbackStatus = 'playing'
  emit({ messageId: id, status: 'playing' })
  hooks.onPlaying?.(id, result)

  try {
    await audio.play()
  } catch (err) {
    if (token !== generation) return { action: 'cancelled' }
    clearAudioElement()
    activeMessageId = null
    loadingMessageId = null
    activeText = ''
    playbackStatus = 'idle'
    const message = err?.name === 'NotAllowedError'
      ? 'Browser blocked audio playback. Click play again.'
      : 'Audio playback failed in this browser.'
    lastError = message
    emit({ messageId: id, status: 'idle', error: message })
    throw new Error(message)
  }

  return {
    action: 'played',
    language_code: result.language_code,
    speaker: result.speaker,
    model: result.model,
    genderApplied: result.genderApplied,
  }
}

/**
 * Auto-speak a completed assistant reply when Voice is on.
 * Does not run while streaming. Skips repeats of the same message id.
 * Never blocks chat text updates — callers should fire-and-forget.
 */
export async function autoSpeakCompletedReply(messageId, text, hooks = {}) {
  if (!voiceEnabled) return { action: 'skipped_disabled' }
  const id = String(messageId || '')
  const cleaned = String(text || '').trim()
  if (!id || !cleaned) return { action: 'skipped_empty' }
  if (autoSpokenIds.has(id)) return { action: 'skipped_already' }
  autoSpokenIds.add(id)
  try {
    return await playMessageSpeech(id, cleaned, {
      ...hooks,
      toggleStop: false,
      forceRestart: true,
      gender: voiceGender,
      language: hooks.language || detectTtsLanguage(cleaned),
    })
  } catch (error) {
    return { action: 'failed', error: error.message }
  }
}

export function forgetAutoSpoken(messageId) {
  if (messageId) autoSpokenIds.delete(String(messageId))
}

function loadPrefs() {
  try {
    if (typeof localStorage === 'undefined') return
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw)
    voiceEnabled = Boolean(parsed?.enabled)
    voiceGender = parsed?.gender === 'male' ? 'male' : 'female'
  } catch {
    // ignore storage failures
  }
}

function savePrefs() {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ enabled: voiceEnabled, gender: voiceGender }))
  } catch {
    // ignore storage failures
  }
}
