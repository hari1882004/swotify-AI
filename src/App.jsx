import { useEffect, useRef, useState } from 'react'
import Sidebar from './components/Sidebar.jsx'
import StudentSelect from './components/StudentSelect.jsx'
import Conversation from './components/Conversation.jsx'
import LiveConversation from './components/LiveConversation.jsx'
import SwotifyAssistance from './components/SwotifyAssistance.jsx'
import Icon from './components/Icon.jsx'
import { students } from './data/students.js'
import {
  createStudentAssistance,
  loadAssistanceRecords,
  saveAssistanceRecords,
} from './lib/assistanceStorage.js'
import { applyAnswer, isOpeningOnlyThread, openingMessage } from './lib/conversation.js'
import { createThread, loadRecords, saveRecords, uid } from './lib/storage.js'
import { consumeSseBuffer } from './lib/sse.js'
import { stopSarvamPlayback } from './lib/tts.js'
import { stopActiveLiveSession } from './lib/liveClient.js'
import { stopActiveAssistanceLiveSession } from './lib/assistanceLiveClient.js'

export default function App() {
  const [view, setView] = useState('students')
  const [studentId, setStudentId] = useState(null)
  const [records, setRecords] = useState(() => loadRecords())
  const [assistanceRecords, setAssistanceRecords] = useState(() => loadAssistanceRecords())
  const [waiting, setWaiting] = useState(false)
  const sendingRef = useRef(false)
  const [liveReplyId, setLiveReplyId] = useState(null)
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    window.matchMedia('(min-width: 961px)').matches,
  )
  const [isCompact, setIsCompact] = useState(
    () => window.matchMedia('(max-width: 960px)').matches,
  )

  useEffect(() => {
    const media = window.matchMedia('(max-width: 960px)')
    const syncCompact = () => setIsCompact(media.matches)
    syncCompact()
    media.addEventListener('change', syncCompact)
    return () => media.removeEventListener('change', syncCompact)
  }, [])

  useEffect(() => {
    saveRecords(records)
  }, [records])

  useEffect(() => {
    saveAssistanceRecords(assistanceRecords)
  }, [assistanceRecords])

  useEffect(() => {
    const topbar = document.querySelector('.topbar')
    if (!topbar) return undefined
    const sync = () => {
      document.documentElement.style.setProperty('--topbar-height', `${topbar.offsetHeight}px`)
    }
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(topbar)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    setLiveReplyId(null)
    stopSarvamPlayback()
    stopActiveLiveSession()
    stopActiveAssistanceLiveSession()
  }, [studentId])

  const student = students.find((item) => item.id === studentId) || null
  const record = studentId ? records[studentId] : null
  const thread = record?.active || null
  const assistance = studentId ? assistanceRecords[studentId] || null : null
  const showConversation = view === 'conversation' && student && thread
  const showLive = view === 'live' && student && thread
  const showAssistance = view === 'assistance' && student && assistance

  function ensureThread(id) {
    setRecords((prev) => {
      if (prev[id]?.active) return prev
      const nextStudent = students.find((item) => item.id === id)
      return {
        ...prev,
        [id]: { active: createThread(nextStudent), saved: prev[id]?.saved || [] },
      }
    })
  }

  function closeSidebarOnSmallScreen() {
    if (window.matchMedia('(max-width: 960px)').matches) setSidebarOpen(false)
  }

  function ensureAssistance(id) {
    setAssistanceRecords((prev) => {
      if (prev[id]) return prev
      const nextStudent = students.find((item) => item.id === id)
      if (!nextStudent) return prev
      return {
        ...prev,
        [id]: createStudentAssistance(nextStudent),
      }
    })
  }

  function openAssistance(id) {
    const nextId = id || studentId
    if (!nextId) {
      setView('students')
      closeSidebarOnSmallScreen()
      return
    }
    setStudentId(nextId)
    ensureAssistance(nextId)
    setView('assistance')
    closeSidebarOnSmallScreen()
  }

  function updateCurrentAssistance(updater) {
    if (!student) return
    setAssistanceRecords((prev) => {
      const current = prev[student.id] || createStudentAssistance(student)
      const next = typeof updater === 'function' ? updater(current) : updater
      return { ...prev, [student.id]: next }
    })
  }

  function openConversation(id) {
    const nextId = id || studentId
    if (!nextId) {
      setView('students')
      closeSidebarOnSmallScreen()
      return
    }
    setStudentId(nextId)
    ensureThread(nextId)
    setView('conversation')
    closeSidebarOnSmallScreen()
  }

  async function sendMessage(text, options = {}) {
    if (!student || !thread || waiting || sendingRef.current) return
    sendingRef.current = true

    const preferredLanguage = options.preferredLanguage === 'ta' ? 'ta' : 'en'
    const answeredStep = thread.step
    const userMessage = { id: uid(), role: 'parent', text }
    const insights = applyAnswer(thread.insights, answeredStep, text)
    const nextStep = answeredStep >= 4 ? 4 : answeredStep + 1
    const activeId = student.id

    setRecords((prev) => {
      const current = prev[activeId]?.active
      if (!current || current.messages.some((message) => message.id === userMessage.id)) return prev
      return {
        ...prev,
        [activeId]: {
          ...prev[activeId],
          active: {
            ...current,
            messages: [...current.messages, userMessage],
            insights,
            step: nextStep,
          },
        },
      }
    })
    const history = [...thread.messages, userMessage].slice(-12).map((message) => ({
      role: message.role,
      text: message.text,
    }))
    setWaiting(true)

    const replyId = uid()
    let replyText = ''

    const saveReply = (nextText) => {
      setRecords((prev) => {
        const active = prev[activeId]?.active
        if (!active) return prev
        const exists = active.messages.some((message) => message.id === replyId)
        const messages = exists
          ? active.messages.map((message) => (message.id === replyId ? { ...message, text: nextText } : message))
          : [...active.messages, { id: replyId, role: 'assistant', text: nextText }]
        return {
          ...prev,
          [activeId]: {
            ...prev[activeId],
            active: { ...active, messages },
          },
        }
      })
    }

    try {
      const response = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: history,
          preferredLanguage,
          student: {
            id: student.id,
            name: student.name,
            firstName: student.firstName,
            grade: student.grade,
            section: student.section,
          },
        }),
      })

      if (!response.ok || !response.body) {
        const data = await response.json().catch(() => ({}))
        replyText = typeof data.error === 'string' && data.error.trim()
          ? data.error.trim()
          : 'The assistant could not reply. Please try again.'
        saveReply(replyText)
        return
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parsed = consumeSseBuffer(buffer)
        buffer = parsed.rest
        for (const item of parsed.events) {
          if (item.event === 'chunk' && typeof item.data?.text === 'string') {
            replyText += item.data.text
            setLiveReplyId(replyId)
            saveReply(replyText)
          } else if (item.event === 'error' && !replyText) {
            replyText = typeof item.data?.error === 'string'
              ? item.data.error
              : 'The assistant could not reply. Please try again.'
            saveReply(replyText)
          }
        }
      }
      if (!replyText) {
        replyText = 'The assistant could not reply. Please try again.'
        saveReply(replyText)
      }
    } catch {
      if (!replyText) {
        replyText = 'The assistant could not reply. Please try again.'
        saveReply(replyText)
      }
    } finally {
      sendingRef.current = false
      setWaiting(false)
    }
  }

  function startFresh() {
    if (!student || !thread || waiting) return
    const hasParentReply = thread.messages.some((message) => message.role === 'parent')
    const currentLanguage = thread.language === 'ta' ? 'ta' : 'en'
    setRecords((prev) => {
      const current = prev[student.id]
      const saved = hasParentReply
        ? [
            ...current.saved,
            {
              id: uid(),
              savedAt: new Date().toISOString(),
              messages: current.active.messages,
              insights: current.active.insights,
            },
          ]
        : current.saved
      return {
        ...prev,
        [student.id]: {
          saved,
          active: {
            ...createThread(student, currentLanguage),
            insights: current.active.insights,
          },
        },
      }
    })
  }

  function changeLanguage(language) {
    if (!student || !thread || waiting) return
    const nextLanguage = language === 'ta' ? 'ta' : 'en'
    setRecords((prev) => {
      const current = prev[student.id]?.active
      if (!current) return prev
      const messages = isOpeningOnlyThread(current.messages)
        ? [{ ...current.messages[0], text: openingMessage(student, nextLanguage) }]
        : current.messages
      if (current.language === nextLanguage && messages === current.messages) return prev
      return {
        ...prev,
        [student.id]: {
          ...prev[student.id],
          active: {
            ...current,
            language: nextLanguage,
            messages,
          },
        },
      }
    })
  }

  return (
    <div className={sidebarOpen ? 'app-shell is-sidebar-open' : 'app-shell'}>
      {sidebarOpen && (
        <button
          type="button"
          className="sidebar-backdrop"
          aria-label="Close menu"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <Sidebar
        open={sidebarOpen}
        inert={!sidebarOpen && isCompact}
        view={showAssistance ? 'assistance' : showConversation || showLive ? 'conversation' : 'students'}
        hasStudent={Boolean(studentId)}
        onToggle={() => setSidebarOpen((open) => !open)}
        onShowStudents={() => {
          stopActiveLiveSession()
          stopActiveAssistanceLiveSession()
          setView('students')
          closeSidebarOnSmallScreen()
        }}
        onShowConversation={() => {
          stopActiveLiveSession()
          stopActiveAssistanceLiveSession()
          openConversation()
        }}
        onShowAssistance={() => {
          stopActiveLiveSession()
          stopSarvamPlayback()
          openAssistance()
        }}
      />

      <div className={showConversation ? 'workspace is-chat' : 'workspace'}>
        <header className="topbar">
          <div className="topbar-start">
            {isCompact && !sidebarOpen && (
              <button
                type="button"
                className="menu-button topbar-menu-button"
                aria-label="Open menu"
                aria-expanded={false}
                aria-controls="app-sidebar"
                onClick={() => setSidebarOpen(true)}
              >
                <Icon name="menu" />
              </button>
            )}
            <span className="mobile-brand">Swotify</span>
            <div className="crumbs">
              <span>Parent Assistant</span>
              <span className="crumb-sep" aria-hidden="true">
                /
              </span>
              <span className="crumb-current">
                {showAssistance
                  ? `${student.name} · Swotify Assistance`
                  : showLive
                    ? `${student.name} · Live Voice`
                    : showConversation
                      ? student.name
                      : 'Choose a student'}
              </span>
            </div>
          </div>
          <div className="topbar-meta">
            <span className="preview-pill">Local preview</span>
            <span className="year">AY 2026–27</span>
          </div>
        </header>

        <main>
          {showAssistance ? (
            <SwotifyAssistance
              key={student.id}
              student={student}
              assistance={assistance}
              onUpdateAssistance={updateCurrentAssistance}
              onChangeStudent={() => {
                stopSarvamPlayback()
                setView('students')
              }}
            />
          ) : showLive ? (
            <LiveConversation
              key={student.id}
              student={student}
              observations={thread.insights}
              onEnd={() => setView('conversation')}
            />
          ) : showConversation ? (
            <Conversation
              student={student}
              thread={thread}
              replyLanguage={thread.language === 'ta' ? 'ta' : 'en'}
              waiting={waiting}
              onSend={sendMessage}
              liveReplyId={liveReplyId}
              onChangeStudent={() => {
                stopSarvamPlayback()
                setView('students')
              }}
              onStartFresh={startFresh}
              onChangeLanguage={changeLanguage}
              onStartLive={() => {
                stopSarvamPlayback()
                setView('live')
              }}
              savedConversations={record?.saved || []}
            />
          ) : (
            <StudentSelect
              students={students}
              records={records}
              selectedId={studentId}
              onSelect={setStudentId}
              onStart={() => openConversation(studentId)}
            />
          )}
        </main>
      </div>
    </div>
  )
}

