import { useEffect, useRef, useState } from 'react'
import Icon from './Icon.jsx'
import { startLiveVoiceSession, stopActiveLiveSession } from '../lib/liveClient.js'

const STATE_LABELS = {
  idle: 'Ready to connect',
  requesting_mic: 'Requesting microphone permission…',
  connecting: 'Connecting to Swotify Live…',
  listening: 'Listening',
  thinking: 'Thinking…',
  speaking: 'Speaking',
  ended: 'Conversation ended',
  error: 'Connection issue',
}

export default function LiveConversation({ student, observations, onEnd }) {
  const [status, setStatus] = useState('requesting_mic')
  const [muted, setMuted] = useState(false)
  const [error, setError] = useState('')
  const [showTranscript, setShowTranscript] = useState(true)
  const [transcript, setTranscript] = useState([])
  const sessionRef = useRef(null)
  const abortRef = useRef(null)
  const transcriptRef = useRef(null)

  useEffect(() => {
    const list = transcriptRef.current
    if (!list) return
    list.scrollTop = list.scrollHeight
  }, [transcript])

  function tearDownCurrentSession() {
    if (abortRef.current) {
      abortRef.current.abort()
      abortRef.current = null
    }
    if (sessionRef.current) {
      sessionRef.current.end()
      sessionRef.current = null
    }
    stopActiveLiveSession()
  }

  async function beginSession() {
    tearDownCurrentSession()
    const controller = new AbortController()
    abortRef.current = controller

    setError('')
    setMuted(false)
    setTranscript([])
    setStatus('requesting_mic')

    try {
      const session = await startLiveVoiceSession({
        student,
        observations,
        signal: controller.signal,
        onStateChange: (next) => {
          if (controller.signal.aborted) return
          setStatus(next)
        },
        onTranscript: (entry) => {
          if (controller.signal.aborted || !entry?.text) return
          setTranscript((prev) => {
            const last = prev[prev.length - 1]
            if (last && last.role === entry.role) {
              return [
                ...prev.slice(0, -1),
                { ...last, text: `${last.text}${entry.text}` },
              ]
            }
            return [...prev, { id: `${Date.now()}-${prev.length}`, role: entry.role, text: entry.text }]
          })
        },
        onError: (msg) => {
          if (controller.signal.aborted) return
          setError(msg)
        },
      })
      if (controller.signal.aborted || session?.cancelled) {
        session?.end?.()
        return
      }
      sessionRef.current = session
    } catch (err) {
      if (controller.signal.aborted) return
      setError(err?.message || 'Could not start Live Conversation.')
      setStatus('error')
    }
  }

  useEffect(() => {
    beginSession()
    return () => {
      tearDownCurrentSession()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [student.id])

  function handleToggleMute() {
    if (!sessionRef.current) return
    const next = !muted
    sessionRef.current.setMuted(next)
    setMuted(next)
  }

  function handleEnd() {
    tearDownCurrentSession()
    setStatus('ended')
    onEnd?.()
  }

  const isActive = status === 'listening' || status === 'thinking' || status === 'speaking'
  const isConnecting = status === 'requesting_mic' || status === 'connecting'
  const visualState = muted && isActive ? 'muted' : status
  const orbClass = [
    'live-orb',
    visualState === 'listening' ? 'is-listening' : '',
    visualState === 'thinking' ? 'is-thinking' : '',
    visualState === 'speaking' ? 'is-speaking' : '',
    visualState === 'muted' ? 'is-muted' : '',
    isConnecting ? 'is-connecting' : '',
    status === 'ended' ? 'is-ended' : '',
    status === 'error' ? 'is-error' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const statusText = muted && isActive ? 'Microphone muted' : STATE_LABELS[status] || status

  return (
    <section className="live-screen" aria-label="Swotify Live Conversation">
      <div className="live-card">
        <header className="live-header">
          <div className="live-brand">
            <span className="live-badge">
              <span className={isActive && !muted ? 'live-badge-dot is-live' : 'live-badge-dot'} aria-hidden="true" />
              Swotify AI · Live Voice
            </span>
            <h1>{student.name}</h1>
            <p>
              Class {student.grade} — {student.section}
            </p>
          </div>
          <button
            type="button"
            className="live-transcript-toggle"
            aria-expanded={showTranscript}
            onClick={() => setShowTranscript((v) => !v)}
          >
            {showTranscript ? 'Hide transcript' : 'Show transcript'}
          </button>
        </header>

        <div className="live-stage">
          <div className={orbClass} aria-hidden="true">
            <span className="live-orb-ambient" />
            <span className="live-orb-ring live-orb-ring-outer" />
            <span className="live-orb-ring live-orb-ring-inner" />
            <span className="live-orb-core">
              {visualState === 'muted' ? (
                <Icon name="micOff" size={30} />
              ) : (
                <span className="live-wave-bars">
                  <span />
                  <span />
                  <span />
                  <span />
                  <span />
                </span>
              )}
            </span>
          </div>

          <div className="live-status-block">
            <p className="live-status" role="status" aria-live="polite">
              {statusText}
            </p>
            <p className="live-hint">
              {visualState === 'muted'
                ? 'Unmute your microphone when you are ready to speak.'
                : 'Speak naturally in Tamil, English, or Tanglish. You can interrupt at any time.'}
            </p>
          </div>

          {error ? (
            <div className="live-error" role="alert">
              <p>{error}</p>
              <button type="button" className="btn live-retry-btn" onClick={beginSession}>
                Try again
              </button>
            </div>
          ) : null}
        </div>

        {showTranscript && (
          <div className="live-transcript" ref={transcriptRef} aria-label="Live transcript">
            {transcript.length === 0 ? (
              <p className="live-transcript-empty">
                Live captions will appear here as you and Swotify AI speak.
              </p>
            ) : (
              transcript.map((item) => (
                <div
                  key={item.id}
                  className={item.role === 'parent' ? 'live-line is-parent' : 'live-line is-assistant'}
                >
                  <span className="live-line-role">
                    {item.role === 'parent' ? 'You' : 'Swotify AI'}
                  </span>
                  <p>{item.text.trim()}</p>
                </div>
              ))
            )}
          </div>
        )}

        <footer className="live-controls">
          <button
            type="button"
            className={muted ? 'live-control-btn is-muted-btn' : 'live-control-btn'}
            disabled={!isActive}
            aria-pressed={muted}
            onClick={handleToggleMute}
          >
            <Icon name={muted ? 'micOff' : 'mic'} size={18} />
            <span>{muted ? 'Unmute' : 'Mute'}</span>
          </button>
          <button type="button" className="live-end-btn" onClick={handleEnd}>
            <Icon name="stop" size={16} />
            <span>End Conversation</span>
          </button>
        </footer>
      </div>
    </section>
  )
}
