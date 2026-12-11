import assert from 'node:assert/strict'
import test from 'node:test'
import {
  base64Pcm16ToFloat32,
  calculateRms,
  downsampleFloat32ToInt16,
  int16ToBase64,
} from './liveAudio.js'
import {
  BARGE_IN_RMS_THRESHOLD,
  getActiveLiveSessionCount,
  startLiveVoiceSession,
  stopActiveLiveSession,
} from './liveClient.js'

const DIYA = { id: 'SW-2026-0315', name: 'Diya Krishnan', firstName: 'Diya', grade: 'Grade 1', section: 'Section A' }
const ARJUN = { id: 'SW-2026-0208', name: 'Arjun Krishnan', firstName: 'Arjun', grade: 'Grade 3', section: 'Section B' }
const ANANYA = { id: 'SW-2026-0142', name: 'Ananya Krishnan', firstName: 'Ananya', grade: 'Grade 6', section: 'Section A' }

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
      now: () => 10000,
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
      fetch: async (_url, opts) => {
        const body = JSON.parse(opts.body)
        created.fetches.push(body)
        return {
          ok: true,
          json: async () => ({
            ok: true,
            token: `auth_tokens/ephemeral-${body.student.id}`,
            model: 'gemini-3.8-live',
            wsBaseUrl: 'wss://example.test/live',
          }),
        }
      },
      WebSocket: MockWebSocket,
    },
  }
}

test('downsampleFloat32ToInt16 and calculateRms process PCM audio accurately', () => {
  const input = new Float32Array(480)
  for (let i = 0; i < input.length; i += 1) input[i] = 0.5
  assert.ok(Math.abs(calculateRms(input) - 0.5) < 0.001)
  assert.equal(calculateRms(new Float32Array(0)), 0)
  const pcm = downsampleFloat32ToInt16(input, 48000, 16000)
  assert.equal(pcm.length, 160)
  assert.ok(pcm[0] > 16000 && pcm[0] < 16500)
})

test('int16ToBase64 and base64Pcm16ToFloat32 round-trip PCM16 audio', () => {
  globalThis.btoa = (str) => Buffer.from(str, 'binary').toString('base64')
  globalThis.atob = (b64) => Buffer.from(b64, 'base64').toString('binary')

  const original = new Int16Array([0, 16384, -16384, 32767, -32768])
  const encoded = int16ToBase64(original)
  const decoded = base64Pcm16ToFloat32(encoded)
  assert.equal(decoded.length, 5)
  assert.equal(decoded[0], 0)
  assert.ok(Math.abs(decoded[1] - 0.5) < 0.001)
  assert.ok(Math.abs(decoded[2] + 0.5) < 0.001)
})

test('1. AI sends greeting once, blocks speaker echo during greeting/speaking, and forwards parent speech after turnComplete', async () => {
  let clock = 10000
  const { created, deps } = makeMockDeps()
  deps.now = () => clock

  const session = await startLiveVoiceSession({ student: DIYA, observations: { interests: ['Drawing'] } }, deps)
  const ws = created.sockets[0]
  const streamer = created.streamers[0]
  const player = created.players[0]

  // Only one greeting clientContent is sent
  const greetings = ws.sent.filter((m) => m.clientContent?.turnComplete)
  assert.equal(greetings.length, 1)

  // Low-RMS speaker echo during greeting / AI speech is NOT forwarded to Gemini
  streamer.onChunk('ECHO', 0.01)
  assert.equal(ws.sent.filter((m) => m.realtimeInput?.audio).length, 0)

  // AI plays greeting audio and finishes turn
  await ws.onmessage({
    data: JSON.stringify({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }] },
        turnComplete: true,
      },
    }),
  })
  assert.equal(player.enqueued, 1)

  // While AI is still playing out audio, low-RMS bleed is still blocked
  streamer.onChunk('BLEED', 0.02)
  assert.equal(ws.sent.filter((m) => m.realtimeInput?.audio).length, 0)

  // Deliberate high-RMS parent barge-in IS allowed after consecutive frames
  streamer.onChunk('LOUD1', BARGE_IN_RMS_THRESHOLD + 0.02)
  streamer.onChunk('LOUD2', BARGE_IN_RMS_THRESHOLD + 0.02)
  assert.equal(ws.sent.filter((m) => m.realtimeInput?.audio).length, 1)

  // After AI finishes speaking + post-speech echo guard elapses, normal parent speech flows freely
  player.finishSpeaking()
  clock += 500
  streamer.onChunk('PARENT', 0.02)
  assert.equal(ws.sent.filter((m) => m.realtimeInput?.audio).length, 2)

  session.end()
  stopActiveLiveSession()
})

test('2. Only one active Live session exists even under React StrictMode double initialization', async () => {
  const { created, deps } = makeMockDeps()
  const p1 = startLiveVoiceSession({ student: DIYA }, deps)
  const p2 = startLiveVoiceSession({ student: DIYA }, deps)
  const [s1, s2] = await Promise.all([p1, p2])

  assert.equal(s1.cancelled, true)
  assert.equal(s2.cancelled, undefined)
  assert.equal(getActiveLiveSessionCount(), 1)
  assert.equal(created.sockets.length, 1)
  // First streamer (if created before cancel) must have been stopped
  for (let i = 0; i < created.streamers.length - 1; i += 1) {
    assert.ok(created.streamers[i].stopCount >= 1)
  }

  s2.end()
  assert.equal(getActiveLiveSessionCount(), 0)
})

test('3. Diya, Arjun, and Ananya session requests send strictly isolated student context', async () => {
  const { created, deps } = makeMockDeps()
  const s1 = await startLiveVoiceSession({ student: DIYA, observations: { interests: ['Drawing'] } }, deps)
  s1.end()
  const s2 = await startLiveVoiceSession({ student: ARJUN, observations: { interests: ['Cricket'] } }, deps)
  s2.end()
  const s3 = await startLiveVoiceSession({ student: ANANYA, observations: { interests: ['Music'] } }, deps)
  s3.end()

  assert.equal(created.fetches.length, 3)
  assert.equal(created.fetches[0].student.name, 'Diya Krishnan')
  assert.deepEqual(created.fetches[0].observations.interests, ['Drawing'])
  assert.equal(created.fetches[1].student.name, 'Arjun Krishnan')
  assert.deepEqual(created.fetches[1].observations.interests, ['Cricket'])
  assert.equal(created.fetches[2].student.name, 'Ananya Krishnan')
  assert.deepEqual(created.fetches[2].observations.interests, ['Music'])
})

test('4. Ending while AI speaks immediately stops queued audio, mic, and WebSocket', async () => {
  const states = []
  const { created, deps } = makeMockDeps()
  const session = await startLiveVoiceSession(
    { student: DIYA, onStateChange: (s) => states.push(s) },
    deps,
  )
  const ws = created.sockets[0]
  const player = created.players[0]
  const streamer = created.streamers[0]

  await ws.onmessage({
    data: JSON.stringify({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }] },
      },
    }),
  })
  assert.equal(player.isSpeaking(), true)

  session.end()
  assert.equal(player.closeCount, 1)
  assert.equal(player.interruptCount, 1)
  assert.equal(player.isSpeaking(), false)
  assert.equal(streamer.stopCount, 1)
  assert.equal(ws.closedCount, 1)
  assert.equal(states.at(-1), 'ended')
  assert.equal(getActiveLiveSessionCount(), 0)
})

test('5. Ending while microphone permission is pending leaves no active resources or WebSockets', async () => {
  const { created, deps } = makeMockDeps()
  let resolveMic
  const pendingMic = new Promise((resolve) => { resolveMic = resolve })
  let stoppedAfterResolve = false

  deps.createAudioStreamer = async () => {
    await pendingMic
    return {
      setMuted() {},
      stop() { stoppedAfterResolve = true },
    }
  }

  const abortController = new AbortController()
  const sessionPromise = startLiveVoiceSession({ student: DIYA, signal: abortController.signal }, deps)

  // User clicks End Conversation while browser mic prompt is still open
  abortController.abort()
  stopActiveLiveSession()

  // Now browser mic prompt resolves late
  resolveMic()
  const result = await sessionPromise

  assert.equal(result.cancelled, true)
  assert.equal(stoppedAfterResolve, true)
  assert.equal(created.fetches.length, 0)
  assert.equal(created.sockets.length, 0)
  assert.equal(getActiveLiveSessionCount(), 0)
})

test('6. Switching students cleans up the previous session completely', async () => {
  const { created, deps } = makeMockDeps()
  await startLiveVoiceSession({ student: DIYA }, deps)
  const diyaStreamer = created.streamers[0]
  const diyaPlayer = created.players[0]
  const diyaWs = created.sockets[0]

  // Switch to Arjun and start new session without manually ending Diya
  const arjunSession = await startLiveVoiceSession({ student: ARJUN }, deps)

  assert.equal(diyaStreamer.stopCount, 1)
  assert.equal(diyaPlayer.closeCount, 1)
  assert.equal(diyaWs.closedCount, 1)
  assert.equal(getActiveLiveSessionCount(), 1)

  arjunSession.end()
  assert.equal(getActiveLiveSessionCount(), 0)
})

test('7. Stale WebSocket callbacks are ignored after End Conversation', async () => {
  const states = []
  const transcripts = []
  const { created, deps } = makeMockDeps()
  const session = await startLiveVoiceSession(
    {
      student: DIYA,
      onStateChange: (s) => states.push(s),
      onTranscript: (t) => transcripts.push(t),
    },
    deps,
  )
  const ws = created.sockets[0]
  const savedOnMessage = ws.onmessage
  const player = created.players[0]

  session.end()
  const stateCountAfterEnd = states.length

  // Late message arrives on the old WebSocket reference
  await savedOnMessage?.({
    data: JSON.stringify({
      serverContent: {
        outputTranscription: { text: 'Stale reply' },
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }] },
      },
    }),
  })

  assert.equal(transcripts.length, 0)
  assert.equal(player.enqueued, 0)
  assert.equal(states.length, stateCountAfterEnd)
})

test('8. End Conversation is idempotent and can safely be called multiple times', async () => {
  const states = []
  const { created, deps } = makeMockDeps()
  const session = await startLiveVoiceSession(
    { student: DIYA, onStateChange: (s) => states.push(s) },
    deps,
  )
  const streamer = created.streamers[0]
  const player = created.players[0]
  const ws = created.sockets[0]

  session.end()
  session.end()
  stopActiveLiveSession()

  assert.equal(streamer.stopCount, 1)
  assert.equal(player.closeCount, 1)
  assert.equal(ws.closedCount, 1)
  assert.equal(states.filter((s) => s === 'ended').length, 1)
})
