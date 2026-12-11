import { useEffect, useState } from 'react'
import {
  playMessageSpeech,
  stopSarvamPlayback,
  subscribePlayback,
} from '../lib/tts.js'

export default function MessagePlayButton({ messageId, text, replyLanguage = 'en', disabled = false }) {
  const [status, setStatus] = useState('idle')
  const [error, setError] = useState('')

  useEffect(() => {
    return subscribePlayback((event) => {
      if (event.messageId === messageId) {
        setStatus(event.status || 'idle')
        if (event.error) setError(event.error)
        else if (event.status === 'idle') setError('')
        return
      }
      setStatus((prev) => (prev === 'idle' ? prev : 'idle'))
    })
  }, [messageId])

  async function onClick() {
    if (disabled || !text?.trim() || status === 'loading') return
    setError('')
    try {
      if (status === 'playing' || status === 'paused') {
        stopSarvamPlayback()
        return
      }
      await playMessageSpeech(messageId, text, {
        language: replyLanguage === 'ta' ? 'ta' : 'en',
        forceRestart: true,
        toggleStop: false,
      })
    } catch (err) {
      setStatus('idle')
      setError(err.message || 'Could not play audio.')
    }
  }

  const label = status === 'loading' ? '…' : status === 'playing' || status === 'paused' ? '■' : '🔊'
  const className = [
    'message-play',
    'is-icon',
    status === 'loading' ? 'is-loading' : '',
    status === 'playing' || status === 'paused' ? 'is-playing' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className="message-play-wrap">
      <button
        type="button"
        className={className}
        onClick={onClick}
        disabled={disabled || !text?.trim() || status === 'loading'}
        aria-label={status === 'playing' || status === 'paused' ? 'Stop voice playback' : 'Play voice reply'}
        aria-busy={status === 'loading'}
        title={status === 'loading' ? 'Loading voice' : 'Play reply'}
      >
        {label}
      </button>
      {error ? <span className="message-play-error">{error}</span> : null}
    </div>
  )
}
