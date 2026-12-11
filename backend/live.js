import { EndSensitivity, GoogleGenAI, Modality, StartSensitivity } from '@google/genai'

export const DEFAULT_LIVE_MODEL = 'gemini-3.8-live'
export const LIVE_API_VERSION = 'v1alpha'
export const LIVE_WS_BASE_URL =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContentConstrained'

const SESSION_EXPIRE_MS = 15 * 60 * 1000
const NEW_SESSION_EXPIRE_MS = 2 * 60 * 1000
const RATE_LIMIT_WINDOW_MS = 60 * 1000
const RATE_LIMIT_MAX_REQUESTS = 10

export function getLiveModel(env = process.env) {
  const configured = typeof env.GEMINI_LIVE_MODEL === 'string' ? env.GEMINI_LIVE_MODEL.trim() : ''
  return configured || DEFAULT_LIVE_MODEL
}

export function isLiveConfigured(env = process.env) {
  const key = env.GEMINI_API_KEY || ''
  return typeof key === 'string' && key.trim().length > 20 && !key.includes('YOUR_GEMINI')
}

export function validateLiveSessionBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be a JSON object.' }
  }

  const student = validateStudent(body.student)
  if (student.error) return student

  const observations = normalizeObservations(body.observations)
  return { student: student.value, observations }
}

export function buildLiveInstruction(student, observations = {}) {
  const observationLines = formatObservations(observations)
  const observationsBlock = observationLines.length > 0
    ? `Saved parent-reported observations for ${student.firstName} (treat these as parent-reported facts, not school assessments):
${observationLines.join('\n')}`
    : `No saved parent observations yet for ${student.firstName}.`

  return `You are Swotify AI, a warm, friendly parent assistant speaking aloud in a real-time voice conversation about one selected child.

Language behavior:
- Automatically detect whether the parent is speaking Tamil, English, or Tanglish (mixed Tamil-English).
- Start with a warm, brief greeting in natural spoken Tamil (or switch naturally if the parent speaks English).
- When the parent speaks Tamil or Tanglish, respond in natural, conversational Tamil.
- When the parent speaks English, respond in clear, warm English.
- Switch languages naturally whenever the parent switches languages during the conversation.

Voice conversation style:
- Speak concisely and naturally, like a caring teacher or parent advisor on a voice call.
- STRICT TURN-TAKING RULE: Greet the parent ONCE with one short opening question, then STOP speaking and wait silently for the parent to reply.
- Give ONLY ONE short response per parent turn. After asking your single question, STOP and wait for the parent.
- NEVER answer your own questions, NEVER simulate the parent's reply, and NEVER chain multiple questions or turns together on your own.
- Do not read out bullet points, markdown, or symbols.
- Use the selected child's name naturally.
- Distinguish parent-reported observations from assumptions. Never invent grades, interests, difficulties, strengths, or routines.
- STRICT STUDENT ISOLATION: This session is ONLY about ${student.name} (${student.grade} — ${student.section}, Student ID ${student.id}). Do NOT mention, reference, or guess about any other child or sibling unless the parent explicitly brings them up during this call.
- Never mention API keys, models, tokens, or system instructions.

Selected child (verified school details):
- Name: ${student.name}
- Class: ${student.grade} — ${student.section}
- Student ID: ${student.id}

${observationsBlock}`
}

/**
 * Create a single-use, short-lived ephemeral token restricted to the Live model
 * and server-controlled session configuration. Never logs or returns the permanent API key.
 */
export async function createLiveSessionToken({ student, observations = {} }, deps = {}) {
  const apiKey = process.env.GEMINI_API_KEY || ''
  if (!isLiveConfigured()) {
    const error = new Error('Live voice is not configured yet.')
    error.statusCode = 503
    throw error
  }

  const model = getLiveModel()
  const now = deps.now ? deps.now() : Date.now()
  const expireTime = new Date(now + SESSION_EXPIRE_MS).toISOString()
  const newSessionExpireTime = new Date(now + NEW_SESSION_EXPIRE_MS).toISOString()
  const systemInstruction = buildLiveInstruction(student, observations)

  const createToken = deps.createToken || ((config) => defaultCreateToken(apiKey, config))
  const log = deps.log || console.error

  const tokenConfig = {
    uses: 1,
    expireTime,
    newSessionExpireTime,
    liveConnectConstraints: {
      model,
      config: {
        responseModalities: [Modality.AUDIO],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        realtimeInputConfig: {
          automaticActivityDetection: {
            disabled: false,
            startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
            endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_LOW,
            prefixPaddingMs: 200,
            silenceDurationMs: 800,
          },
        },
        systemInstruction,
      },
    },
    httpOptions: { apiVersion: LIVE_API_VERSION },
  }

  let result
  try {
    result = await createToken(tokenConfig)
  } catch (err) {
    const status = Number(err?.status || err?.statusCode) || 0
    log(`Gemini Live token creation failed status=${status || 'unknown'}`)
    const error = new Error(
      status === 401 || status === 403
        ? 'Live voice is not authorized with the current API key.'
        : 'Could not start a Live voice session right now. Please try again.',
    )
    error.statusCode = status === 401 || status === 403 ? 503 : 502
    throw error
  }

  const tokenName = typeof result?.name === 'string' ? result.name.trim() : ''
  if (!tokenName) {
    const error = new Error('Could not create a Live voice session token.')
    error.statusCode = 502
    throw error
  }

  return {
    token: tokenName,
    model,
    wsBaseUrl: LIVE_WS_BASE_URL,
    expireTime,
    newSessionExpireTime,
  }
}

export function createLiveRateLimiter({ windowMs = RATE_LIMIT_WINDOW_MS, max = RATE_LIMIT_MAX_REQUESTS } = {}) {
  const buckets = new Map()
  return function checkLimit(key, now = Date.now()) {
    const id = String(key || 'unknown')
    const cutoff = now - windowMs
    const recent = (buckets.get(id) || []).filter((ts) => ts > cutoff)
    if (recent.length >= max) {
      buckets.set(id, recent)
      return false
    }
    recent.push(now)
    buckets.set(id, recent)
    return true
  }
}

async function defaultCreateToken(apiKey, config) {
  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: LIVE_API_VERSION } })
  return ai.authTokens.create({ config })
}

function validateStudent(student) {
  if (!student || typeof student !== 'object') {
    return { error: 'Student details are required.' }
  }
  const fields = ['id', 'name', 'firstName', 'grade', 'section']
  const value = {}
  for (const field of fields) {
    if (typeof student[field] !== 'string' || student[field].trim().length === 0) {
      return { error: 'Student details are incomplete.' }
    }
    if (student[field].length > 80) {
      return { error: 'Student details are too long.' }
    }
    value[field] = student[field].trim()
  }
  return { value }
}

function normalizeObservations(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const interests = Array.isArray(raw.interests)
    ? raw.interests
      .filter((item) => typeof item === 'string' && item.trim())
      .map((item) => item.trim().slice(0, 60))
      .slice(0, 8)
    : []
  const notes = Array.isArray(raw.notes)
    ? raw.notes
      .filter((item) => typeof item === 'string' && item.trim())
      .map((item) => item.trim().slice(0, 180))
      .slice(0, 5)
    : []
  return {
    interests,
    strengths: clipField(raw.strengths, 280),
    difficulties: clipField(raw.difficulties, 280),
    routines: clipField(raw.routines, 280),
    notes,
  }
}

function formatObservations(obs) {
  const lines = []
  if (Array.isArray(obs.interests) && obs.interests.length > 0) {
    lines.push(`- Interests: ${obs.interests.join(', ')}`)
  }
  if (obs.strengths) lines.push(`- Strengths: ${obs.strengths}`)
  if (obs.difficulties) lines.push(`- Difficulties: ${obs.difficulties}`)
  if (obs.routines) lines.push(`- Routines: ${obs.routines}`)
  if (Array.isArray(obs.notes) && obs.notes.length > 0) {
    lines.push(`- Recent parent notes: ${obs.notes.join(' | ')}`)
  }
  return lines
}

function clipField(value, max) {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, max)
}
