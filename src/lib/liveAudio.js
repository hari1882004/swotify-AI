export const INPUT_SAMPLE_RATE = 16000
export const OUTPUT_SAMPLE_RATE = 24000

/**
 * Compute root-mean-square amplitude (0..1) of a Float32 PCM frame.
 */
export function calculateRms(float32) {
  if (!float32 || float32.length === 0) return 0
  let sum = 0
  for (let i = 0; i < float32.length; i += 1) {
    const sample = float32[i]
    sum += sample * sample
  }
  return Math.sqrt(sum / float32.length)
}

/**
 * Downsample Float32 audio (-1..1) from inputSampleRate to targetSampleRate (16kHz)
 * and convert to 16-bit signed little-endian PCM (Int16Array).
 */
export function downsampleFloat32ToInt16(float32, inputSampleRate, targetSampleRate = INPUT_SAMPLE_RATE) {
  if (!float32 || float32.length === 0) return new Int16Array(0)
  const ratio = inputSampleRate / targetSampleRate
  const outLength = Math.max(1, Math.floor(float32.length / ratio))
  const result = new Int16Array(outLength)

  if (ratio <= 1.0001 && ratio >= 0.9999) {
    for (let i = 0; i < outLength; i += 1) {
      const sample = Math.max(-1, Math.min(1, float32[i]))
      result[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff)
    }
    return result
  }

  for (let i = 0; i < outLength; i += 1) {
    const start = Math.floor(i * ratio)
    const end = Math.min(float32.length, Math.floor((i + 1) * ratio))
    let sum = 0
    let count = 0
    for (let j = start; j < end; j += 1) {
      sum += float32[j]
      count += 1
    }
    const averaged = count > 0 ? sum / count : float32[start] || 0
    const clamped = Math.max(-1, Math.min(1, averaged))
    result[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff)
  }
  return result
}

export function int16ToBase64(int16Array) {
  const bytes = new Uint8Array(int16Array.buffer, int16Array.byteOffset, int16Array.byteLength)
  let binary = ''
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

export function base64Pcm16ToFloat32(base64) {
  const binary = atob(base64)
  const byteLength = binary.length - (binary.length % 2)
  const samples = byteLength / 2
  const float32 = new Float32Array(samples)
  for (let i = 0; i < samples; i += 1) {
    const lo = binary.charCodeAt(i * 2)
    const hi = binary.charCodeAt(i * 2 + 1)
    let value = (hi << 8) | lo
    if (value >= 0x8000) value -= 0x10000
    float32[i] = value / 0x8000
  }
  return float32
}

const WORKLET_CODE = `
class SwotifyMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = [];
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (input && input.length) {
      for (let i = 0; i < input.length; i += 1) this.buffer.push(input[i]);
      if (this.buffer.length >= 2048) {
        const chunk = new Float32Array(this.buffer);
        this.buffer = [];
        this.port.postMessage(chunk, [chunk.buffer]);
      }
    }
    return true;
  }
}
registerProcessor('swotify-mic-processor', SwotifyMicProcessor);
`

function stopStreamTracks(stream) {
  if (!stream) return
  for (const track of stream.getTracks()) {
    try {
      track.stop()
    } catch {
      // ignore track stop errors
    }
  }
}

/**
 * Request microphone permission and stream 16kHz PCM16 base64 chunks + RMS amplitude.
 * Respects AbortSignal so pending mic permission requests clean up immediately if cancelled.
 */
export async function createAudioStreamer({ onChunk, onError, signal }) {
  if (signal?.aborted) {
    const err = new Error('Live session cancelled.')
    err.name = 'AbortError'
    throw err
  }
  if (!navigator?.mediaDevices?.getUserMedia) {
    throw new Error('Microphone access is not supported in this browser.')
  }

  let stream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    })
  } catch (err) {
    if (signal?.aborted) {
      const abortErr = new Error('Live session cancelled.')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
      throw new Error('Microphone permission was denied. Please allow microphone access to start Live Conversation.')
    }
    if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
      throw new Error('No microphone was found on this device.')
    }
    throw new Error('Could not access the microphone. Please check your browser audio settings.')
  }

  // If the user ended the conversation while getUserMedia was pending, release tracks immediately.
  if (signal?.aborted) {
    stopStreamTracks(stream)
    const abortErr = new Error('Live session cancelled.')
    abortErr.name = 'AbortError'
    throw abortErr
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext
  const context = new AudioCtx()
  if (context.state === 'suspended') {
    await context.resume().catch(() => {})
  }

  if (signal?.aborted) {
    stopStreamTracks(stream)
    context.close().catch(() => {})
    const abortErr = new Error('Live session cancelled.')
    abortErr.name = 'AbortError'
    throw abortErr
  }

  const source = context.createMediaStreamSource(stream)
  let muted = false
  let stopped = false
  let workletNode = null
  let scriptNode = null
  let silentGain = null
  let workletUrl = null

  const emitSamples = (float32) => {
    if (stopped || muted || signal?.aborted) return
    const rms = calculateRms(float32)
    const pcm16 = downsampleFloat32ToInt16(float32, context.sampleRate, INPUT_SAMPLE_RATE)
    if (pcm16.length === 0) return
    onChunk?.(int16ToBase64(pcm16), rms)
  }

  const stop = () => {
    if (stopped) return
    stopped = true
    try {
      if (workletNode) {
        workletNode.port.onmessage = null
        workletNode.disconnect()
        workletNode = null
      }
      if (scriptNode) {
        scriptNode.onaudioprocess = null
        scriptNode.disconnect()
        scriptNode = null
      }
      if (silentGain) {
        silentGain.disconnect()
        silentGain = null
      }
      source.disconnect()
    } catch {
      // ignore disconnect errors
    }
    stopStreamTracks(stream)
    if (workletUrl) {
      URL.revokeObjectURL(workletUrl)
      workletUrl = null
    }
    context.close().catch(() => {})
  }

  try {
    if (context.audioWorklet && typeof Blob !== 'undefined' && typeof URL?.createObjectURL === 'function') {
      const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' })
      workletUrl = URL.createObjectURL(blob)
      await context.audioWorklet.addModule(workletUrl)
      if (signal?.aborted) {
        stop()
        const abortErr = new Error('Live session cancelled.')
        abortErr.name = 'AbortError'
        throw abortErr
      }
      workletNode = new AudioWorkletNode(context, 'swotify-mic-processor')
      workletNode.port.onmessage = (event) => {
        if (event.data instanceof Float32Array) emitSamples(event.data)
      }
      source.connect(workletNode)
      silentGain = context.createGain()
      silentGain.gain.value = 0
      workletNode.connect(silentGain)
      silentGain.connect(context.destination)
    } else {
      scriptNode = context.createScriptProcessor(4096, 1, 1)
      scriptNode.onaudioprocess = (event) => {
        emitSamples(event.inputBuffer.getChannelData(0))
      }
      source.connect(scriptNode)
      silentGain = context.createGain()
      silentGain.gain.value = 0
      scriptNode.connect(silentGain)
      silentGain.connect(context.destination)
    }
  } catch (err) {
    if (err?.name === 'AbortError' || signal?.aborted) {
      stop()
      const abortErr = new Error('Live session cancelled.')
      abortErr.name = 'AbortError'
      throw abortErr
    }
    // Fallback to ScriptProcessorNode if AudioWorklet loading fails.
    try {
      scriptNode = context.createScriptProcessor(4096, 1, 1)
      scriptNode.onaudioprocess = (event) => {
        emitSamples(event.inputBuffer.getChannelData(0))
      }
      source.connect(scriptNode)
      silentGain = context.createGain()
      silentGain.gain.value = 0
      scriptNode.connect(silentGain)
      silentGain.connect(context.destination)
    } catch {
      stop()
      onError?.(err?.message || 'Could not initialize microphone audio processing.')
      throw new Error('Could not initialize microphone audio processing.')
    }
  }

  return {
    setMuted(next) {
      muted = Boolean(next)
    },
    isMuted() {
      return muted
    },
    stop,
  }
}

/**
 * Gapless 24kHz PCM16 Web Audio player with instant barge-in interruption and idempotent close.
 */
export function createAudioPlayer({ sampleRate = OUTPUT_SAMPLE_RATE, onPlaybackStateChange } = {}) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext
  const context = new AudioCtx({ sampleRate })
  const activeSources = new Set()
  let nextStartTime = 0
  let speaking = false
  let closed = false

  function updateSpeaking(next) {
    if (speaking === next) return
    speaking = next
    onPlaybackStateChange?.(speaking)
  }

  return {
    async resume() {
      if (!closed && context.state === 'suspended') {
        await context.resume().catch(() => {})
      }
    },
    enqueueBase64Pcm(base64) {
      if (closed || !base64) return
      if (context.state === 'suspended') {
        context.resume().catch(() => {})
      }
      const float32 = base64Pcm16ToFloat32(base64)
      if (float32.length === 0) return

      const buffer = context.createBuffer(1, float32.length, sampleRate)
      buffer.copyToChannel(float32, 0)

      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)

      const now = context.currentTime
      const startAt = Math.max(now + 0.01, nextStartTime)
      nextStartTime = startAt + buffer.duration

      activeSources.add(source)
      updateSpeaking(true)

      source.onended = () => {
        activeSources.delete(source)
        if (activeSources.size === 0) {
          nextStartTime = 0
          updateSpeaking(false)
        }
      }
      source.start(startAt)
    },
    interrupt() {
      for (const source of activeSources) {
        source.onended = null
        try {
          source.stop()
        } catch {
          // ignore already-stopped sources
        }
        try {
          source.disconnect()
        } catch {
          // ignore
        }
      }
      activeSources.clear()
      nextStartTime = 0
      updateSpeaking(false)
    },
    isSpeaking() {
      return speaking
    },
    close() {
      if (closed) return
      closed = true
      this.interrupt()
      context.close().catch(() => {})
    },
  }
}
