import { createAudioPlayer, createAudioStreamer, INPUT_SAMPLE_RATE } from './liveAudio.js'

/**
 * Single-active-session registry across the entire application.
 * Prevents React StrictMode double-mounts, student switches, or pending async
 * startups from leaving zombie WebSockets or microphone streams alive.
 */
let globalGeneration = 0
let activeController = null

/** Minimum RMS energy required to forward mic audio while AI is speaking (prevents speaker echo loops). */
export const BARGE_IN_RMS_THRESHOLD = 0.045
const BARGE_IN_CONSECUTIVE_FRAMES = 2
const POST_SPEECH_ECHO_GUARD_MS = 350

export function stopActiveLiveSession() {
  globalGeneration += 1
  if (activeController) {
    const prev = activeController
    activeController = null
    prev.end()
  }
}

export function getActiveLiveSessionCount() {
  return activeController ? 1 : 0
}

/**
 * Establish a real-time Gemini Live Voice session using a backend-issued
 * short-lived, single-use ephemeral token.
 *
 * States: idle | requesting_mic | connecting | listening | thinking | speaking | ended | error
 */
export async function startLiveVoiceSession(
  { student, observations, signal, onStateChange, onTranscript, onError },
  deps = {},
) {
  // Always terminate any previous active or in-flight session first.
  stopActiveLiveSession()

  const myGeneration = globalGeneration
  const sessionAbort = new AbortController()

  let state = 'idle'
  let ended = false
  let muted = false
  let setupReady = false
  let greetingSent = false
  let awaitingGreetingTurn = true
  let aiSpeaking = false
  let aiStoppedAt = 0
  let bargeInStreak = 0
  let ws = null
  let streamer = null
  let player = null
  let connectTimer = null

  const isStale = () => ended || myGeneration !== globalGeneration || sessionAbort.signal.aborted || Boolean(signal?.aborted)

  const setState = (next) => {
    if (next === 'ended') {
      if (state === 'ended') return
      state = 'ended'
      if (myGeneration === globalGeneration && !signal?.aborted) {
        onStateChange?.('ended')
      }
      return
    }
    if (isStale()) return
    if (state === next) return
    state = next
    onStateChange?.(next)
  }

  const cleanup = () => {
    ended = true
    setupReady = false
    aiSpeaking = false
    bargeInStreak = 0

    if (connectTimer) {
      clearTimeout(connectTimer)
      connectTimer = null
    }
    if (!sessionAbort.signal.aborted) {
      sessionAbort.abort()
    }
    if (streamer) {
      const s = streamer
      streamer = null
      try {
        s.stop()
      } catch {
        // ignore stop errors
      }
    }
    if (player) {
      const p = player
      player = null
      try {
        p.close()
      } catch {
        // ignore close errors
      }
    }
    if (ws) {
      const socket = ws
      ws = null
      socket.onopen = null
      socket.onmessage = null
      socket.onerror = null
      socket.onclose = null
      try {
        if (socket.readyState === 0 || socket.readyState === 1) socket.close(1000)
      } catch {
        // ignore close errors
      }
    }
    if (activeController?.generation === myGeneration) {
      activeController = null
    }
  }

  const end = () => {
    const wasEnded = ended
    cleanup()
    if (!wasEnded) {
      setState('ended')
    }
  }

  // Register synchronously BEFORE any await so concurrent calls or unmount can always cancel this session.
  activeController = { generation: myGeneration, studentId: student?.id || '', end }

  const onExternalAbort = () => {
    cleanup()
  }
  if (signal) {
    if (signal.aborted) {
      cleanup()
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, end, cancelled: true }
    }
    signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  const detachExternalAbort = () => {
    signal?.removeEventListener('abort', onExternalAbort)
  }

  const shouldForwardMicChunk = (rms) => {
    const now = deps.now ? deps.now() : Date.now()
    const inEchoGuard = aiSpeaking || awaitingGreetingTurn || (aiStoppedAt > 0 && now - aiStoppedAt < POST_SPEECH_ECHO_GUARD_MS)
    if (!inEchoGuard) {
      bargeInStreak = 0
      return true
    }
    // If rms is omitted (e.g. legacy mock), block during AI speech to avoid echo self-triggering.
    if (typeof rms !== 'number') return false
    if (rms >= BARGE_IN_RMS_THRESHOLD) {
      bargeInStreak += 1
      return bargeInStreak >= BARGE_IN_CONSECUTIVE_FRAMES
    }
    bargeInStreak = 0
    return false
  }

  // 1. Request microphone permission first (during user gesture).
  setState('requesting_mic')
  const makeStreamer = deps.createAudioStreamer || createAudioStreamer
  const makePlayer = deps.createAudioPlayer || createAudioPlayer

  try {
    streamer = await makeStreamer({
      signal: sessionAbort.signal,
      onChunk: (base64Pcm, rms) => {
        if (isStale() || !setupReady || muted || !ws || ws.readyState !== 1) return
        if (!shouldForwardMicChunk(rms)) return
        ws.send(JSON.stringify({
          realtimeInput: {
            audio: {
              mimeType: `audio/pcm;rate=${INPUT_SAMPLE_RATE}`,
              data: base64Pcm,
            },
          },
        }))
      },
      onError: (msg) => {
        if (!isStale()) onError?.(msg)
      },
    })
    if (isStale()) {
      cleanup()
      detachExternalAbort()
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, end, cancelled: true }
    }

    player = makePlayer({
      onPlaybackStateChange: (isSpeaking) => {
        if (isStale()) return
        aiSpeaking = isSpeaking
        if (isSpeaking) {
          setState('speaking')
        } else {
          aiStoppedAt = deps.now ? deps.now() : Date.now()
          if (state === 'speaking') {
            setState('listening')
          }
        }
      },
    })
    await player.resume?.()
    if (isStale()) {
      cleanup()
      detachExternalAbort()
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, end, cancelled: true }
    }
  } catch (err) {
    const cancelled = isStale() || err?.name === 'AbortError'
    cleanup()
    detachExternalAbort()
    if (cancelled) {
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, end, cancelled: true }
    }
    const message = err?.message || 'Microphone permission is required for Live Conversation.'
    setState('error')
    onError?.(message)
    throw new Error(message)
  }

  // 2. Request a short-lived, single-use ephemeral session token from the backend.
  setState('connecting')
  const fetchFn = deps.fetch || globalThis.fetch
  let sessionMeta
  try {
    const response = await fetchFn('/api/live/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: sessionAbort.signal,
      body: JSON.stringify({
        student: {
          id: student.id,
          name: student.name,
          firstName: student.firstName,
          grade: student.grade,
          section: student.section,
        },
        observations: observations || {},
      }),
    })
    if (isStale()) {
      cleanup()
      detachExternalAbort()
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, end, cancelled: true }
    }
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data?.ok || !data?.token || !data?.wsBaseUrl) {
      throw new Error(data?.error || 'Could not start a Live voice session right now.')
    }
    sessionMeta = data
  } catch (err) {
    const cancelled = isStale() || err?.name === 'AbortError'
    cleanup()
    detachExternalAbort()
    if (cancelled) {
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, end, cancelled: true }
    }
    const message = err?.message || 'Could not connect to Swotify Live Voice.'
    setState('error')
    onError?.(message)
    throw new Error(message)
  }

  // 3. Open the Gemini Live WebSocket using the ephemeral token.
  const WebSocketCtor = deps.WebSocket || globalThis.WebSocket
  const wsUrl = `${sessionMeta.wsBaseUrl}?access_token=${encodeURIComponent(sessionMeta.token)}`

  try {
    await new Promise((resolve, reject) => {
      let settled = false
      const settleResolve = () => {
        if (settled) return
        settled = true
        if (connectTimer) {
          clearTimeout(connectTimer)
          connectTimer = null
        }
        resolve()
      }
      const settleReject = (err) => {
        if (settled) return
        settled = true
        if (connectTimer) {
          clearTimeout(connectTimer)
          connectTimer = null
        }
        reject(err)
      }

      if (isStale()) {
        settleResolve()
        return
      }

      sessionAbort.signal.addEventListener('abort', () => settleResolve(), { once: true })

      connectTimer = setTimeout(() => {
        settleReject(new Error('Live voice connection timed out. Please try again.'))
      }, 15000)

      ws = new WebSocketCtor(wsUrl)

      ws.onopen = () => {
        if (isStale()) {
          cleanup()
          settleResolve()
          return
        }
        ws.send(JSON.stringify({
          setup: {
            model: `models/${sessionMeta.model}`,
          },
        }))
      }

      ws.onmessage = async (event) => {
        if (isStale()) return
        let msg
        try {
          const raw = typeof event.data === 'string'
            ? event.data
            : typeof event.data?.text === 'function'
              ? await event.data.text()
              : ''
          if (!raw || isStale()) return
          msg = JSON.parse(raw)
        } catch {
          return
        }

        if (msg.setupComplete) {
          if (setupReady) return
          setupReady = true
          settleResolve()
          setState('thinking')
          if (!greetingSent && !isStale() && ws && ws.readyState === 1) {
            greetingSent = true
            ws.send(JSON.stringify({
              clientContent: {
                turns: [{
                  role: 'user',
                  parts: [{
                    text: `Greet the parent warmly once about ${student.firstName} and ask one simple opening question, then stop and wait silently for the parent's reply.`,
                  }],
                }],
                turnComplete: true,
              },
            }))
          }
          return
        }

        if (msg.serverContent) {
          const sc = msg.serverContent

          // Parent spoke while AI was speaking → immediately stop queued AI audio!
          if (sc.interrupted) {
            awaitingGreetingTurn = false
            aiSpeaking = false
            player?.interrupt()
            setState('listening')
          }

          if (sc.inputTranscription?.text) {
            awaitingGreetingTurn = false
            onTranscript?.({ role: 'parent', text: sc.inputTranscription.text })
            if (!player?.isSpeaking()) setState('thinking')
          }

          if (sc.outputTranscription?.text) {
            onTranscript?.({ role: 'assistant', text: sc.outputTranscription.text })
          }

          const parts = sc.modelTurn?.parts || []
          for (const part of parts) {
            const inline = part?.inlineData
            if (inline?.data && typeof inline.mimeType === 'string' && inline.mimeType.startsWith('audio/pcm')) {
              player?.enqueueBase64Pcm(inline.data)
            }
          }

          if (sc.turnComplete) {
            awaitingGreetingTurn = false
            if (!player?.isSpeaking()) {
              setState('listening')
            }
          }
        }
      }

      ws.onerror = () => {
        if (isStale()) {
          settleResolve()
          return
        }
        if (!settled) {
          settleReject(new Error('Live voice WebSocket connection failed.'))
        } else {
          cleanup()
          setState('error')
          onError?.('Live voice connection was interrupted.')
        }
      }

      ws.onclose = (ev) => {
        if (isStale()) {
          settleResolve()
          return
        }
        if (!settled) {
          settleReject(new Error(ev?.reason || 'Live voice connection closed unexpectedly.'))
        } else {
          cleanup()
          setState('ended')
        }
      }
    })
  } catch (err) {
    const cancelled = isStale()
    cleanup()
    detachExternalAbort()
    if (cancelled) {
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, end, cancelled: true }
    }
    const message = err?.message || 'Could not establish Live voice connection.'
    setState('error')
    onError?.(message)
    throw new Error(message)
  }

  if (isStale()) {
    cleanup()
    detachExternalAbort()
    return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, end, cancelled: true }
  }

  return {
    sessionId: myGeneration,
    model: sessionMeta.model,
    setMuted(next) {
      if (isStale()) return
      muted = Boolean(next)
      streamer?.setMuted(muted)
      if (muted && ws && ws.readyState === 1) {
        ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }))
      }
    },
    isMuted() {
      return muted
    },
    end() {
      detachExternalAbort()
      end()
    },
  }
}
