import { assistanceOpeningMessage } from '../data/assistanceQuestions.js'
import { uid } from './storage.js'

const STORAGE_KEY = 'swotify.assistance.v1'
const MIGRATION_STATE_KEY = 'swotify.assistance.migration.v1'

export function createRoleState(student, role, language = 'en') {
  const lang = language === 'ta' ? 'ta' : 'en'
  return {
    conversationId: uid(),
    backendConversationId: null,
    language: lang,
    questionIndex: 0,
    topicIndex: 0,
    capturedAnswers: [],
    messages: [
      {
        id: uid(),
        role: 'assistant',
        text: assistanceOpeningMessage(student, role, lang),
      },
    ],
  }
}

export function createStudentAssistance(student) {
  return {
    activeRole: 'parent',
    parent: createRoleState(student, 'parent', 'en'),
    teacher: createRoleState(student, 'teacher', 'en'),
    profile: null,
    profileVersions: [],
    observationCounts: { parent: 0, teacher: 0 },
  }
}

export function loadAssistanceRecords() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function saveAssistanceRecords(records) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records))
  } catch {
    // ignore storage quota errors
  }
}

export function getLegacyLocalRecordsForPerspective(studentId, perspective, storage = safeStorage()) {
  if (!storage || !studentId) return null
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    const studentEntry = parsed?.[studentId]
    const roleEntry = studentEntry?.[perspective]
    const answers = Array.isArray(roleEntry?.capturedAnswers) ? roleEntry.capturedAnswers : []
    // Only consider answers without a backend observation ID (`obs_...`) as legacy local-only data
    const legacyAnswers = answers.filter((item) => {
      const id = typeof item?.id === 'string' ? item.id : ''
      const hasText = typeof item?.originalResponse === 'string'
        ? item.originalResponse.trim().length > 0
        : typeof item?.answer === 'string' && item.answer.trim().length > 0
      return hasText && !id.startsWith('obs_')
    })
    if (legacyAnswers.length === 0) return null
    return {
      [studentId]: {
        [perspective]: {
          language: roleEntry.language || 'en',
          messages: Array.isArray(roleEntry.messages) ? roleEntry.messages : [],
          capturedAnswers: legacyAnswers,
        },
      },
    }
  } catch {
    return null
  }
}

export function readMigrationStatus(storage = safeStorage()) {
  if (!storage) return {}
  try {
    const raw = storage.getItem(MIGRATION_STATE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function recordMigrationStatus(key, summary, storage = safeStorage()) {
  if (!storage || !key) return
  try {
    const current = readMigrationStatus(storage)
    current[key] = { ...summary, checkedAt: new Date().toISOString() }
    storage.setItem(MIGRATION_STATE_KEY, JSON.stringify(current))
  } catch {
    // ignore storage errors
  }
}

function safeStorage() {
  try {
    if (typeof localStorage !== 'undefined') return localStorage
  } catch {
    // ignore
  }
  return null
}

export function isAssistanceOpeningOnly(messages) {
  return Array.isArray(messages) && messages.length === 1 && messages[0]?.role === 'assistant'
}
