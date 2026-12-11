import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildObservationRecord,
  detectObservationLanguage,
  getInterviewTopics,
} from '../data/assistanceQuestions.js'
import {
  ASSISTANCE_BARGE_IN_RMS,
  getActiveAssistanceLiveSessionCount,
  startAssistanceLiveSession,
  stopActiveAssistanceLiveSession,
} from './assistanceLiveClient.js'
import { getActiveLiveSessionCount } from './liveClient.js'

const DIYA = { id: 'SW-2026-0315', name: 'Diya Krishnan', firstName: 'Diya', grade: 'Grade 1', section: 'Section A' }
const ARJUN = { id: 'SW-2026-0208', name: 'Arjun Krishnan', firstName: 'Arjun', grade: 'Grade 3', section: 'Section B' }

function makeMockDeps() {
  const created = { streamers: [], players: [], sockets: [], fetches: [] }

  class MockWebSocket {
    constructor(url) {
      this.url = url
      this.readyState = 1
      this.sent = []
      this.closedCount = 0
      created.sockets.push(this)
      queueMicrotask(() => this.onopen?.())
    }
    send(payload) {
      const parsed = JSON.parse(payload)
      this.sent.push(parsed)
      if (parsed.setup) {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ setupComplete: {} }) }))
      }
    }
    close() {
      this.closedCount += 1
      this.readyState = 3
    }
  }

  return {
    created,
    deps: {
      now: () => 20000,
      createAudioStreamer: async ({ onChunk }) => {
        const entry = {
          onChunk,
          muted: false,
          stopCount: 0,
          setMuted(v) { this.muted = Boolean(v) },
          stop() { this.stopCount += 1 },
        }
        created.streamers.push(entry)
        return entry
      },
      createAudioPlayer: ({ onPlaybackStateChange } = {}) => {
        const entry = {
          speaking: false,
          enqueued: 0,
          interruptCount: 0,
          closeCount: 0,
          async resume() {},
          enqueueBase64Pcm() {
            this.enqueued += 1
            this.speaking = true
            onPlaybackStateChange?.(true)
          },
          finishSpeaking() {
            this.speaking = false
            onPlaybackStateChange?.(false)
          },
          interrupt() {
            this.interruptCount += 1
            this.speaking = false
            onPlaybackStateChange?.(false)
          },
          isSpeaking() { return this.speaking },
          close() {
            this.closeCount += 1
            this.interrupt()
          },
        }
        created.players.push(entry)
        return entry
      },
      fetch: async (url, opts) => {
        const body = JSON.parse(opts.body)
        created.fetches.push({ url, body })
        return {
          ok: true,
          json: async () => ({
            ok: true,
            token: `auth_tokens/assist-${body.role}-${body.student.id}`,
            model: 'gemini-3.8-live',
            wsBaseUrl: 'wss://example.test/assist-live',
          }),
        }
      },
      WebSocket: MockWebSocket,
    },
  }
}

test('AI automatically initiates conversation on setupComplete and captures spoken user turns', async () => {
  const userTurns = []
  const { created, deps } = makeMockDeps()
  const session = await startAssistanceLiveSession(
    {
      role: 'parent',
      student: DIYA,
      preferredLanguage: 'ta',
      onUserTurnComplete: (text) => userTurns.push(text),
    },
    deps,
  )

  // Calls dedicated Swotify Assistance endpoint and does not touch Speak with AI session registry
  assert.equal(created.fetches[0].url, '/api/assistance/live/session')
  assert.equal(getActiveAssistanceLiveSessionCount(), 1)
  assert.equal(getActiveLiveSessionCount(), 0)

  const ws = created.sockets[0]
  // Opening greeting sent automatically without user typing
  const greetings = ws.sent.filter((m) => m.clientContent?.turnComplete)
  assert.equal(greetings.length, 1)

  // Low-RMS speaker echo is blocked while greeting
  created.streamers[0].onChunk('ECHO', 0.01)
  assert.equal(ws.sent.filter((m) => m.realtimeInput?.audio).length, 0)

  // User speaks in Tanglish, then assistant begins responding -> user turn captured cleanly
  await ws.onmessage({
    data: JSON.stringify({ serverContent: { inputTranscription: { text: 'En ponnu-ku drawing romba pudikkum.' } } }),
  })
  await ws.onmessage({
    data: JSON.stringify({ serverContent: { outputTranscription: { text: 'ரொம்ப சந்தோஷம்!' }, turnComplete: true } }),
  })
  assert.deepEqual(userTurns, ['En ponnu-ku drawing romba pudikkum.'])

  // Text fallback during active live session works and sends clientContent
  assert.equal(session.sendTextFallback('She also enjoys music.'), true)
  assert.equal(ws.sent.filter((m) => m.clientContent?.turnComplete).length, 2)

  session.end()
  assert.equal(getActiveAssistanceLiveSessionCount(), 0)
})

test('Switching Parent to Teacher or switching students cleanly closes previous session and prevents duplicates', async () => {
  const { created, deps } = makeMockDeps()
  await startAssistanceLiveSession({ role: 'parent', student: DIYA }, deps)
  const parentSocket = created.sockets[0]
  const parentStreamer = created.streamers[0]
  const parentPlayer = created.players[0]

  // Switch to Teacher for Diya -> closes Parent session
  await startAssistanceLiveSession({ role: 'teacher', student: DIYA }, deps)
  assert.equal(parentSocket.closedCount, 1)
  assert.equal(parentStreamer.stopCount, 1)
  assert.equal(parentPlayer.closeCount, 1)
  assert.equal(getActiveAssistanceLiveSessionCount(), 1)

  // Switch to Arjun -> closes Diya Teacher session
  const teacherSocket = created.sockets[1]
  const arjunSession = await startAssistanceLiveSession({ role: 'parent', student: ARJUN }, deps)
  assert.equal(teacherSocket.closedCount, 1)
  assert.equal(created.fetches[2].body.student.name, 'Arjun Krishnan')

  // Duplicate simultaneous calls result in only 1 active session
  const p1 = startAssistanceLiveSession({ role: 'parent', student: ARJUN }, deps)
  const p2 = startAssistanceLiveSession({ role: 'parent', student: ARJUN }, deps)
  const [s1, s2] = await Promise.all([p1, p2])
  assert.equal(s1.cancelled, true)
  assert.equal(getActiveAssistanceLiveSessionCount(), 1)

  arjunSession.end()
  s2.end()
  stopActiveAssistanceLiveSession()
  assert.equal(getActiveAssistanceLiveSessionCount(), 0)
})

test('Observation record captures all required metadata and detects Tamil, Tanglish, and English', () => {
  assert.equal(detectObservationLanguage('அவளுக்கு ஓவியம் பிடிக்கும்'), 'ta')
  assert.equal(detectObservationLanguage('En ponnu-ku drawing romba pudikkum'), 'tanglish')
  assert.equal(detectObservationLanguage('She enjoys storytelling and drawing'), 'en')

  const topic = getInterviewTopics('parent')[1]
  const obs = buildObservationRecord({
    studentId: DIYA.id,
    perspective: 'parent',
    conversationId: 'conv-123',
    topic,
    questionId: 'P2',
    questionTitle: 'What does your child genuinely love doing?',
    originalResponse: 'En ponnu-ku drawing romba pudikkum.',
    timestamp: '2026-12-11T06:00:00.000Z',
  })

  assert.equal(obs.studentId, 'SW-2026-0315')
  assert.equal(obs.perspective, 'parent')
  assert.equal(obs.conversationId, 'conv-123')
  assert.equal(obs.topic, 'Interests and talents')
  assert.equal(obs.originalResponse, 'En ponnu-ku drawing romba pudikkum.')
  assert.equal(obs.capturedObservation, 'En ponnu-ku drawing romba pudikkum.')
  assert.equal(obs.language, 'tanglish')
  assert.equal(obs.sourceType, 'direct_observation')
  assert.equal(obs.timestamp, '2026-12-11T06:00:00.000Z')
  assert.ok(ASSISTANCE_BARGE_IN_RMS > 0)
})
