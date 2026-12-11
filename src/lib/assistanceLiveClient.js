import { createAudioPlayer, createAudioStreamer, INPUT_SAMPLE_RATE } from './liveAudio.js'

/**
 * Independent single-active-session registry for Swotify Assistance Live Voice Interviews.
 * Completely isolated from Speak with AI's liveClient.js session state and cleanup handlers.
 */
let assistanceGeneration = 0
let activeAssistanceController = null

export const ASSISTANCE_BARGE_IN_RMS = 0.045
const BARGE_IN_CONSECUTIVE_FRAMES = 2
const POST_SPEECH_ECHO_GUARD_MS = 350

export function stopActiveAssistanceLiveSession() {
  assistanceGeneration += 1
  if (activeAssistanceController) {
    const prev = activeAssistanceController
    activeAssistanceController = null
    prev.end()
  }
}

export function getActiveAssistanceLiveSessionCount() {
  return activeAssistanceController ? 1 : 0
}

/**
 * Establish a dedicated Swotify Assistance Live Voice Interview session.
 * Automatically initiates the AI's opening greeting without waiting for user input.
 *
 * States: idle | requesting_mic | connecting | listening | thinking | speaking | ended | error
 */
export async function startAssistanceLiveSession(
  {
    role,
    student,
    preferredLanguage = 'auto',
    existingObservations = [],
    signal,
    onStateChange,
    onTranscript,
    onUserTurnComplete,
    onAssistantTurnComplete,
    onError,
  },
  deps = {},
) {
  stopActiveAssistanceLiveSession()

  const myGeneration = assistanceGeneration
  const sessionAbort = new AbortController()
  const normalizedRole = role === 'teacher' ? 'teacher' : 'parent'

  let state = 'idle'
  let ended = false
  let muted = false
  let setupReady = false
  let greetingSent = false
  let awaitingGreetingTurn = true
  let aiSpeaking = false
  let aiStoppedAt = 0
  let bargeInStreak = 0
  let pendingUserTranscript = ''
  let pendingAssistantTranscript = ''
  let ws = null
  let streamer = null
  let player = null
  let connectTimer = null

  const isStale = () =>
    ended
    || myGeneration !== assistanceGeneration
    || sessionAbort.signal.aborted
    || Boolean(signal?.aborted)

  const setState = (next) => {
    if (next === 'ended') {
      if (state === 'ended') return
      state = 'ended'
      if (myGeneration === assistanceGeneration && !signal?.aborted) {
        onStateChange?.('ended')
      }
      return
    }
    if (isStale()) return
    if (state === next) return
    state = next
    onStateChange?.(next)
  }

  const flushUserTurn = () => {
    const text = pendingUserTranscript.trim()
    pendingUserTranscript = ''
    if (text && !isStale()) {
      onUserTurnComplete?.(text)
    }
  }

  const flushAssistantTurn = () => {
    const text = pendingAssistantTranscript.trim()
    pendingAssistantTranscript = ''
    if (text && !isStale()) {
      onAssistantTurnComplete?.(text)
    }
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
    if (activeAssistanceController?.generation === myGeneration) {
      activeAssistanceController = null
    }
  }

  const end = () => {
    const wasEnded = ended
    if (!wasEnded) {
      // Preserve any completed spoken user transcript before closing.
      const remaining = pendingUserTranscript.trim()
      pendingUserTranscript = ''
      if (remaining && !signal?.aborted && myGeneration === assistanceGeneration) {
        onUserTurnComplete?.(remaining)
      }
    }
    cleanup()
    if (!wasEnded) {
      setState('ended')
    }
  }

  activeAssistanceController = {
    generation: myGeneration,
    studentId: student?.id || '',
    role: normalizedRole,
    end,
  }

  const onExternalAbort = () => cleanup()
  if (signal) {
    if (signal.aborted) {
      cleanup()
      return {
        sessionId: myGeneration,
        model: '',
        setMuted() {},
        isMuted: () => true,
        sendTextFallback() { return false },
        end,
        cancelled: true,
      }
    }
    signal.addEventListener('abort', onExternalAbort, { once: true })
  }

  const detachExternalAbort = () => signal?.removeEventListener('abort', onExternalAbort)

  const shouldForwardMicChunk = (rms) => {
    const now = deps.now ? deps.now() : Date.now()
    const inEchoGuard =
      aiSpeaking
      || awaitingGreetingTurn
      || (aiStoppedAt > 0 && now - aiStoppedAt < POST_SPEECH_ECHO_GUARD_MS)
    if (!inEchoGuard) {
      bargeInStreak = 0
      return true
    }
    if (typeof rms !== 'number') return false
    if (rms >= ASSISTANCE_BARGE_IN_RMS) {
      bargeInStreak += 1
      return bargeInStreak >= BARGE_IN_CONSECUTIVE_FRAMES
    }
    bargeInStreak = 0
    return false
  }

  // 1. Request microphone permission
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
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, sendTextFallback() { return false }, end, cancelled: true }
    }

    player = makePlayer({
      onPlaybackStateChange: (isSpeaking) => {
        if (isStale()) return
        aiSpeaking = isSpeaking
        if (isSpeaking) {
          setState('speaking')
        } else {
          aiStoppedAt = deps.now ? deps.now() : Date.now()
          if (state === 'speaking') setState('listening')
        }
      },
    })
    await player.resume?.()
    if (isStale()) {
      cleanup()
      detachExternalAbort()
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, sendTextFallback() { return false }, end, cancelled: true }
    }
  } catch (err) {
    const cancelled = isStale() || err?.name === 'AbortError'
    cleanup()
    detachExternalAbort()
    if (cancelled) {
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, sendTextFallback() { return false }, end, cancelled: true }
    }
    const message = err?.message || 'Microphone permission is required for Live Voice Interview.'
    setState('error')
    onError?.(message)
    throw new Error(message)
  }

  // 2. Request dedicated Swotify Assistance ephemeral session token
  setState('connecting')
  const fetchFn = deps.fetch || globalThis.fetch
  let sessionMeta
  try {
    const response = await fetchFn('/api/assistance/live/session', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: sessionAbort.signal,
      body: JSON.stringify({
        role: normalizedRole,
        preferredLanguage,
        student: {
          id: student.id,
          name: student.name,
          firstName: student.firstName,
          grade: student.grade,
          section: student.section,
        },
        existingObservations: existingObservations.map((o) => ({
          questionId: o.questionId || '',
          dimension: o.dimension || o.topic || 'Observation',
          questionTitle: o.questionTitle || o.topic || 'Shared observation',
          answer: o.originalResponse || o.answer || '',
        })),
      }),
    })
    if (isStale()) {
      cleanup()
      detachExternalAbort()
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, sendTextFallback() { return false }, end, cancelled: true }
    }
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data?.ok || !data?.token || !data?.wsBaseUrl) {
      throw new Error(data?.error || 'Could not start the Live Voice Interview right now.')
    }
    sessionMeta = data
  } catch (err) {
    const cancelled = isStale() || err?.name === 'AbortError'
    cleanup()
    detachExternalAbort()
    if (cancelled) {
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, sendTextFallback() { return false }, end, cancelled: true }
    }
    const message = err?.message || 'Could not connect to Swotify Assistance Live Voice.'
    setState('error')
    onError?.(message)
    throw new Error(message)
  }

  // 3. Connect Gemini Live WebSocket using the short-lived ephemeral token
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
        settleReject(new Error('Live Voice Interview connection timed out. Please try again.'))
      }, 15000)

      ws = new WebSocketCtor(wsUrl)

      ws.onopen = () => {
        if (isStale()) {
          cleanup()
          settleResolve()
          return
        }
        ws.send(JSON.stringify({ setup: { model: `models/${sessionMeta.model}` } }))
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
            const resumeNote = existingObservations.length > 0
              ? `Welcome the ${normalizedRole} back warmly to continue talking about ${student.firstName}, briefly acknowledge that we already have some helpful notes, and ask ONE natural next question on an uncovered topic, then stop and wait.`
              : `Greet the ${normalizedRole} warmly like a friendly phone call about ${student.firstName} and ask ONE natural opening question to start their 360° Growth Profile, then stop and wait silently.`
            ws.send(JSON.stringify({
              clientContent: {
                turns: [{ role: 'user', parts: [{ text: resumeNote }] }],
                turnComplete: true,
              },
            }))
          }
          return
        }

        if (msg.serverContent) {
          const sc = msg.serverContent

          if (sc.interrupted) {
            awaitingGreetingTurn = false
            aiSpeaking = false
            player?.interrupt()
            flushAssistantTurn()
            setState('listening')
          }

          if (sc.inputTranscription?.text) {
            awaitingGreetingTurn = false
            pendingUserTranscript += sc.inputTranscription.text
            onTranscript?.({ role: 'user', text: sc.inputTranscription.text })
            if (!player?.isSpeaking()) setState('thinking')
          }

          if (sc.outputTranscription?.text) {
            // As soon as the assistant starts replying, commit the user's finished turn.
            if (pendingUserTranscript.trim()) flushUserTurn()
            pendingAssistantTranscript += sc.outputTranscription.text
            onTranscript?.({ role: 'assistant', text: sc.outputTranscription.text })
          }

          const parts = sc.modelTurn?.parts || []
          for (const part of parts) {
            const inline = part?.inlineData
            if (inline?.data && typeof inline.mimeType === 'string' && inline.mimeType.startsWith('audio/pcm')) {
              if (pendingUserTranscript.trim()) flushUserTurn()
              player?.enqueueBase64Pcm(inline.data)
            }
          }

          if (sc.turnComplete) {
            awaitingGreetingTurn = false
            flushAssistantTurn()
            if (!player?.isSpeaking()) setState('listening')
          }
        }
      }

      ws.onerror = () => {
        if (isStale()) {
          settleResolve()
          return
        }
        if (!settled) {
          settleReject(new Error('Live Voice Interview WebSocket connection failed.'))
        } else {
          cleanup()
          setState('error')
          onError?.('Live Voice Interview connection was interrupted.')
        }
      }

      ws.onclose = (ev) => {
        if (isStale()) {
          settleResolve()
          return
        }
        if (!settled) {
          settleReject(new Error(ev?.reason || 'Live Voice Interview connection closed unexpectedly.'))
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
      return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, sendTextFallback() { return false }, end, cancelled: true }
    }
    const message = err?.message || 'Could not establish Live Voice Interview connection.'
    setState('error')
    onError?.(message)
    throw new Error(message)
  }

  if (isStale()) {
    cleanup()
    detachExternalAbort()
    return { sessionId: myGeneration, model: '', setMuted() {}, isMuted: () => true, sendTextFallback() { return false }, end, cancelled: true }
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
    sendTextFallback(text) {
      const cleaned = String(text || '').trim()
      if (isStale() || !setupReady || !cleaned || !ws || ws.readyState !== 1) return false
      awaitingGreetingTurn = false
      player?.interrupt()
      setState('thinking')
      ws.send(JSON.stringify({
        clientContent: {
          turns: [{ role: 'user', parts: [{ text: cleaned }] }],
          turnComplete: true,
        },
      }))
      return true
    },
    end() {
      detachExternalAbort()
      end()
    },
  }
}
