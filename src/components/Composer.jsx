import { useEffect, useRef, useState } from 'react'
import Icon from './Icon.jsx'

export default function Composer({ onSend, disabled, replyLanguage = 'en' }) {
  const [text, setText] = useState('')
  const [listening, setListening] = useState(false)
  const [voiceNote, setVoiceNote] = useState('')
  const [speechSupport, setSpeechSupport] = useState({ available: false })
  const recognitionRef = useRef(null)
  const baseTextRef = useRef('')
  const areaRef = useRef(null)

  useEffect(() => {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition
    setSpeechSupport({ available: Boolean(SpeechRecognition) })
    return () => recognitionRef.current?.abort()
  }, [])

  useEffect(() => {
    if (listening) stopListening()
  }, [replyLanguage])

  function stopListening() {
    recognitionRef.current?.stop()
    setListening(false)
  }

  function startListening() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SpeechRecognition) {
      setVoiceNote('Voice input is not available in this browser. You can type your reply.')
      return
    }

    const recognition = new SpeechRecognition()
    recognition.lang = replyLanguage === 'ta' ? 'ta-IN' : 'en-IN'
    recognition.interimResults = true
    recognition.continuous = false
    baseTextRef.current = text.trim()

    recognition.onresult = (event) => {
      let said = ''
      for (let index = 0; index < event.results.length; index += 1) {
        said += event.results[index][0].transcript
      }
      const spoken = said.trim()
      const base = baseTextRef.current
      setText(base ? `${base} ${spoken}` : spoken)
      if (replyLanguage === 'ta' && spoken && !/[\u0B80-\u0BFF]/.test(spoken)) {
        setVoiceNote(
          'Speech came back in Latin letters. Tamil recognition may be inaccurate in this browser. Please check the text before sending.',
        )
      }
    }

    recognition.onerror = (event) => {
      if (event.error === 'not-allowed') {
        setVoiceNote('Microphone permission was blocked. You can type your reply instead.')
      } else if (event.error === 'language-not-supported') {
        setVoiceNote('This browser does not support the selected speech language. Please type instead.')
      } else if (event.error !== 'aborted' && event.error !== 'no-speech') {
        setVoiceNote('Voice input stopped. You can try again or type your reply.')
      }
      setListening(false)
    }

    recognition.onend = () => setListening(false)
    recognitionRef.current = recognition
    setVoiceNote(
      replyLanguage === 'ta'
        ? 'Listening… speak in Tamil if your browser supports it, then check the text before sending.'
        : 'Listening… speak, then check the text before you send it.',
    )
    setListening(true)
    try {
      recognition.start()
    } catch {
      setListening(false)
      setVoiceNote('Could not start voice input. You can type your reply instead.')
    }
  }

  function toggleListening() {
    if (listening) {
      stopListening()
      setVoiceNote('Recording stopped. You can edit the text, then send it.')
      return
    }
    startListening()
  }

  function handleSend() {
    const value = text.trim()
    if (!value || disabled) return
    if (listening) stopListening()
    onSend(value)
    setText('')
    baseTextRef.current = ''
    setVoiceNote('')
    areaRef.current?.focus()
  }

  function handleKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      handleSend()
    }
  }

  return (
    <div className="composer">
      <div className="composer-top">
        <span>Your reply</span>
      </div>

      <div className="composer-row">
        <label className="sr-only" htmlFor="reply-box">
          Type a reply
        </label>
        <textarea
          id="reply-box"
          ref={areaRef}
          rows={2}
          value={text}
          placeholder="Type what you would like to share…"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <button
          type="button"
          className={listening ? 'btn btn-icon is-listening' : 'btn btn-icon'}
          aria-pressed={listening}
          aria-label={listening ? 'Stop voice input' : 'Start voice input'}
          onClick={toggleListening}
        >
          <Icon name={listening ? 'stop' : 'mic'} />
        </button>
        <button
          type="button"
          className="btn btn-primary btn-send"
          disabled={disabled || text.trim().length === 0}
          onClick={handleSend}
        >
          <span>Send</span>
          <Icon name="send" size={18} />
        </button>
      </div>

      <p className="voice-note" role="status">
        {voiceNote
          || (speechSupport.available
            ? 'Press Enter to send. Shift + Enter adds a new line.'
            : 'Voice input is not available in this browser. Press Enter to send.')}
      </p>
    </div>
  )
}
