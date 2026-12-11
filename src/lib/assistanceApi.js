const PENDING_QUEUE_KEY = 'swotify.assistance.pending.v1'

const sessionCache = {
  parent: null,
  teacher: null,
}

const inFlightObservationKeys = new Set()

export function clearAssistanceSessionCache() {
  sessionCache.parent = null
  sessionCache.teacher = null
  inFlightObservationKeys.clear()
}

export function getCachedSession(perspective) {
  return sessionCache[perspective === 'teacher' ? 'teacher' : 'parent'] || null
}

/**
 * Obtains a server-signed preview session for the requested perspective ('parent' | 'teacher').
 * In production environments where preview auth is disabled, returns a clear error instead of
 * bypassing authorization.
 */
export async function ensureAssistanceSession(perspective, deps = {}) {
  const role = perspective === 'teacher' ? 'teacher' : 'parent'
  if (!deps.forceRefresh && sessionCache[role]?.token) {
    return sessionCache[role]
  }

  const fetchFn = deps.fetch || fetch
  const res = await fetchFn('/api/auth/preview-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'same-origin',
    body: JSON.stringify({ perspective: role }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data?.ok || !data?.token) {
    const err = new Error(data?.error || 'Could not establish an authorized session.')
    err.statusCode = res.status
    throw err
  }

  sessionCache[role] = {
    token: data.token,
    user: data.user,
    authorizedAccess: data.authorizedAccess || [],
    previewOnly: Boolean(data.previewOnly),
  }
  return sessionCache[role]
}

async function authFetch(url, { perspective = 'parent', method = 'GET', body, signal } = {}, deps = {}) {
  const fetchFn = deps.fetch || fetch
  const session = await ensureAssistanceSession(perspective, deps)

  const run = async (token) => {
    const headers = { Authorization: `Bearer ${token}` }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    return fetchFn(url, {
      method,
      headers,
      credentials: 'same-origin',
      signal,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  }

  let res = await run(session.token)
  if (res.status === 401) {
    const refreshed = await ensureAssistanceSession(perspective, { ...deps, forceRefresh: true })
    res = await run(refreshed.token)
  }

  const data = await res.json().catch(() => ({}))
  if (!res.ok || data?.ok === false) {
    const err = new Error(data?.error || `Request failed (${res.status})`)
    err.statusCode = res.status
    err.data = data
    throw err
  }
  return data
}

export async function loadStudentAssistanceBundle({ studentId, perspective, signal }, deps = {}) {
  const role = perspective === 'teacher' ? 'teacher' : 'parent'
  const encId = encodeURIComponent(studentId)

  const [activeConvRes, obsRes, countsRes, profilesRes] = await Promise.all([
    authFetch(`/api/assistance/students/${encId}/conversations/active?perspective=${role}`, { perspective: role, signal }, deps),
    authFetch(`/api/assistance/students/${encId}/observations/${role}`, { perspective: role, signal }, deps),
    authFetch(`/api/assistance/students/${encId}/observations/counts`, { perspective: role, signal }, deps),
    authFetch(`/api/assistance/students/${encId}/profiles`, { perspective: role, signal }, deps),
  ])

  const profiles = Array.isArray(profilesRes?.profiles) ? profilesRes.profiles : []

  return {
    conversation: activeConvRes?.conversation || null,
    observations: Array.isArray(obsRes?.observations) ? obsRes.observations : [],
    counts: countsRes?.counts || { parent: 0, teacher: 0 },
    profiles,
    latestProfile: profiles[0] || null,
  }
}

export async function createOrResumeConversationApi(
  { studentId, perspective, language = 'en', resumeIfUnfinished = true, openingMessages = [] },
  deps = {},
) {
  const role = perspective === 'teacher' ? 'teacher' : 'parent'
  return authFetch(
    '/api/assistance/conversations',
    {
      perspective: role,
      method: 'POST',
      body: {
        studentId,
        perspective: role,
        language,
        resumeIfUnfinished,
        openingMessages,
      },
    },
    deps,
  )
}

export async function updateConversationApi(conversationId, perspective, updates, deps = {}) {
  const role = perspective === 'teacher' ? 'teacher' : 'parent'
  return authFetch(
    `/api/assistance/conversations/${encodeURIComponent(conversationId)}`,
    {
      perspective: role,
      method: 'PATCH',
      body: updates,
    },
    deps,
  )
}

export function buildClientDedupeKey(studentId, perspective, text, conversationId = '') {
  const clean = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 100)
  const conv = String(conversationId || '').trim().slice(0, 48)
  return `${studentId}|${perspective}|${conv}|${clean}`
}

export async function saveObservationApi(
  {
    studentId,
    perspective,
    conversationId,
    observation,
    language = 'en',
    openingMessages = [],
    questionIndex,
    topicIndex,
  },
  deps = {},
) {
  const role = perspective === 'teacher' ? 'teacher' : 'parent'
  const storage = deps.storage || safeLocalStorage()
    const dedupeKey = observation.clientDedupeKey
    || buildClientDedupeKey(studentId, role, observation.originalResponse || observation.answer, conversationId || '')

  if (inFlightObservationKeys.has(dedupeKey)) {
    return { ok: true, skippedInFlight: true }
  }

  inFlightObservationKeys.add(dedupeKey)
  try {
    let targetConversationId = conversationId
    if (!targetConversationId) {
      const convRes = await createOrResumeConversationApi(
        {
          studentId,
          perspective: role,
          language,
          resumeIfUnfinished: true,
          openingMessages,
        },
        deps,
      )
      targetConversationId = convRes?.conversation?.id
    }

    const res = await authFetch(
      `/api/assistance/conversations/${encodeURIComponent(targetConversationId)}/observations`,
      {
        perspective: role,
        method: 'POST',
        body: {
          topic: observation.topic,
          dimension: observation.dimension,
          questionId: observation.questionId,
          questionTitle: observation.questionTitle,
          originalResponse: observation.originalResponse || observation.answer,
          capturedObservation: observation.capturedObservation || observation.originalResponse || observation.answer,
          language: observation.language,
          sourceType: 'direct_observation',
          timestamp: observation.timestamp || observation.capturedAt,
          clientDedupeKey: dedupeKey,
          questionIndex,
          topicIndex,
        },
      },
      deps,
    )

    removePendingObservation(dedupeKey, storage)
    return {
      ok: true,
      conversationId: targetConversationId,
      observation: res.observation,
      duplicate: Boolean(res.duplicate),
    }
  } catch (err) {
    // Preserve completed observations in a temporary retry queue on network or 5xx errors
    const isAuthOrValidation = err?.statusCode && err.statusCode >= 400 && err.statusCode < 500
    if (!isAuthOrValidation) {
      enqueuePendingObservation(
        {
          dedupeKey,
          studentId,
          perspective: role,
          conversationId: conversationId || '',
          language,
          observation: { ...observation, clientDedupeKey: dedupeKey },
          questionIndex,
          topicIndex,
          queuedAt: new Date().toISOString(),
        },
        storage,
      )
    }
    throw err
  } finally {
    inFlightObservationKeys.delete(dedupeKey)
  }
}

export async function flushPendingObservations({ studentId, perspective }, deps = {}) {
  const role = perspective === 'teacher' ? 'teacher' : 'parent'
  const storage = deps.storage || safeLocalStorage()
  const queue = readPendingQueue(storage)
  const matching = queue.filter(
    (item) => item.studentId === studentId && item.perspective === role,
  )
  if (matching.length === 0) return { flushed: 0, remaining: 0 }

  let flushed = 0
  let failed = 0
  for (const item of matching) {
    try {
      await saveObservationApi(
        {
          studentId: item.studentId,
          perspective: item.perspective,
          conversationId: item.conversationId,
          observation: item.observation,
          language: item.language,
          questionIndex: item.questionIndex,
          topicIndex: item.topicIndex,
        },
        deps,
      )
      flushed += 1
    } catch {
      failed += 1
    }
  }
  return { flushed, remaining: failed }
}

export function getPendingObservationCount(studentId, perspective, storage = safeLocalStorage()) {
  const role = perspective === 'teacher' ? 'teacher' : 'parent'
  return readPendingQueue(storage).filter(
    (item) => item.studentId === studentId && item.perspective === role,
  ).length
}

export async function generateGrowthProfileApi({ studentId, perspective }, deps = {}) {
  const role = perspective === 'teacher' ? 'teacher' : 'parent'
  return authFetch(
    `/api/assistance/students/${encodeURIComponent(studentId)}/profiles/generate`,
    {
      perspective: role,
      method: 'POST',
    },
    deps,
  )
}

export async function migrateLegacyLocalRecordsApi({ perspective, records }, deps = {}) {
  const role = perspective === 'teacher' ? 'teacher' : 'parent'
  return authFetch(
    '/api/assistance/migrate-local',
    {
      perspective: role,
      method: 'POST',
      body: { records },
    },
    deps,
  )
}

function safeLocalStorage() {
  try {
    if (typeof localStorage !== 'undefined') return localStorage
  } catch {
    // ignore
  }
  return null
}

function readPendingQueue(storage) {
  if (!storage) return []
  try {
    const raw = storage.getItem(PENDING_QUEUE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writePendingQueue(queue, storage) {
  if (!storage) return
  try {
    storage.setItem(PENDING_QUEUE_KEY, JSON.stringify(queue))
  } catch {
    // ignore quota errors
  }
}

function enqueuePendingObservation(entry, storage) {
  const queue = readPendingQueue(storage)
  if (queue.some((item) => item.dedupeKey === entry.dedupeKey)) return
  writePendingQueue([...queue, entry], storage)
}

function removePendingObservation(dedupeKey, storage) {
  const queue = readPendingQueue(storage)
  const next = queue.filter((item) => item.dedupeKey !== dedupeKey)
  if (next.length !== queue.length) writePendingQueue(next, storage)
}
