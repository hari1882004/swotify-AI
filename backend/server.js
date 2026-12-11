import 'dotenv/config'
import express from 'express'
import {
  createAssistanceLiveRateLimiter,
  createAssistanceLiveSessionToken,
  generateGrowthProfile,
  streamAssistanceReply,
  validateAssistanceChatBody,
  validateAssistanceLiveBody,
  validateProfileBody,
} from './assistance.js'
import { createAssistanceRouter } from './assistanceRoutes.js'
import { createChatReply, streamChatReply, validateChatBody } from './chat.js'
import { getAppliedMigrations, openDatabase } from './db.js'
import {
  createLiveRateLimiter,
  createLiveSessionToken,
  getLiveModel,
  isLiveConfigured,
  validateLiveSessionBody,
} from './live.js'
import { isSarvamConfigured, synthesizeSpeech, synthesizeTamilTestClip } from './sarvam.js'

const app = express()
const port = Number(process.env.PORT) || 3001
const checkLiveRateLimit = createLiveRateLimiter()
const checkAssistanceLiveRateLimit = createAssistanceLiveRateLimiter()
const db = openDatabase()

app.use(express.json({ limit: '1mb' }))

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_MODEL),
    geminiModel: process.env.GEMINI_MODEL || null,
    liveConfigured: isLiveConfigured(),
    liveModel: getLiveModel(),
    sarvamConfigured: isSarvamConfigured(),
    databaseReady: true,
    migrationsApplied: getAppliedMigrations(db).length,
  })
})

app.use(createAssistanceRouter({ db }))

/** Short-lived, single-use, model-constrained ephemeral token for Gemini Live Voice. */
app.post('/api/live/session', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  if (!checkLiveRateLimit(req.ip)) {
    res.status(429).json({ ok: false, error: 'Too many live session requests. Please wait a moment.' })
    return
  }

  const validated = validateLiveSessionBody(req.body)
  if (validated.error) {
    res.status(400).json({ ok: false, error: validated.error })
    return
  }

  try {
    const session = await createLiveSessionToken(validated)
    res.json({
      ok: true,
      token: session.token,
      model: session.model,
      wsBaseUrl: session.wsBaseUrl,
      expireTime: session.expireTime,
      newSessionExpireTime: session.newSessionExpireTime,
    })
  } catch (err) {
    const status = err.statusCode || 502
    res.status(status).json({
      ok: false,
      error: err.message || 'Could not start a Live voice session right now.',
    })
  }
})

/** Backend-only Sarvam TTS test: short Tamil clip via Bulbul v4 Flash. */
app.post('/api/tts/test', async (_req, res) => {
  try {
    const result = await synthesizeTamilTestClip()
    res.json({
      ok: true,
      model: result.model,
      language_code: result.language_code,
      speaker: result.speaker,
      mimeType: result.mimeType,
      audioBase64: result.audioBase64,
    })
  } catch (err) {
    const status = err.statusCode || 502
    res.status(status).json({ ok: false, error: err.message || 'Voice synthesis failed.' })
  }
})

/** Backend-only Sarvam TTS (Bulbul v4 Flash). API key never leaves the server. */
app.post('/api/tts', async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : ''
  const language = typeof req.body?.language === 'string' ? req.body.language : 'auto'
  const gender = req.body?.gender === 'male' ? 'male' : 'female'
  try {
    const result = await synthesizeSpeech({ text, language, gender })
    res.json({
      ok: true,
      model: result.model,
      language_code: result.language_code,
      speaker: result.speaker,
      profile: result.profile,
      genderApplied: result.genderApplied,
      convertedToTamil: Boolean(result.convertedToTamil),
      mimeType: result.mimeType,
      audioBase64: result.audioBase64,
    })
  } catch (err) {
    const status = err.statusCode || 502
    res.status(status).json({ ok: false, error: err.message || 'Voice synthesis failed.' })
  }
})

app.post('/api/chat/stream', async (req, res) => {
  const validated = validateChatBody(req.body)
  if (validated.error) {
    res.status(400).json({ error: validated.error })
    return
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders()

  const abort = new AbortController()
  let closed = false
  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true
      abort.abort()
    }
  })

  const send = (event, data) => {
    if (closed || res.writableEnded) return
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  try {
    for await (const text of streamChatReply({ ...validated, signal: abort.signal })) {
      send('chunk', { text })
    }
    send('done', {})
  } catch (err) {
    send('error', { error: err.message || 'The assistant could not reply. Please try again.' })
  } finally {
    if (!res.writableEnded) res.end()
  }
})

app.post('/api/chat', async (req, res) => {
  const validated = validateChatBody(req.body)
  if (validated.error) {
    res.status(400).json({ error: validated.error })
    return
  }

  try {
    const reply = await createChatReply(validated)
    res.json({ reply })
  } catch (err) {
    const status = err.statusCode || 502
    res.status(status).json({ error: err.message || 'The assistant could not reply. Please try again.' })
  }
})

/** Swotify Assistance: lively conversational 360° profiling for Parent or Teacher. */
app.post('/api/assistance/stream', async (req, res) => {
  const validated = validateAssistanceChatBody(req.body)
  if (validated.error) {
    res.status(400).json({ error: validated.error })
    return
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders()

  const abort = new AbortController()
  let closed = false
  res.on('close', () => {
    if (!res.writableEnded) {
      closed = true
      abort.abort()
    }
  })

  const send = (event, data) => {
    if (closed || res.writableEnded) return
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }

  try {
    for await (const text of streamAssistanceReply({ ...validated, signal: abort.signal })) {
      send('chunk', { text })
    }
    send('done', {})
  } catch (err) {
    send('error', { error: err.message || 'Swotify Assistance could not reply. Please try again.' })
  } finally {
    if (!res.writableEnded) res.end()
  }
})

/** Swotify Assistance: short-lived, single-use ephemeral token for dedicated Live Voice Interview. */
app.post('/api/assistance/live/session', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  if (!checkAssistanceLiveRateLimit(req.ip)) {
    res.status(429).json({ ok: false, error: 'Too many live interview requests. Please wait a moment.' })
    return
  }

  const validated = validateAssistanceLiveBody(req.body)
  if (validated.error) {
    res.status(400).json({ ok: false, error: validated.error })
    return
  }

  try {
    const session = await createAssistanceLiveSessionToken(validated)
    res.json({
      ok: true,
      token: session.token,
      model: session.model,
      wsBaseUrl: session.wsBaseUrl,
      expireTime: session.expireTime,
      newSessionExpireTime: session.newSessionExpireTime,
    })
  } catch (err) {
    const status = err.statusCode || 502
    res.status(status).json({
      ok: false,
      error: err.message || 'Could not start the Live voice interview right now.',
    })
  }
})

/** Swotify Assistance: synthesize captured Parent + Teacher observations into 360° Growth Profile. */
app.post('/api/assistance/profile', async (req, res) => {
  const validated = validateProfileBody(req.body)
  if (validated.error) {
    res.status(400).json({ ok: false, error: validated.error })
    return
  }

  try {
    const profile = await generateGrowthProfile(validated)
    res.json({ ok: true, profile })
  } catch (err) {
    const status = err.statusCode || 502
    res.status(status).json({
      ok: false,
      error: err.message || 'Could not generate the 360° Growth Profile. Please try again.',
    })
  }
})

app.use((_req, res) => {
  res.status(404).json({ error: 'Not found' })
})

app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') {
    res.status(400).json({ error: 'Invalid JSON' })
    return
  }
  console.error(err)
  res.status(500).json({ error: 'Something went wrong' })
})

app.listen(port, () => {
  console.log(`Swotify backend listening on http://localhost:${port}`)
})
