import { useEffect, useRef, useState } from 'react'
import Composer from './Composer.jsx'
import GrowthProfilePanel from './GrowthProfilePanel.jsx'
import Icon from './Icon.jsx'
import MessagePlayButton from './MessagePlayButton.jsx'
import {
  assistanceOpeningMessage,
  buildObservationRecord,
  getAssistanceQuestions,
  getInterviewTopics,
  isMeaningfulObservation,
} from '../data/assistanceQuestions.js'
import {
  buildClientDedupeKey,
  createOrResumeConversationApi,
  flushPendingObservations,
  generateGrowthProfileApi,
  getPendingObservationCount,
  loadStudentAssistanceBundle,
  migrateLegacyLocalRecordsApi,
  saveObservationApi,
  updateConversationApi,
} from '../lib/assistanceApi.js'
import {
  startAssistanceLiveSession,
  stopActiveAssistanceLiveSession,
} from '../lib/assistanceLiveClient.js'
import {
  createRoleState,
  getLegacyLocalRecordsForPerspective,
  isAssistanceOpeningOnly,
  readMigrationStatus,
  recordMigrationStatus,
} from '../lib/assistanceStorage.js'
import { consumeSseBuffer } from '../lib/sse.js'
import { uid } from '../lib/storage.js'

const ROLE_OPTIONS = [
  { id: 'parent', label: 'Parent' },
  { id: 'teacher', label: 'Teacher' },
]

const LANGUAGE_OPTIONS = [
  { id: 'en', label: 'English' },
  { id: 'ta', label: 'Tamil' },
]

const LIVE_STATE_LABELS = {
  idle: 'Ready to start voice interview',
  requesting_mic: 'Requesting microphone permission…',
  connecting: 'Connecting to Swotify Assistance…',
  listening: 'Listening…',
  thinking: 'Thinking…',
  speaking: 'Swotify AI is speaking',
  ended: 'Interview paused — observations saved',
  error: 'Voice connection issue',
}

export default function SwotifyAssistance({
  student,
  assistance,
  onUpdateAssistance,
  onChangeStudent,
}) {
  const [liveStatus, setLiveStatus] = useState('idle')
  const [muted, setMuted] = useState(false)
  const [liveError, setLiveError] = useState('')
  const [showTextFallback, setShowTextFallback] = useState(false)
  const [waitingText, setWaitingText] = useState(false)
  const [liveReplyId, setLiveReplyId] = useState(null)
  const [generatingProfile, setGeneratingProfile] = useState(false)
  const [profileError, setProfileError] = useState('')

  // Phase 2 backend persistence state
  const [syncState, setSyncState] = useState('loading') // 'loading' | 'saving' | 'saved' | 'error'
  const [syncMessage, setSyncMessage] = useState('')
  const [pendingCount, setPendingCount] = useState(0)
  const [migrationNote, setMigrationNote] = useState('')

  const liveSessionRef = useRef(null)
  const liveAbortRef = useRef(null)
  const sendingTextRef = useRef(false)
  const backendConvIdRef = useRef(null)
  const latestMessagesRef = useRef([])
  const latestIndicesRef = useRef({ questionIndex: 0, topicIndex: 0 })
  const listRef = useRef(null)

  const activeRole = assistance.activeRole === 'teacher' ? 'teacher' : 'parent'
  const roleState = assistance[activeRole]
  const replyLanguage = roleState.language === 'ta' ? 'ta' : 'en'
  const topics = getInterviewTopics(activeRole)
  const questions = getAssistanceQuestions(activeRole)
  const capturedCount = roleState.capturedAnswers.length
  const topicIndex = Math.min(roleState.topicIndex ?? Math.floor(capturedCount / 2), topics.length - 1)
  const currentTopic = topics[topicIndex] || topics[0]
  const conversationId = roleState.backendConversationId || roleState.conversationId || `${student.id}-${activeRole}`

  backendConvIdRef.current = roleState.backendConversationId || null
  latestMessagesRef.current = roleState.messages || []
  latestIndicesRef.current = {
    questionIndex: roleState.questionIndex || 0,
    topicIndex,
  }

  const isLiveActive =
    liveStatus === 'listening'
    || liveStatus === 'thinking'
    || liveStatus === 'speaking'
  const isLiveConnecting =
    liveStatus === 'requesting_mic'
    || liveStatus === 'connecting'
  const isVoiceBusy = isLiveActive || isLiveConnecting

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    list.scrollTop = list.scrollHeight
  }, [roleState.messages, waitingText, student.id, activeRole])

  // Load persisted backend state + safe non-destructive localStorage migration on student/role switch
  useEffect(() => {
    const controller = new AbortController()
    const roleSnapshot = activeRole
    const studentIdSnapshot = student.id
    let active = true

    async function hydrateFromBackend() {
      setSyncState('loading')
      setSyncMessage('Loading saved interview…')
      setMigrationNote('')

      try {
        // 1. Flush any locally queued offline observations first
        await flushPendingObservations({ studentId: studentIdSnapshot, perspective: roleSnapshot })

        // 2. Non-destructively migrate legacy swotify.assistance.v1 entries for this authorized slice
        const migrationKey = `${studentIdSnapshot}:${roleSnapshot}`
        const migrationHistory = readMigrationStatus()
        const legacySlice = getLegacyLocalRecordsForPerspective(studentIdSnapshot, roleSnapshot)
        if (legacySlice && !migrationHistory[migrationKey]) {
          try {
            const migResult = await migrateLegacyLocalRecordsApi({
              perspective: roleSnapshot,
              records: legacySlice,
            })
            recordMigrationStatus(migrationKey, {
              importedCount: migResult.importedCount || 0,
              skippedDuplicates: migResult.skippedDuplicates || 0,
              rejectedCount: migResult.rejected?.length || 0,
              errorCount: migResult.errors?.length || 0,
            })
            if (active && (migResult.importedCount > 0 || migResult.rejected?.length > 0 || migResult.errors?.length > 0)) {
              const parts = []
              if (migResult.importedCount > 0) {
                parts.push(`Imported ${migResult.importedCount} previous browser observation${migResult.importedCount === 1 ? '' : 's'} into secure storage.`)
              }
              if (migResult.rejected?.length > 0) {
                parts.push(`${migResult.rejected.length} unauthorized record(s) skipped.`)
              }
              if (migResult.errors?.length > 0) {
                parts.push(`${migResult.errors.length} malformed item(s) skipped.`)
              }
              setMigrationNote(parts.join(' '))
            }
          } catch (migErr) {
            if (active) {
              setMigrationNote(`Could not import earlier browser notes yet: ${migErr?.message || 'retry later'}`)
            }
          }
        }

        // 3. Load authoritative backend conversations, observations, counts, and profile versions
        const bundle = await loadStudentAssistanceBundle({
          studentId: studentIdSnapshot,
          perspective: roleSnapshot,
          signal: controller.signal,
        })
        if (!active || controller.signal.aborted) return

        onUpdateAssistance((prev) => {
          const current = prev[roleSnapshot]
          const backendConv = bundle.conversation
          const persistedObs = bundle.observations || []
          const restoredLang = backendConv?.language === 'ta' ? 'ta' : backendConv?.language === 'en' ? 'en' : current.language
          const restoredMessages =
            backendConv?.messages && backendConv.messages.length > 0
              ? backendConv.messages
              : current.messages && current.messages.length > 0
                ? current.messages
                : [{ id: uid(), role: 'assistant', text: assistanceOpeningMessage(student, roleSnapshot, restoredLang) }]

          return {
            ...prev,
            profile: bundle.latestProfile || null,
            profileVersions: bundle.profiles || [],
            observationCounts: bundle.counts || { parent: 0, teacher: 0 },
            [roleSnapshot]: {
              ...current,
              backendConversationId: backendConv?.id || null,
              conversationId: backendConv?.id || current.conversationId,
              language: restoredLang,
              questionIndex: backendConv ? backendConv.questionIndex : persistedObs.length,
              topicIndex: backendConv
                ? backendConv.topicIndex
                : Math.min(Math.floor(persistedObs.length / 2), getInterviewTopics(roleSnapshot).length - 1),
              capturedAnswers: persistedObs,
              messages: restoredMessages,
            },
          }
        })

        const remaining = getPendingObservationCount(studentIdSnapshot, roleSnapshot)
        setPendingCount(remaining)
        setSyncState('saved')
        setSyncMessage(
          bundle.conversation
            ? 'Saved interview restored'
            : 'Connected to secure storage',
        )
      } catch (err) {
        if (!active || controller.signal.aborted) return
        setPendingCount(getPendingObservationCount(studentIdSnapshot, roleSnapshot))
        setSyncState('error')
        setSyncMessage(err?.message || 'Could not reach backend storage — working offline.')
      }
    }

    hydrateFromBackend()
    return () => {
      active = false
      controller.abort()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [student.id, activeRole])

  function tearDownLiveInterview({ markEnded = false, pauseBackend = false } = {}) {
    if (liveAbortRef.current) {
      liveAbortRef.current.abort()
      liveAbortRef.current = null
    }
    if (liveSessionRef.current) {
      liveSessionRef.current.end()
      liveSessionRef.current = null
    }
    stopActiveAssistanceLiveSession()
    setMuted(false)

    if (pauseBackend && backendConvIdRef.current) {
      const convId = backendConvIdRef.current
      const roleSnapshot = activeRole
      const snapshotMessages = latestMessagesRef.current
      const { questionIndex: qIdx, topicIndex: tIdx } = latestIndicesRef.current
      updateConversationApi(convId, roleSnapshot, {
        status: 'paused',
        questionIndex: qIdx,
        topicIndex: tIdx,
        messages: snapshotMessages,
      }).catch(() => {
        // Non-fatal: observations are already saved individually after each turn
      })
    }

    if (markEnded) {
      setLiveStatus('ended')
    } else {
      setLiveStatus('idle')
    }
  }

  // Clean up on unmount or when student / perspective changes
  useEffect(() => {
    return () => {
      tearDownLiveInterview({ pauseBackend: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [student.id, activeRole])

  async function persistObservationToBackend(roleForCapture, obs, nextQuestionIndex, nextTopicIndex) {
    setSyncState('saving')
    setSyncMessage('Saving observation…')
    try {
      const saved = await saveObservationApi({
        studentId: student.id,
        perspective: roleForCapture,
        conversationId: backendConvIdRef.current,
        observation: obs,
        language: replyLanguage,
        openingMessages: latestMessagesRef.current,
        questionIndex: nextQuestionIndex,
        topicIndex: nextTopicIndex,
      })

      if (saved.skippedInFlight) return

      if (saved.conversationId) {
        backendConvIdRef.current = saved.conversationId
      }

      onUpdateAssistance((prev) => {
        const current = prev[roleForCapture]
        const prevCounts = prev.observationCounts || { parent: 0, teacher: 0 }
        const replacedAnswers = saved.observation
          ? current.capturedAnswers.map((item) =>
              item.clientDedupeKey === obs.clientDedupeKey ? { ...saved.observation, clientDedupeKey: obs.clientDedupeKey } : item,
            )
          : current.capturedAnswers
        const nextRoleCount = saved.duplicate ? prevCounts[roleForCapture] : (prevCounts[roleForCapture] || 0) + 1
        return {
          ...prev,
          observationCounts: {
            ...prevCounts,
            [roleForCapture]: Math.max(nextRoleCount, replacedAnswers.length),
          },
          [roleForCapture]: {
            ...current,
            backendConversationId: saved.conversationId || current.backendConversationId,
            conversationId: saved.conversationId || current.conversationId,
            capturedAnswers: replacedAnswers,
          },
        }
      })

      setPendingCount(getPendingObservationCount(student.id, roleForCapture))
      setSyncState('saved')
      setSyncMessage('Observation saved')
    } catch (err) {
      setPendingCount(getPendingObservationCount(student.id, roleForCapture))
      setSyncState('error')
      setSyncMessage(err?.message || 'Saved locally — will retry sync when reconnected.')
    }
  }

  function recordObservation(roleForCapture, rawText) {
    const cleaned = String(rawText || '').trim()
    if (!isMeaningfulObservation(cleaned)) return

    const roleTopics = getInterviewTopics(roleForCapture)
    const roleQuestions = getAssistanceQuestions(roleForCapture)
    const currentSnapshot = assistance[roleForCapture]
    const qIdx = Math.min(currentSnapshot.questionIndex || 0, roleQuestions.length - 1)
    const tIdx = Math.min(
      currentSnapshot.topicIndex ?? Math.floor((currentSnapshot.capturedAnswers?.length || 0) / 2),
      roleTopics.length - 1,
    )
    const activeTopic = roleTopics[tIdx] || roleTopics[0]
    const activeQuestion = roleQuestions[qIdx]
    const timestamp = new Date().toISOString()
    const convForKey = backendConvIdRef.current || currentSnapshot.conversationId || `${student.id}-${roleForCapture}`
    const clientDedupeKey = buildClientDedupeKey(student.id, roleForCapture, cleaned, convForKey)

    const obs = {
      ...buildObservationRecord({
        studentId: student.id,
        perspective: roleForCapture,
        conversationId: backendConvIdRef.current || currentSnapshot.conversationId || `${student.id}-${roleForCapture}`,
        topic: activeTopic,
        questionId: activeQuestion?.id || activeTopic.id,
        questionTitle: activeQuestion?.title || activeTopic.title,
        originalResponse: cleaned,
        timestamp,
      }),
      clientDedupeKey,
    }

    let nextQuestionIndex = Math.min((currentSnapshot.questionIndex || 0) + 1, roleQuestions.length)
    let nextTopicIndex = Math.min(
      Math.floor(((currentSnapshot.capturedAnswers?.length || 0) + 1) / 2),
      roleTopics.length - 1,
    )

    onUpdateAssistance((prev) => {
      const current = prev[roleForCapture]
      const alreadyExists = (current.capturedAnswers || []).some(
        (item) => item.clientDedupeKey && item.clientDedupeKey === clientDedupeKey,
      )
      if (alreadyExists) return prev
      const nextAnswers = [...(current.capturedAnswers || []), obs]
      nextQuestionIndex = Math.min((current.questionIndex || 0) + 1, roleQuestions.length)
      nextTopicIndex = Math.min(Math.floor(nextAnswers.length / 2), roleTopics.length - 1)
      return {
        ...prev,
        [roleForCapture]: {
          ...current,
          questionIndex: nextQuestionIndex,
          topicIndex: nextTopicIndex,
          capturedAnswers: nextAnswers,
        },
      }
    })

    persistObservationToBackend(roleForCapture, obs, nextQuestionIndex, nextTopicIndex)
  }

  function appendLiveTranscript(roleForCapture, speakerRole, chunkText) {
    if (!chunkText) return
    onUpdateAssistance((prev) => {
      const current = prev[roleForCapture]
      const msgs = current.messages || []
      const last = msgs[msgs.length - 1]
      const nextMsgs = last && last.role === speakerRole && last.fromLive
        ? [...msgs.slice(0, -1), { ...last, text: `${last.text}${chunkText}` }]
        : [...msgs, { id: uid(), role: speakerRole, text: chunkText, fromLive: true }]
      return {
        ...prev,
        [roleForCapture]: {
          ...current,
          messages: nextMsgs,
        },
      }
    })
  }

  async function handleStartLiveInterview() {
    tearDownLiveInterview()
    const controller = new AbortController()
    liveAbortRef.current = controller
    const roleSnapshot = activeRole

    setLiveError('')
    setMuted(false)
    setLiveStatus('requesting_mic')

    // Ensure a persisted backend conversation exists (or safely resumes unfinished one)
    if (!backendConvIdRef.current) {
      createOrResumeConversationApi({
        studentId: student.id,
        perspective: roleSnapshot,
        language: replyLanguage,
        resumeIfUnfinished: true,
        openingMessages: roleState.messages,
      })
        .then((res) => {
          if (res?.conversation?.id) {
            backendConvIdRef.current = res.conversation.id
            onUpdateAssistance((prev) => ({
              ...prev,
              [roleSnapshot]: {
                ...prev[roleSnapshot],
                backendConversationId: res.conversation.id,
                conversationId: res.conversation.id,
              },
            }))
          }
        })
        .catch(() => {
          // Will create on first observation save if backend was momentarily unreachable
        })
    } else {
      updateConversationApi(backendConvIdRef.current, roleSnapshot, { status: 'active' }).catch(() => {})
    }

    try {
      const session = await startAssistanceLiveSession({
        role: roleSnapshot,
        student,
        preferredLanguage: replyLanguage,
        existingObservations: roleState.capturedAnswers,
        signal: controller.signal,
        onStateChange: (next) => {
          if (controller.signal.aborted) return
          setLiveStatus(next)
        },
        onTranscript: (entry) => {
          if (controller.signal.aborted || !entry?.text) return
          appendLiveTranscript(roleSnapshot, entry.role === 'user' ? 'user' : 'assistant', entry.text)
        },
        onUserTurnComplete: (spokenText) => {
          if (controller.signal.aborted) return
          recordObservation(roleSnapshot, spokenText)
        },
        onError: (msg) => {
          if (controller.signal.aborted) return
          setLiveError(msg)
        },
      })

      if (controller.signal.aborted || session?.cancelled) {
        session?.end?.()
        return
      }
      liveSessionRef.current = session
    } catch (err) {
      if (controller.signal.aborted) return
      setLiveError(err?.message || 'Could not start the Live Voice Interview.')
      setLiveStatus('error')
      setShowTextFallback(true)
    }
  }

  function handleEndLiveInterview() {
    tearDownLiveInterview({ markEnded: true, pauseBackend: true })
  }

  function handleToggleMute() {
    if (!liveSessionRef.current) return
    const next = !muted
    liveSessionRef.current.setMuted(next)
    setMuted(next)
  }

  function handleRoleChange(nextRole) {
    if (waitingText || nextRole === activeRole) return
    tearDownLiveInterview({ pauseBackend: true })
    setLiveError('')
    setLiveReplyId(null)
    onUpdateAssistance((prev) => ({
      ...prev,
      activeRole: nextRole,
    }))
  }

  function handleLanguageChange(nextLanguage) {
    if (waitingText || isVoiceBusy) return
    const lang = nextLanguage === 'ta' ? 'ta' : 'en'
    if (backendConvIdRef.current) {
      updateConversationApi(backendConvIdRef.current, activeRole, { language: lang }).catch(() => {})
    }
    onUpdateAssistance((prev) => {
      const current = prev[activeRole]
      const messages = isAssistanceOpeningOnly(current.messages)
        ? [{ ...current.messages[0], text: assistanceOpeningMessage(student, activeRole, lang) }]
        : current.messages
      return {
        ...prev,
        [activeRole]: {
          ...current,
          language: lang,
          messages,
        },
      }
    })
  }

  async function handleResetRole() {
    if (waitingText) return
    tearDownLiveInterview()
    setLiveError('')
    setLiveReplyId(null)

    const prevConvId = backendConvIdRef.current
    const roleSnapshot = activeRole
    const freshRole = createRoleState(student, roleSnapshot, replyLanguage)

    try {
      if (prevConvId) {
        await updateConversationApi(prevConvId, roleSnapshot, { status: 'completed' })
      }
      const created = await createOrResumeConversationApi({
        studentId: student.id,
        perspective: roleSnapshot,
        language: replyLanguage,
        resumeIfUnfinished: false,
        openingMessages: freshRole.messages,
      })
      const newConvId = created?.conversation?.id || null
      backendConvIdRef.current = newConvId
      onUpdateAssistance((prev) => ({
        ...prev,
        [roleSnapshot]: {
          ...freshRole,
          backendConversationId: newConvId,
          conversationId: newConvId || freshRole.conversationId,
          // Keep previously captured observations visible & preserved in SQLite
          capturedAnswers: prev[roleSnapshot]?.capturedAnswers || [],
        },
      }))
      setSyncState('saved')
      setSyncMessage('Started new interview session (earlier observations preserved)')
    } catch (err) {
      setSyncState('error')
      setSyncMessage(err?.message || 'Could not start a new backend session.')
    }
  }

  async function handleRetrySync() {
    setSyncState('saving')
    setSyncMessage('Retrying sync…')
    try {
      const { flushed, remaining } = await flushPendingObservations({
        studentId: student.id,
        perspective: activeRole,
      })
      setPendingCount(remaining)
      if (remaining === 0) {
        setSyncState('saved')
        setSyncMessage(flushed > 0 ? `Synced ${flushed} queued observation(s)` : 'All observations synced')
      } else {
        setSyncState('error')
        setSyncMessage(`${remaining} observation(s) still waiting to sync`)
      }
    } catch (err) {
      setSyncState('error')
      setSyncMessage(err?.message || 'Sync retry failed.')
    }
  }

  async function handleTextFallbackSend(text) {
    const cleaned = String(text || '').trim()
    if (!cleaned || waitingText || sendingTextRef.current) return

    // If a Live Voice Interview is active, route text directly into the active Live session!
    if (isLiveActive && liveSessionRef.current) {
      const sent = liveSessionRef.current.sendTextFallback(cleaned)
      if (sent) {
        onUpdateAssistance((prev) => {
          const current = prev[activeRole]
          return {
            ...prev,
            [activeRole]: {
              ...current,
              messages: [...current.messages, { id: uid(), role: 'user', text: cleaned }],
            },
          }
        })
        recordObservation(activeRole, cleaned)
        return
      }
    }

    // Otherwise use the SSE text-chat fallback
    sendingTextRef.current = true
    const userMessage = { id: uid(), role: 'user', text: cleaned }
    const nextIndex = Math.min((roleState.questionIndex || 0) + 1, questions.length)

    onUpdateAssistance((prev) => {
      const current = prev[activeRole]
      return {
        ...prev,
        [activeRole]: {
          ...current,
          messages: [...current.messages, userMessage],
        },
      }
    })
    recordObservation(activeRole, cleaned)

    const history = [...roleState.messages, userMessage].slice(-16).map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      text: m.text,
    }))

    setWaitingText(true)
    const replyId = uid()
    let replyText = ''

    const saveReply = (nextText) => {
      onUpdateAssistance((prev) => {
        const current = prev[activeRole]
        const exists = current.messages.some((m) => m.id === replyId)
        const messages = exists
          ? current.messages.map((m) => (m.id === replyId ? { ...m, text: nextText } : m))
          : [...current.messages, { id: replyId, role: 'assistant', text: nextText }]
        return {
          ...prev,
          [activeRole]: { ...current, messages },
        }
      })
    }

    try {
      const response = await fetch('/api/assistance/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role: activeRole,
          preferredLanguage: replyLanguage,
          questionIndex: nextIndex,
          messages: history,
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
        saveReply(data.error || 'Swotify Assistance could not reply. Please try again.')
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
            replyText = item.data?.error || 'Swotify Assistance could not reply. Please try again.'
            saveReply(replyText)
          }
        }
      }
      if (!replyText) saveReply('Swotify Assistance could not reply. Please try again.')
    } catch {
      if (!replyText) saveReply('Swotify Assistance could not reply. Please try again.')
    } finally {
      sendingTextRef.current = false
      setWaitingText(false)
      if (backendConvIdRef.current) {
        updateConversationApi(backendConvIdRef.current, activeRole, {
          messages: latestMessagesRef.current,
          questionIndex: nextIndex,
        }).catch(() => {})
      }
    }
  }

  async function handleGenerateProfile() {
    if (generatingProfile) return
    setGeneratingProfile(true)
    setProfileError('')
    try {
      // Flush any pending observations before synthesizing so nothing is missed
      if (pendingCount > 0) {
        await flushPendingObservations({ studentId: student.id, perspective: activeRole })
        setPendingCount(getPendingObservationCount(student.id, activeRole))
      }

      const result = await generateGrowthProfileApi({
        studentId: student.id,
        perspective: activeRole,
      })

      onUpdateAssistance((prev) => {
        const existingVersions = Array.isArray(prev.profileVersions) ? prev.profileVersions : []
        const nextVersions = [
          result.profile,
          ...existingVersions.filter((item) => item.version !== result.profile.version),
        ]
        return {
          ...prev,
          profile: result.profile,
          profileVersions: nextVersions,
          observationCounts: result.counts || prev.observationCounts,
        }
      })
      setSyncState('saved')
      setSyncMessage(`Saved Growth DNA Profile v${result.profile.version}`)
    } catch (err) {
      setProfileError(err?.message || 'Could not generate the 360° Growth Profile.')
    } finally {
      setGeneratingProfile(false)
    }
  }

  const visualState = muted && isLiveActive ? 'muted' : liveStatus
  const orbClass = [
    'live-orb',
    'assistance-orb',
    visualState === 'listening' ? 'is-listening' : '',
    visualState === 'thinking' ? 'is-thinking' : '',
    visualState === 'speaking' ? 'is-speaking' : '',
    visualState === 'muted' ? 'is-muted' : '',
    isLiveConnecting ? 'is-connecting' : '',
    liveStatus === 'ended' ? 'is-ended' : '',
    liveStatus === 'error' ? 'is-error' : '',
  ]
    .filter(Boolean)
    .join(' ')

  const statusText = muted && isLiveActive
    ? 'Microphone muted'
    : LIVE_STATE_LABELS[liveStatus] || liveStatus

  const micStatusLabel = !isVoiceBusy
    ? 'Microphone off'
    : muted
      ? 'Microphone muted'
      : 'Microphone active'

  const observationCounts = assistance.observationCounts || {
    parent: assistance.parent?.capturedAnswers?.length || 0,
    teacher: assistance.teacher?.capturedAnswers?.length || 0,
  }

  return (
    <div className="assistance-layout">
      <section className="chat-card assistance-chat-card" aria-label="Swotify Assistance Live Interview">
        <div className="chat-language-bar assistance-toolbar">
          <div className="chat-language-group" role="group" aria-label="Perspective">
            <span className="chat-language-label">Perspective</span>
            <div className="lang-switch" role="radiogroup" aria-label="Choose Parent or Teacher">
              {ROLE_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={activeRole === option.id}
                  className={activeRole === option.id ? 'lang-btn is-active' : 'lang-btn'}
                  disabled={waitingText}
                  onClick={() => handleRoleChange(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>

          <div className="chat-language-group" role="group" aria-label="Language">
            <span className="chat-language-label">Opening Language</span>
            <div className="lang-switch" role="radiogroup" aria-label="Opening language preference">
              {LANGUAGE_OPTIONS.map((language) => (
                <button
                  key={language.id}
                  type="button"
                  role="radio"
                  aria-checked={replyLanguage === language.id}
                  className={replyLanguage === language.id ? 'lang-btn is-active' : 'lang-btn'}
                  disabled={waitingText || isVoiceBusy}
                  onClick={() => handleLanguageChange(language.id)}
                >
                  {language.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <header className="chat-header">
          <div className="chat-header-main">
            <div className="chat-links">
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  tearDownLiveInterview({ pauseBackend: true })
                  onChangeStudent()
                }}
              >
                Change student
              </button>
              <button
                type="button"
                className="text-button"
                disabled={waitingText}
                onClick={handleResetRole}
              >
                New {activeRole} session
              </button>
              <button
                type="button"
                className="text-button"
                aria-expanded={showTextFallback}
                onClick={() => setShowTextFallback((v) => !v)}
              >
                {showTextFallback ? 'Hide text input' : 'Type instead'}
              </button>
              <span
                className={`sync-pill is-${syncState}`}
                role="status"
                aria-live="polite"
              >
                {syncMessage || (syncState === 'saved' ? 'Saved' : 'Syncing…')}
              </span>
              {pendingCount > 0 && (
                <button type="button" className="text-button" onClick={handleRetrySync}>
                  Retry sync ({pendingCount})
                </button>
              )}
            </div>
            <h1>
              {student.name} — {activeRole === 'teacher' ? 'Teacher’s Perspective' : 'Parent’s Perspective'}
            </h1>
            <p className="assistance-progress-line">
              Class {student.grade} — {student.section} · Topic {topicIndex + 1} of {topics.length}:{' '}
              <strong>{currentTopic.title}</strong>
            </p>
            {migrationNote ? (
              <p className="assistance-migration-note" role="status">
                {migrationNote}
              </p>
            ) : null}
          </div>
        </header>

        {/* Dedicated Voice-First Live Interview Stage */}
        <div className="assistance-voice-stage" data-conversation-id={conversationId}>
          <div className="assistance-voice-meta">
            <span className="live-badge">
              <span className={isLiveActive && !muted ? 'live-badge-dot is-live' : 'live-badge-dot'} aria-hidden="true" />
              {activeRole === 'teacher' ? 'Teacher Voice Interview' : 'Parent Voice Interview'}
            </span>
            <span className="assistance-mic-pill">
              <Icon name={muted || !isVoiceBusy ? 'micOff' : 'mic'} size={14} />
              <span>{micStatusLabel}</span>
            </span>
          </div>

          <div className="assistance-orb-row">
            <div className={orbClass} aria-hidden="true">
              <span className="live-orb-ambient" />
              <span className="live-orb-ring live-orb-ring-outer" />
              <span className="live-orb-ring live-orb-ring-inner" />
              <span className="live-orb-core">
                {visualState === 'muted' ? (
                  <Icon name="micOff" size={24} />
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

            <div className="assistance-voice-copy">
              <p className="assistance-voice-status" role="status" aria-live="polite">
                {statusText}
              </p>
              <p className="assistance-voice-hint">
                {isLiveActive
                  ? 'Swotify AI speaks first and listens continuously in Tamil, English, or Tanglish.'
                  : 'Click Start Conversation and Swotify AI will greet you aloud like a friendly phone call.'}
              </p>
              <div className="assistance-voice-actions">
                {!isVoiceBusy ? (
                  <button
                    type="button"
                    className="btn live-launch-btn"
                    onClick={handleStartLiveInterview}
                  >
                    <span className="live-launch-dot" aria-hidden="true" />
                    <Icon name="wave" size={16} />
                    <span>{capturedCount > 0 ? 'Resume Conversation' : 'Start Conversation'}</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className={muted ? 'live-control-btn is-muted-btn' : 'live-control-btn'}
                      disabled={!isLiveActive}
                      aria-pressed={muted}
                      onClick={handleToggleMute}
                    >
                      <Icon name={muted ? 'micOff' : 'mic'} size={16} />
                      <span>{muted ? 'Unmute' : 'Mute'}</span>
                    </button>
                    <button type="button" className="live-end-btn" onClick={handleEndLiveInterview}>
                      <Icon name="stop" size={15} />
                      <span>End Conversation</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {liveError ? (
            <div className="live-error assistance-voice-error" role="alert">
              <p>{liveError}</p>
            </div>
          ) : null}
        </div>

        {/* Live Interview Transcript / Conversation History */}
        <div className="messages assistance-messages" ref={listRef} aria-live="polite">
          {roleState.messages.map((message) => (
            <article
              key={message.id}
              className={message.role === 'user' ? 'message is-parent' : 'message is-assistant'}
            >
              <div className="bubble">{message.text}</div>
              {message.role === 'assistant' && !isVoiceBusy && (
                <MessagePlayButton
                  messageId={message.id}
                  text={message.text}
                  replyLanguage={replyLanguage}
                  disabled={waitingText && message.id === liveReplyId}
                />
              )}
            </article>
          ))}
          {waitingText && roleState.messages.at(-1)?.role !== 'assistant' && (
            <article className="message is-assistant">
              <div className="bubble typing" aria-label="Swotify Assistance is replying">
                <span />
                <span />
                <span />
              </div>
            </article>
          )}
        </div>

        {showTextFallback && (
          <Composer
            onSend={handleTextFallbackSend}
            disabled={waitingText}
            replyLanguage={replyLanguage}
          />
        )}
      </section>

      <GrowthProfilePanel
        student={student}
        activeRole={activeRole}
        activeObservations={roleState.capturedAnswers}
        observationCounts={observationCounts}
        profileRecord={assistance.profile}
        profileVersions={assistance.profileVersions || []}
        generating={generatingProfile}
        profileError={profileError}
        onGenerate={handleGenerateProfile}
      />
    </div>
  )
}
