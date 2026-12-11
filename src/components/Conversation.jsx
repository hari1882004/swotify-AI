import { useEffect, useRef, useState } from 'react'
import Composer from './Composer.jsx'
import Icon from './Icon.jsx'
import MessagePlayButton from './MessagePlayButton.jsx'
import StudentInfoPanel from './StudentInfoPanel.jsx'
import VoiceControls from './VoiceControls.jsx'

const LANGUAGE_OPTIONS = [
  { id: 'en', label: 'English' },
  { id: 'ta', label: 'Tamil' },
]

export default function Conversation({
  student,
  thread,
  replyLanguage = 'en',
  waiting,
  liveReplyId,
  savedConversations,
  onSend,
  onChangeStudent,
  onStartFresh,
  onChangeLanguage,
  onStartLive,
}) {
  const [confirmingFresh, setConfirmingFresh] = useState(false)
  const listRef = useRef(null)
  const liveReply = thread.messages.find((message) => message.id === liveReplyId)
  const latestAssistant = [...thread.messages].reverse().find((message) => message.role === 'assistant')

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    list.scrollTop = list.scrollHeight
  }, [thread.messages, waiting, student.id])

  function confirmFresh() {
    setConfirmingFresh(false)
    onStartFresh()
  }

  function handleSend(text) {
    onSend(text, { preferredLanguage: replyLanguage })
  }

  function handleLanguageChange(nextLanguage) {
    onChangeLanguage?.(nextLanguage)
  }

  return (
    <div className="conversation-layout is-whatsapp">
      <section className="chat-card" aria-label="Speak with AI">
        <div className="chat-language-bar" role="group" aria-label="Language">
          <div className="chat-language-group">
            <span className="chat-language-label">Language</span>
            <div className="lang-switch" role="radiogroup" aria-label="Conversation language">
              {LANGUAGE_OPTIONS.map((language) => (
                <button
                  key={language.id}
                  type="button"
                  role="radio"
                  aria-checked={replyLanguage === language.id}
                  className={replyLanguage === language.id ? 'lang-btn is-active' : 'lang-btn'}
                  onClick={() => handleLanguageChange(language.id)}
                >
                  {language.label}
                </button>
              ))}
            </div>
          </div>
          <button
            type="button"
            className="btn live-launch-btn"
            disabled={waiting}
            onClick={() => onStartLive?.()}
          >
            <span className="live-launch-dot" aria-hidden="true" />
            <Icon name="wave" size={16} />
            <span>Start Live Conversation</span>
          </button>
        </div>

        <header className="chat-header">
          <div className="chat-header-main">
            <div className="chat-links">
              <button type="button" className="text-button" onClick={onChangeStudent}>
                Change student
              </button>
              <button
                type="button"
                className="text-button"
                disabled={waiting}
                onClick={() => setConfirmingFresh(true)}
              >
                Start fresh
              </button>
            </div>
            <h1>{student.name}</h1>
            <p>
              Class {student.grade} — {student.section}
            </p>
          </div>
          <VoiceControls
            messageId={liveReplyId || latestAssistant?.id || ''}
            text={(liveReplyId ? liveReply?.text : latestAssistant?.text) || ''}
            streamDone={!waiting}
            replyLanguage={replyLanguage}
          />
        </header>

        <p className="guided-note">Your answers are saved on this device.</p>

        {confirmingFresh && (
          <div className="fresh-confirm" role="group" aria-label="Start a fresh conversation">
            <p>
              Start a new conversation for {student.firstName}? Notes already collected stay saved.
            </p>
            <div className="fresh-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setConfirmingFresh(false)}>
                Keep this conversation
              </button>
              <button type="button" className="btn btn-primary" onClick={confirmFresh}>
                Start fresh
              </button>
            </div>
          </div>
        )}

        <div className="messages" ref={listRef} aria-live="polite">
          {thread.messages.map((message) => (
            <article
              key={message.id}
              className={message.role === 'parent' ? 'message is-parent' : 'message is-assistant'}
            >
              <div className="bubble">{message.text}</div>
              {message.role === 'assistant' && (
                <MessagePlayButton
                  messageId={message.id}
                  text={message.text}
                  replyLanguage={replyLanguage}
                  disabled={waiting && message.id === liveReplyId}
                />
              )}
            </article>
          ))}
          {waiting && thread.messages.at(-1)?.role !== 'assistant' && (
            <article className="message is-assistant">
              <div className="bubble typing" aria-label="Swotify is replying">
                <span />
                <span />
                <span />
              </div>
            </article>
          )}
        </div>

        <Composer onSend={handleSend} disabled={waiting || confirmingFresh} replyLanguage={replyLanguage} />
      </section>

      <StudentInfoPanel
        student={student}
        insights={thread.insights}
        savedConversations={savedConversations}
      />
    </div>
  )
}
