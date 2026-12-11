import { useEffect, useRef, useState } from 'react'
import {
  autoSpeakCompletedReply,
  getPlaybackState,
  getVoiceGender,
  isVoiceEnabled,
  pauseSarvamPlayback,
  resumeSarvamPlayback,
  setVoiceEnabled,
  setVoiceGender,
  stopSarvamPlayback,
  subscribePlayback,
} from '../lib/tts.js'

export default function VoiceControls({ messageId, text, streamDone, replyLanguage = 'en' }) {
  const [enabled, setEnabled] = useState(() => isVoiceEnabled())
  const [gender, setGender] = useState(() => getVoiceGender())
  const [status, setStatus] = useState(() => getPlaybackState().status)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [error, setError] = useState('')
  const autoTargetRef = useRef('')

  useEffect(() => {
    return subscribePlayback((event) => {
      setEnabled(event.enabled)
      setGender(event.gender)
      setStatus(event.status)
      if (event.error) setError(event.error)
      else if (!event.error) setError('')
    })
  }, [])

  useEffect(() => {
    if (!enabled || !streamDone || !messageId || !text?.trim()) return
    const key = `${messageId}:${text.length}:${replyLanguage}`
    if (autoTargetRef.current === key) return
    autoTargetRef.current = key
    let cancelled = false
    ;(async () => {
      const language = replyLanguage === 'ta' ? 'ta' : 'en'
      const result = await autoSpeakCompletedReply(messageId, text, { language })
      if (cancelled) return
      if (result?.action === 'failed' && result.error) setError(result.error)
    })()
    return () => {
      cancelled = true
    }
  }, [enabled, streamDone, messageId, text, replyLanguage])

  useEffect(() => {
    if (!messageId) autoTargetRef.current = ''
  }, [messageId])

  return (
    <div
      className={status === 'playing' || status === 'loading' ? 'voice-controls is-speaking' : 'voice-controls'}
      aria-label="Voice settings"
    >
      <button
        type="button"
        className={enabled ? 'voice-toggle is-on' : 'voice-toggle'}
        aria-pressed={enabled}
        onClick={() => {
          const next = !enabled
          setVoiceEnabled(next)
          setEnabled(next)
          if (!next) {
            stopSarvamPlayback()
            setError('')
          }
        }}
      >
        {enabled ? 'Voice on' : 'Voice off'}
      </button>

      <button
        type="button"
        className="text-button voice-settings-toggle"
        aria-expanded={settingsOpen}
        onClick={() => setSettingsOpen((value) => !value)}
      >
        Settings
      </button>

      {status === 'loading' && <span className="speaking-flag">Loading voice…</span>}
      {status === 'playing' && (
        <>
          <span className="speaking-flag">Speaking</span>
          <button type="button" className="text-button" onClick={() => pauseSarvamPlayback()}>
            Pause
          </button>
          <button type="button" className="text-button" onClick={() => stopSarvamPlayback()}>
            Stop
          </button>
        </>
      )}
      {status === 'paused' && (
        <>
          <span className="speaking-flag is-paused">Paused</span>
          <button
            type="button"
            className="text-button"
            onClick={() => resumeSarvamPlayback().catch((err) => setError(err.message || 'Could not resume audio.'))}
          >
            Resume
          </button>
          <button type="button" className="text-button" onClick={() => stopSarvamPlayback()}>
            Stop
          </button>
        </>
      )}

      {settingsOpen && (
        <div className="voice-settings" role="group" aria-label="Voice preferences">
          <p className="voice-limit">
            Gender mainly affects English Sarvam voices. Tamil uses the narration speaker.
          </p>
          <div className="voice-gender" role="radiogroup" aria-label="Voice gender">
            {['female', 'male'].map((choice) => (
              <button
                key={choice}
                type="button"
                role="radio"
                aria-checked={gender === choice}
                className={gender === choice ? 'lang-btn is-active' : 'lang-btn'}
                onClick={() => {
                  setVoiceGender(choice)
                  setGender(choice)
                }}
              >
                {choice === 'female' ? 'Female' : 'Male'}
              </button>
            ))}
          </div>
        </div>
      )}

      {error ? <p className="voice-limit">{error}</p> : null}
    </div>
  )
}
