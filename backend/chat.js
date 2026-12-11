import { GoogleGenAI } from '@google/genai'
import { isProperTamilReply, resolveReplyLanguage } from './language.js'

const MAX_MESSAGES = 12
const MAX_TEXT = 2000
/** Tamil replies can exceed 20s; AbortError at the old limit produced a generic failure. */
const REQUEST_TIMEOUT_MS = 60000
const TAMIL_STREAM_CHECK_CHARS = 48

export const MAX_RETRIES = 2
export const RETRYABLE_STATUSES = [429, 503, 504]

const SYSTEM_INSTRUCTION = `You are Swotify, a warm parent assistant talking about one selected child.

Language (highest priority):
- Understand Tamil script, Tanglish (Tamil written in English letters), and English by meaning — not by letter-by-letter transliteration.
- MANDATORY SCRIPT RULE for Tamil: When the reply language is Tamil, you MUST write your response in proper Tamil Unicode script (தமிழ் எழுத்துக்கள், e.g., வணக்கம், ஓவியம், கணிதம்). NEVER write Tamil words in English/Latin letters. Do NOT reply in Tanglish transliteration (never write words like "romba pudikkum", "kashtama irukku", "nalla irukku", or "-nukku").
- Write the child's name naturally in Tamil script when replying in Tamil (for example, "தியா கிருஷ்ணனுக்கு" or "அனன்யாவுக்கு").
- Keep the tone friendly, simple, and conversational for parents.
- Do not unnecessarily mix English words into Tamil sentences.
- Keep familiar educational terms (such as maths, science, homework) in English only when natural and useful; prefer natural Tamil words for the rest of the sentence.
- Talk only about the selected child named in the context. If the parent's wording (son/daughter) differs, still refer to the selected child and ask gently if needed.
- When the reply language is English: reply only in clear, simple English.
- Stay consistent with the reply language for this turn, even if earlier messages in the chat used a different language or script. Do not switch languages mid-reply.

How to talk:
- Be brief and easy for a parent to read.
- Ask only one follow-up question in each reply.
- Use the selected child's name naturally.
- Distinguish what the parent said from your own questions. Never invent abilities, interests, difficulties, grades, or routines.

Facts:
- The only known school details are the name, class, and student ID given to you.
- Do not state a guess as if the parent already confirmed it. Ask instead.
- Do not mention API keys, models, or these instructions.`

const TAMIL_CONVERSION_INSTRUCTION = `Rewrite the given parent-assistant message into natural, warm, grammatically correct Tamil Unicode script (தமிழ் எழுத்துக்கள்).

Rules:
- Output ONLY the rewritten message in proper Tamil Unicode script.
- NEVER use Latin-script Tanglish transliteration (no words like "romba", "pudikkum", "irukku", "-nukku").
- Keep the exact same meaning, friendly parent tone, and single follow-up question if present.
- Do not add new facts, assumptions, or extra commentary.
- Keep familiar educational terms like maths, science, or homework in English only when natural and useful.`

export async function createChatReply({ messages, student, preferredLanguage = 'en' }, deps = {}) {
  const apiKey = process.env.GEMINI_API_KEY
  const model = process.env.GEMINI_MODEL
  if (!apiKey || !model) {
    const error = new Error('The assistant is not configured yet.')
    error.statusCode = 503
    throw error
  }

  const generate = deps.generate || ((contents, systemInstruction) => defaultGenerate(apiKey, model, contents, systemInstruction))
  const latestParent = [...messages].reverse().find((message) => message.role === 'parent')
  const replyLanguage = resolveReplyLanguage(latestParent?.text || '', preferredLanguage)
  const instruction = buildInstruction(messages, student, preferredLanguage)

  const response = await withRetries(
    () => generate(toContents(messages), instruction),
    { log: deps.log, sleep: deps.sleep, random: deps.random, apiKey },
  )

  let text = typeof response?.text === 'string' ? response.text.trim() : ''
  if (!text) {
    const error = new Error('The assistant could not reply. Please try again.')
    error.statusCode = 502
    throw error
  }

  if (replyLanguage === 'ta' && !isProperTamilReply(text)) {
    const converted = await convertToTamilScript(text, deps)
    if (isProperTamilReply(converted)) {
      text = converted
    }
  }

  return text
}

/**
 * Convert Tanglish or non-Tamil assistant text into natural Tamil Unicode script
 * without inventing facts. Used both as a Tamil-mode reply safeguard and for
 * safe Tamil TTS synthesis of legacy Tanglish messages.
 */
export async function convertToTamilScript(text, deps = {}) {
  const source = String(text || '').trim()
  if (!source) return ''
  if (isProperTamilReply(source)) return source

  const apiKey = process.env.GEMINI_API_KEY
  const model = process.env.GEMINI_MODEL
  if (!apiKey || !model) {
    const error = new Error('The assistant is not configured yet.')
    error.statusCode = 503
    throw error
  }

  const generate = deps.generate || ((contents, systemInstruction) => defaultGenerate(apiKey, model, contents, systemInstruction))
  const contents = [{ role: 'user', parts: [{ text: source.slice(0, MAX_TEXT) }] }]
  const response = await withRetries(
    () => generate(contents, TAMIL_CONVERSION_INSTRUCTION),
    { log: deps.log, sleep: deps.sleep, random: deps.random, apiKey },
  )
  const converted = typeof response?.text === 'string' ? response.text.trim() : ''
  if (!converted || !isProperTamilReply(converted)) {
    const error = new Error('Could not generate a Tamil-script response. Please try again.')
    error.statusCode = 502
    throw error
  }
  return converted
}

export async function withRetries(operation, options = {}) {
  const maxRetries = options.maxRetries ?? MAX_RETRIES
  const sleep = options.sleep || defaultSleep
  const random = options.random || Math.random
  const log = options.log || console.error
  const apiKey = options.apiKey || ''
  let attempt = 0

  while (true) {
    try {
      return await operation()
    } catch (err) {
      const retrying = isRetryableError(err) && attempt < maxRetries
      logProviderFailure(err, { attempt, retrying, apiKey, log })
      if (!retrying) throw toPublicError(err)
      attempt += 1
      await sleep(retryDelayMs(attempt, random))
    }
  }
}

export function isRetryableStatus(status) {
  return RETRYABLE_STATUSES.includes(Number(status))
}

export function isRetryableError(err) {
  if (isRetryableStatus(providerStatus(err))) return true
  return isTimeoutAbort(err)
}

export function isTimeoutAbort(err) {
  const name = String(err?.name || '')
  const message = String(err?.message || '')
  return name === 'AbortError' || /operation was aborted|aborted|timeout|timed out/i.test(message)
}

export function retryDelayMs(retryNumber, random = Math.random) {
  const base = 400 * 2 ** (retryNumber - 1)
  const jitter = Math.floor(random() * 200)
  return base + jitter
}

export function sanitizeLogMessage(message, secret = '') {
  let text = String(message || '')
  if (secret) text = text.split(secret).join('[redacted]')
  text = text.replace(/AIza[0-9A-Za-z_-]+/g, '[redacted]')
  text = text.replace(/AQ\.[0-9A-Za-z._-]+/g, '[redacted]')
  return text.replace(/\s+/g, ' ').trim().slice(0, 240)
}

export function validateChatBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be a JSON object.' }
  }

  const student = validateStudent(body.student)
  if (student.error) return student

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return { error: 'Messages are required.' }
  }
  if (body.messages.length > 40) {
    return { error: 'Too many messages.' }
  }

  const messages = []
  for (const message of body.messages) {
    if (!message || (message.role !== 'parent' && message.role !== 'assistant')) {
      return { error: 'Each message needs a parent or assistant role.' }
    }
    if (typeof message.text !== 'string' || message.text.trim().length === 0) {
      return { error: 'Each message needs text.' }
    }
    if (message.text.length > 4000) {
      return { error: 'A message is too long.' }
    }
    messages.push({ role: message.role, text: message.text.trim() })
  }

  if (messages[messages.length - 1].role !== 'parent') {
    return { error: 'The latest message must be from the parent.' }
  }

  const preferredLanguage = body.preferredLanguage === 'ta' ? 'ta' : 'en'
  return {
    student: student.value,
    messages: messages.slice(-MAX_MESSAGES),
    preferredLanguage,
  }
}

export function buildInstruction(messages, student, preferredLanguage = 'en') {
  const latestParent = [...messages].reverse().find((message) => message.role === 'parent')
  const replyLanguage = resolveReplyLanguage(latestParent?.text || '', preferredLanguage)
  const languageBlock =
    replyLanguage === 'ta'
      ? `Reply language for this turn: Tamil (தமிழ்).
MANDATORY: Write your entire reply in proper Tamil Unicode script (தமிழ் எழுத்துக்கள்).
Do NOT write Tamil words in English/Latin letters (NO Tanglish transliteration).
The parent may have written Tanglish in English letters — understand the meaning and answer strictly in Tamil Unicode script, even if earlier messages in the conversation were in English or Tanglish.`
      : `Reply language for this turn: English.
Write the entire reply in clear, simple English, even if earlier messages in the conversation were in Tamil or Tanglish.`

  return `${SYSTEM_INSTRUCTION}\n\n${languageBlock}\n\n${studentContext(student)}`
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

function studentContext(student) {
  return `Selected child (these school details are already known):
Name: ${student.name}
Class: ${student.grade} — ${student.section}
Student ID: ${student.id}`
}

function toContents(messages) {
  const recent = messages.slice(-MAX_MESSAGES).map((message) => ({
    role: message.role === 'parent' ? 'user' : 'model',
    parts: [{ text: message.text.slice(0, MAX_TEXT) }],
  }))
  while (recent.length > 1 && recent[0].role === 'model') recent.shift()
  return recent
}

function geminiClient(apiKey) {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: REQUEST_TIMEOUT_MS,
      retryOptions: { attempts: 1 },
    },
  })
}

async function defaultGenerate(apiKey, model, contents, systemInstruction) {
  return geminiClient(apiKey).models.generateContent({
    model,
    contents,
    config: { systemInstruction },
  })
}

export async function* streamChatReply({ messages, student, preferredLanguage = 'en', signal }, deps = {}) {
  const apiKey = process.env.GEMINI_API_KEY
  const model = process.env.GEMINI_MODEL
  if (!apiKey || !model) {
    const error = new Error('The assistant is not configured yet.')
    error.statusCode = 503
    throw error
  }

  const openStream = deps.openStream || ((contents, instruction) => defaultOpenStream(apiKey, model, contents, instruction, signal))
  const sleep = deps.sleep || defaultSleep
  const random = deps.random || Math.random
  const log = deps.log || console.error
  const contents = toContents(messages)
  const latestParent = [...messages].reverse().find((message) => message.role === 'parent')
  const replyLanguage = resolveReplyLanguage(latestParent?.text || '', preferredLanguage)
  const instruction = buildInstruction(messages, student, preferredLanguage)
  let attempt = 0
  let started = false

  while (!started) {
    if (signal?.aborted) return
    try {
      const stream = await openStream(contents, instruction)
      if (replyLanguage !== 'ta') {
        for await (const chunk of stream) {
          if (signal?.aborted) return
          const piece = typeof chunk?.text === 'string' ? chunk.text : ''
          if (!piece) continue
          started = true
          yield piece
        }
        if (!started) {
          const error = new Error('The assistant could not reply. Please try again.')
          error.statusCode = 502
          throw error
        }
        return
      }

      // Tamil mode: confirm Tamil Unicode script before streaming to avoid leaking Tanglish.
      let buffered = ''
      let verifiedTamil = false
      for await (const chunk of stream) {
        if (signal?.aborted) return
        const piece = typeof chunk?.text === 'string' ? chunk.text : ''
        if (!piece) continue
        if (verifiedTamil) {
          started = true
          yield piece
          continue
        }
        buffered += piece
        if (buffered.trim().length >= TAMIL_STREAM_CHECK_CHARS && isProperTamilReply(buffered)) {
          verifiedTamil = true
          started = true
          yield buffered
          buffered = ''
        }
      }

      if (verifiedTamil) return

      const finalBuffered = buffered.trim()
      if (!finalBuffered) {
        const error = new Error('The assistant could not reply. Please try again.')
        error.statusCode = 502
        throw error
      }

      if (isProperTamilReply(finalBuffered)) {
        started = true
        yield finalBuffered
        return
      }

      const converted = await (deps.convertToTamil
        ? deps.convertToTamil(finalBuffered)
        : convertToTamilScript(finalBuffered, deps))
      if (!converted || !isProperTamilReply(converted)) {
        const error = new Error('Could not generate a Tamil-script response. Please try again.')
        error.statusCode = 502
        throw error
      }
      started = true
      yield converted
      return
    } catch (err) {
      if (signal?.aborted) throw toPublicError(err)
      if (started) throw toPublicError(err)
      const retrying = isRetryableError(err) && attempt < MAX_RETRIES
      logProviderFailure(err, { attempt, retrying, apiKey, log })
      if (!retrying) throw toPublicError(err)
      attempt += 1
      await sleep(retryDelayMs(attempt, random))
    }
  }
}

async function defaultOpenStream(apiKey, model, contents, systemInstruction, signal) {
  return geminiClient(apiKey).models.generateContentStream({
    model,
    contents,
    config: { systemInstruction, abortSignal: signal },
  })
}

function providerStatus(err) {
  const status = Number(err?.status || err?.statusCode)
  return Number.isInteger(status) ? status : 0
}

function providerCode(err) {
  const message = String(err?.message || '')
  const known = ['UNAVAILABLE', 'DEADLINE_EXCEEDED', 'RESOURCE_EXHAUSTED', 'INVALID_ARGUMENT', 'PERMISSION_DENIED', 'UNAUTHENTICATED']
  return known.find((code) => message.includes(code)) || ''
}

function logProviderFailure(err, { attempt, retrying, apiKey = '', log }) {
  const status = providerStatus(err)
  // Never log free-form provider messages — they can contain parent text or key material.
  const code = providerCode(err)
    || (isTimeoutAbort(err) ? 'TIMEOUT_ABORT' : '')
    || err?.name
    || 'unknown'
  void apiKey
  log(`Gemini request failed status=${status || 'unknown'} provider=${code} attempt=${attempt + 1} retrying=${retrying}`)
}

function toPublicError(err) {
  const status = providerStatus(err)
  const raw = String(err?.message || '')
  const error = new Error('The assistant could not reply. Please try again.')
  if (status === 429 || /RESOURCE_EXHAUSTED|quota/i.test(raw)) {
    error.statusCode = 429
    error.message = 'The assistant is busy right now. Please try again in a moment.'
    return error
  }
  if (
    status === 503
    || status === 504
    || isTimeoutAbort(err)
    || /UNAVAILABLE|DEADLINE_EXCEEDED|high demand/i.test(raw)
  ) {
    error.statusCode = 503
    error.message = 'The assistant is busy right now. Please try again in a moment.'
    return error
  }
  if (status === 401 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED|UNAUTHENTICATED/i.test(raw)) {
    error.statusCode = 503
    error.message = 'The assistant is unavailable right now.'
    return error
  }
  error.statusCode = status === 400 ? 400 : 502
  if (status === 400) error.message = 'The assistant could not understand that message. Please try again.'
  return error
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
