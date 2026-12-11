import { students, emptyInsights } from '../data/students.js'
import { openingMessage } from './conversation.js'

const STORAGE_KEY = 'swotify.parentConversations.v1'

export function loadRecords() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return {}
    return sanitize(JSON.parse(raw))
  } catch {
    return {}
  }
}

export function saveRecords(records) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(records))
}

export function createThread(student, language = 'en') {
  const normalizedLanguage = language === 'ta' ? 'ta' : 'en'
  return {
    step: 0,
    language: normalizedLanguage,
    insights: emptyInsights(),
    messages: [{ id: uid(), role: 'assistant', text: openingMessage(student, normalizedLanguage) }],
  }
}

export function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function sanitize(data) {
  if (!data || typeof data !== 'object') return {}
  const next = {}
  for (const student of students) {
    const entry = data[student.id]
    const active = normalizeThread(entry?.active, student)
    if (!active) continue
    const saved = Array.isArray(entry.saved)
      ? entry.saved.map((item) => normalizeSaved(item)).filter(Boolean)
      : []
    next[student.id] = { active, saved }
  }
  return next
}

function normalizeThread(thread, student) {
  if (!thread || !Array.isArray(thread.messages)) return null
  const messages = thread.messages
    .filter((message) => message && (message.role === 'assistant' || message.role === 'parent'))
    .filter((message) => typeof message.text === 'string' && message.text.trim())
    .map((message) => ({
      id: typeof message.id === 'string' ? message.id : uid(),
      role: message.role,
      text: message.text.trim(),
    }))
  const language = thread.language === 'ta' ? 'ta' : 'en'
  if (messages.length === 0) {
    messages.push({ id: uid(), role: 'assistant', text: openingMessage(student, language) })
  }
  const step = Number.isInteger(thread.step) ? Math.min(Math.max(thread.step, 0), 4) : 0
  return { step, language, insights: normalizeInsights(thread.insights), messages }
}

function normalizeSaved(item) {
  if (!item || !Array.isArray(item.messages)) return null
  const messages = item.messages
    .filter((message) => message && typeof message.text === 'string')
    .map((message) => ({
      id: typeof message.id === 'string' ? message.id : uid(),
      role: message.role === 'parent' ? 'parent' : 'assistant',
      text: message.text,
    }))
  if (messages.length === 0) return null
  return {
    id: typeof item.id === 'string' ? item.id : uid(),
    savedAt: typeof item.savedAt === 'string' ? item.savedAt : new Date().toISOString(),
    messages,
    insights: normalizeInsights(item.insights),
  }
}

function normalizeInsights(raw) {
  const base = emptyInsights()
  if (!raw || typeof raw !== 'object') return base
  return {
    interests: Array.isArray(raw.interests) ? raw.interests.filter((item) => typeof item === 'string') : [],
    strengths: textOrEmpty(raw.strengths),
    routines: textOrEmpty(raw.routines) || textOrEmpty(raw.routine),
    difficulties: textOrEmpty(raw.difficulties) || textOrEmpty(raw.concerns),
    notes: Array.isArray(raw.notes) ? raw.notes.filter((item) => typeof item === 'string').slice(-5) : [],
  }
}

function textOrEmpty(value) {
  return typeof value === 'string' ? value : ''
}
