import crypto from 'node:crypto'
import { authorizeStudentAccess, authorizeStudentPerspective } from './auth.js'

const VALID_LANGUAGES = new Set(['en', 'ta', 'tanglish', 'auto'])
const VALID_OBS_LANGUAGES = new Set(['en', 'ta', 'tanglish'])
const VALID_STATUSES = new Set(['active', 'paused', 'completed'])
const VALID_SOURCE_TYPES = new Set(['direct_observation', 'ai_interpretation', 'verified_record'])
const MAX_MESSAGES_STORED = 80
const MAX_TEXT_LENGTH = 2500

const TAMIL_SCRIPT = /[\u0B80-\u0BFF]/
const TANGLISH_HINTS =
  /\b(romba|irukku|irukka|kashtam|kashtama|pudikkum|enna|epdi|eppadi|appa|amma|paiyan|magal|konjam|illa|vendum|venum|aana|seri|sari|nalla|unga|avan|aval|ponnu|vanakkam)\b/i

export function detectLanguageServer(text, fallback = 'en') {
  const sample = String(text || '').trim()
  if (!sample) return VALID_OBS_LANGUAGES.has(fallback) ? fallback : 'en'
  if (TAMIL_SCRIPT.test(sample)) return 'ta'
  if (TANGLISH_HINTS.test(sample)) return 'tanglish'
  return VALID_OBS_LANGUAGES.has(fallback) ? fallback : 'en'
}

export function normalizeResponseForDedupe(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

export function buildObservationDedupeKey({
  conversationId = '',
  questionId = '',
  originalResponse = '',
  clientDedupeKey = '',
}) {
  if (typeof clientDedupeKey === 'string' && clientDedupeKey.trim().length >= 8) {
    return `client:${clientDedupeKey.trim().slice(0, 120)}`
  }
  const normalized = normalizeResponseForDedupe(originalResponse)
  const raw = `${String(conversationId || '').trim()}|${String(questionId || '').trim()}|${normalized}`
  return `hash:${crypto.createHash('sha256').update(raw).digest('hex')}`
}

export function createOrResumeConversation(
  db,
  authUser,
  {
    studentId,
    perspective,
    language = 'en',
    resumeIfUnfinished = true,
    openingMessages = [],
    conversationId = '',
  },
) {
  const auth = authorizeStudentPerspective(db, authUser, studentId, perspective)
  if (!auth.ok) return auth

  const safeLanguage = VALID_LANGUAGES.has(language) ? language : 'en'

  if (resumeIfUnfinished) {
    const existing = db
      .prepare(
        `SELECT * FROM assistance_conversations
          WHERE student_id = ? AND perspective = ? AND status IN ('active', 'paused')
          ORDER BY updated_at DESC
          LIMIT 1`,
      )
      .get(auth.student.id, perspective)

    if (existing) {
      const observations = listObservationsByConversation(db, existing.id)
      return {
        ok: true,
        resumed: true,
        conversation: mapConversationRow(existing, observations),
      }
    }
  }

  const now = new Date().toISOString()
  const id = sanitizeConversationId(conversationId) || `conv_${crypto.randomUUID()}`
  const safeMessages = sanitizeMessages(openingMessages)

  db.prepare(
    `INSERT INTO assistance_conversations (
       id, student_id, perspective, user_id, status, language,
       question_index, topic_index, messages_json, started_at, completed_at,
       created_at, updated_at
     ) VALUES (?, ?, ?, ?, 'active', ?, 0, 0, ?, ?, NULL, ?, ?)`,
  ).run(
    id,
    auth.student.id,
    perspective,
    authUser.id,
    safeLanguage,
    JSON.stringify(safeMessages),
    now,
    now,
    now,
  )

  const created = db.prepare('SELECT * FROM assistance_conversations WHERE id = ?').get(id)
  return {
    ok: true,
    resumed: false,
    conversation: mapConversationRow(created, []),
  }
}

export function getActiveConversation(db, authUser, { studentId, perspective }) {
  const auth = authorizeStudentPerspective(db, authUser, studentId, perspective)
  if (!auth.ok) return auth

  const row = db
    .prepare(
      `SELECT * FROM assistance_conversations
        WHERE student_id = ? AND perspective = ? AND status IN ('active', 'paused')
        ORDER BY updated_at DESC
        LIMIT 1`,
    )
    .get(auth.student.id, perspective)

  if (!row) {
    return { ok: true, conversation: null }
  }

  const observations = listObservationsByConversation(db, row.id)
  return {
    ok: true,
    conversation: mapConversationRow(row, observations),
  }
}

export function listStudentConversations(db, authUser, { studentId, perspective = '' }) {
  if (perspective) {
    const auth = authorizeStudentPerspective(db, authUser, studentId, perspective)
    if (!auth.ok) return auth

    const rows = db
      .prepare(
        `SELECT * FROM assistance_conversations
          WHERE student_id = ? AND perspective = ?
          ORDER BY updated_at DESC`,
      )
      .all(auth.student.id, perspective)

    return {
      ok: true,
      conversations: rows.map((row) => mapConversationRow(row, listObservationsByConversation(db, row.id))),
    }
  }

  const auth = authorizeStudentAccess(db, authUser, studentId)
  if (!auth.ok) return auth

  const placeholders = auth.perspectives.map(() => '?').join(', ')
  const rows = db
    .prepare(
      `SELECT * FROM assistance_conversations
        WHERE student_id = ? AND perspective IN (${placeholders})
        ORDER BY updated_at DESC`,
    )
    .all(auth.student.id, ...auth.perspectives)

  return {
    ok: true,
    conversations: rows.map((row) => mapConversationRow(row, listObservationsByConversation(db, row.id))),
  }
}

export function updateConversation(
  db,
  authUser,
  conversationId,
  { status, language, questionIndex, topicIndex, messages } = {},
) {
  if (typeof conversationId !== 'string' || !conversationId.trim()) {
    return { ok: false, statusCode: 400, error: 'Conversation ID is required.' }
  }

  const existing = db
    .prepare('SELECT * FROM assistance_conversations WHERE id = ?')
    .get(conversationId.trim())

  if (!existing) {
    return { ok: false, statusCode: 404, error: 'Conversation not found.' }
  }

  const auth = authorizeStudentPerspective(db, authUser, existing.student_id, existing.perspective)
  if (!auth.ok) return auth

  const nextStatus = status !== undefined
    ? (VALID_STATUSES.has(status) ? status : null)
    : existing.status
  if (!nextStatus) {
    return { ok: false, statusCode: 400, error: 'Status must be active, paused, or completed.' }
  }

  const nextLanguage = language !== undefined
    ? (VALID_LANGUAGES.has(language) ? language : existing.language)
    : existing.language

  const nextQuestionIndex = Number.isInteger(questionIndex)
    ? Math.min(Math.max(questionIndex, 0), 24)
    : existing.question_index

  const nextTopicIndex = Number.isInteger(topicIndex)
    ? Math.min(Math.max(topicIndex, 0), 12)
    : existing.topic_index

  const nextMessagesJson = Array.isArray(messages)
    ? JSON.stringify(sanitizeMessages(messages))
    : existing.messages_json

  const now = new Date().toISOString()
  const completedAt = nextStatus === 'completed'
    ? (existing.completed_at || now)
    : nextStatus === 'active'
      ? null
      : existing.completed_at

  db.prepare(
    `UPDATE assistance_conversations
        SET status = ?, language = ?, question_index = ?, topic_index = ?,
            messages_json = ?, completed_at = ?, updated_at = ?
      WHERE id = ?`,
  ).run(
    nextStatus,
    nextLanguage,
    nextQuestionIndex,
    nextTopicIndex,
    nextMessagesJson,
    completedAt,
    now,
    existing.id,
  )

  const updated = db.prepare('SELECT * FROM assistance_conversations WHERE id = ?').get(existing.id)
  return {
    ok: true,
    conversation: mapConversationRow(updated, listObservationsByConversation(db, existing.id)),
  }
}

export function saveObservation(
  db,
  authUser,
  conversationId,
  payload = {},
) {
  if (typeof conversationId !== 'string' || !conversationId.trim()) {
    return { ok: false, statusCode: 400, error: 'Conversation ID is required.' }
  }

  const conversation = db
    .prepare('SELECT * FROM assistance_conversations WHERE id = ?')
    .get(conversationId.trim())

  if (!conversation) {
    return { ok: false, statusCode: 404, error: 'Conversation not found.' }
  }

  // Never trust client-supplied studentId/perspective over the persisted conversation + ACL check
  if (payload.studentId && payload.studentId !== conversation.student_id) {
    return { ok: false, statusCode: 403, error: 'Student ID mismatch for this conversation.' }
  }
  if (payload.perspective && payload.perspective !== conversation.perspective) {
    return { ok: false, statusCode: 403, error: 'Perspective mismatch for this conversation.' }
  }

  const auth = authorizeStudentPerspective(db, authUser, conversation.student_id, conversation.perspective)
  if (!auth.ok) return auth

  const originalResponse = typeof payload.originalResponse === 'string'
    ? payload.originalResponse.trim()
    : typeof payload.answer === 'string'
      ? payload.answer.trim()
      : ''

  if (!originalResponse) {
    return { ok: false, statusCode: 400, error: 'Original response text is required.' }
  }
  if (originalResponse.length > MAX_TEXT_LENGTH) {
    return { ok: false, statusCode: 400, error: 'Observation text exceeds maximum allowed length.' }
  }

  const capturedObservation = typeof payload.capturedObservation === 'string' && payload.capturedObservation.trim()
    ? payload.capturedObservation.trim().slice(0, MAX_TEXT_LENGTH)
    : originalResponse

  const topic = typeof payload.topic === 'string' && payload.topic.trim()
    ? payload.topic.trim().slice(0, 120)
    : 'General observation'

  const dimension = typeof payload.dimension === 'string' && payload.dimension.trim()
    ? payload.dimension.trim().slice(0, 80)
    : 'Observation'

  const questionId = typeof payload.questionId === 'string'
    ? payload.questionId.trim().slice(0, 24)
    : ''

  const questionTitle = typeof payload.questionTitle === 'string' && payload.questionTitle.trim()
    ? payload.questionTitle.trim().slice(0, 160)
    : topic

  const language = VALID_OBS_LANGUAGES.has(payload.language)
    ? payload.language
    : detectLanguageServer(originalResponse)

  // Observations submitted by parents/teachers are ALWAYS stored as direct_observation, never verified_record.
  const sourceType = payload.sourceType === 'ai_interpretation'
    ? 'ai_interpretation'
    : 'direct_observation'

  const now = new Date().toISOString()
  const observedAt = isValidIsoDate(payload.timestamp || payload.observedAt)
    ? new Date(payload.timestamp || payload.observedAt).toISOString()
    : now

  const dedupeKey = buildObservationDedupeKey({
    conversationId: conversation.id,
    questionId,
    originalResponse,
    clientDedupeKey: payload.clientDedupeKey || payload.dedupeKey || '',
  })

  const existingDuplicate = db
    .prepare(
      `SELECT * FROM assistance_observations
        WHERE student_id = ? AND perspective = ? AND dedupe_key = ?`,
    )
    .get(conversation.student_id, conversation.perspective, dedupeKey)

  if (existingDuplicate) {
    return {
      ok: true,
      duplicate: true,
      observation: mapObservationRow(existingDuplicate),
    }
  }

  // Content-level duplicate check within the same conversation (prevents double-submit with differing timestamps/keys)
  const normalizedIncoming = normalizeResponseForDedupe(originalResponse)
  const convExistingRows = db
    .prepare(
      `SELECT * FROM assistance_observations
        WHERE conversation_id = ?`,
    )
    .all(conversation.id)
  const contentDuplicate = convExistingRows.find(
    (row) => normalizeResponseForDedupe(row.original_response) === normalizedIncoming,
  )
  if (contentDuplicate) {
    return {
      ok: true,
      duplicate: true,
      observation: mapObservationRow(contentDuplicate),
    }
  }

  const id = `obs_${crypto.randomUUID()}`
  db.exec('BEGIN IMMEDIATE;')
  try {
    db.prepare(
      `INSERT INTO assistance_observations (
         id, conversation_id, student_id, perspective, user_id,
         topic, dimension, question_id, question_title,
         original_response, captured_observation, language, source_type,
         dedupe_key, observed_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      conversation.id,
      conversation.student_id,
      conversation.perspective,
      authUser.id,
      topic,
      dimension,
      questionId,
      questionTitle,
      originalResponse,
      capturedObservation,
      language,
      sourceType,
      dedupeKey,
      observedAt,
      now,
    )

    const nextQIndex = Number.isInteger(payload.questionIndex)
      ? Math.min(Math.max(payload.questionIndex, 0), 24)
      : Math.min(conversation.question_index + 1, 12)
    const nextTIndex = Number.isInteger(payload.topicIndex)
      ? Math.min(Math.max(payload.topicIndex, 0), 12)
      : conversation.topic_index

    db.prepare(
      `UPDATE assistance_conversations
          SET question_index = ?, topic_index = ?, updated_at = ?
        WHERE id = ?`,
    ).run(nextQIndex, nextTIndex, now, conversation.id)

    db.exec('COMMIT;')
  } catch (err) {
    db.exec('ROLLBACK;')
    if (String(err?.message || '').includes('UNIQUE')) {
      const raced = db
        .prepare(
          `SELECT * FROM assistance_observations
            WHERE student_id = ? AND perspective = ? AND dedupe_key = ?`,
        )
        .get(conversation.student_id, conversation.perspective, dedupeKey)
      if (raced) {
        return { ok: true, duplicate: true, observation: mapObservationRow(raced) }
      }
    }
    throw err
  }

  const saved = db.prepare('SELECT * FROM assistance_observations WHERE id = ?').get(id)
  return {
    ok: true,
    duplicate: false,
    observation: mapObservationRow(saved),
  }
}

export function listPerspectiveObservations(db, authUser, { studentId, perspective }) {
  const auth = authorizeStudentPerspective(db, authUser, studentId, perspective)
  if (!auth.ok) return auth

  const rows = db
    .prepare(
      `SELECT * FROM assistance_observations
        WHERE student_id = ? AND perspective = ?
        ORDER BY observed_at ASC, created_at ASC`,
    )
    .all(auth.student.id, perspective)

  return {
    ok: true,
    student: auth.student,
    perspective,
    observations: rows.map(mapObservationRow),
  }
}

export function getObservationCounts(db, authUser, studentId) {
  const auth = authorizeStudentAccess(db, authUser, studentId)
  if (!auth.ok) return auth

  const rows = db
    .prepare(
      `SELECT perspective, COUNT(*) AS count
         FROM assistance_observations
        WHERE student_id = ?
        GROUP BY perspective`,
    )
    .all(auth.student.id)

  const counts = { parent: 0, teacher: 0 }
  for (const row of rows) {
    if (row.perspective === 'parent') counts.parent = Number(row.count) || 0
    if (row.perspective === 'teacher') counts.teacher = Number(row.count) || 0
  }

  return {
    ok: true,
    student: auth.student,
    counts,
  }
}

/**
 * Internal server-side fetch of both Parent and Teacher observations for Growth DNA synthesis.
 * Always called AFTER authorizeStudentAccess(db, authUser, studentId).
 */
export function getAllObservationsForProfileSynthesis(db, authUser, studentId) {
  const auth = authorizeStudentAccess(db, authUser, studentId)
  if (!auth.ok) return auth

  const parentRows = db
    .prepare(
      `SELECT * FROM assistance_observations
        WHERE student_id = ? AND perspective = 'parent'
        ORDER BY observed_at ASC, created_at ASC`,
    )
    .all(auth.student.id)

  const teacherRows = db
    .prepare(
      `SELECT * FROM assistance_observations
        WHERE student_id = ? AND perspective = 'teacher'
        ORDER BY observed_at ASC, created_at ASC`,
    )
    .all(auth.student.id)

  return {
    ok: true,
    student: auth.student,
    parentObservations: parentRows.map(mapObservationRow),
    teacherObservations: teacherRows.map(mapObservationRow),
  }
}

export function saveGrowthProfileVersion(
  db,
  authUser,
  {
    studentId,
    parentObservationIds = [],
    teacherObservationIds = [],
    aiSynthesis,
  },
) {
  const auth = authorizeStudentAccess(db, authUser, studentId)
  if (!auth.ok) return auth

  if (!aiSynthesis || typeof aiSynthesis !== 'object') {
    return { ok: false, statusCode: 400, error: 'AI synthesis payload is required.' }
  }

  const verifiedSchoolRecord = {
    studentId: auth.student.id,
    schoolId: auth.student.schoolId,
    name: auth.student.name,
    firstName: auth.student.firstName,
    grade: auth.student.grade,
    section: auth.student.section,
    sourceType: 'verified_record',
  }

  const now = new Date().toISOString()
  const id = `prof_${crypto.randomUUID()}`

  db.exec('BEGIN IMMEDIATE;')
  let nextVersion
  try {
    const maxRow = db
      .prepare('SELECT COALESCE(MAX(version), 0) AS maxVersion FROM student_growth_profiles WHERE student_id = ?')
      .get(auth.student.id)
    nextVersion = Number(maxRow?.maxVersion || 0) + 1

    db.prepare(
      `INSERT INTO student_growth_profiles (
         id, student_id, version, generated_by_user_id,
         parent_observation_ids_json, teacher_observation_ids_json,
         ai_synthesis_json, verified_school_record_json, source_type,
         generated_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai_interpretation', ?, ?)`,
    ).run(
      id,
      auth.student.id,
      nextVersion,
      authUser.id,
      JSON.stringify(parentObservationIds),
      JSON.stringify(teacherObservationIds),
      JSON.stringify(aiSynthesis),
      JSON.stringify(verifiedSchoolRecord),
      now,
      now,
    )

    db.exec('COMMIT;')
  } catch (err) {
    db.exec('ROLLBACK;')
    throw err
  }

  const saved = db.prepare('SELECT * FROM student_growth_profiles WHERE id = ?').get(id)
  return {
    ok: true,
    profile: mapProfileRow(saved),
  }
}

export function getLatestGrowthProfile(db, authUser, studentId) {
  const auth = authorizeStudentAccess(db, authUser, studentId)
  if (!auth.ok) return auth

  const row = db
    .prepare(
      `SELECT * FROM student_growth_profiles
        WHERE student_id = ?
        ORDER BY version DESC
        LIMIT 1`,
    )
    .get(auth.student.id)

  return {
    ok: true,
    student: auth.student,
    profile: row ? mapProfileRow(row) : null,
  }
}

export function listGrowthProfileVersions(db, authUser, studentId) {
  const auth = authorizeStudentAccess(db, authUser, studentId)
  if (!auth.ok) return auth

  const rows = db
    .prepare(
      `SELECT * FROM student_growth_profiles
        WHERE student_id = ?
        ORDER BY version DESC`,
    )
    .all(auth.student.id)

  return {
    ok: true,
    student: auth.student,
    profiles: rows.map(mapProfileRow),
  }
}

export function getGrowthProfileVersion(db, authUser, studentId, version) {
  const auth = authorizeStudentAccess(db, authUser, studentId)
  if (!auth.ok) return auth

  const versionNum = Number(version)
  if (!Number.isInteger(versionNum) || versionNum < 1) {
    return { ok: false, statusCode: 400, error: 'Profile version must be a positive integer.' }
  }

  const row = db
    .prepare(
      `SELECT * FROM student_growth_profiles
        WHERE student_id = ? AND version = ?`,
    )
    .get(auth.student.id, versionNum)

  if (!row) {
    return { ok: false, statusCode: 404, error: `Profile version ${versionNum} not found.` }
  }

  return {
    ok: true,
    student: auth.student,
    profile: mapProfileRow(row),
  }
}

/**
 * Safely imports legacy `swotify.assistance.v1` localStorage data for the authenticated user.
 * - Rejects any student or perspective the user is NOT authorized for (never imports unauthorized data).
 * - Validates every observation and reports malformed entries explicitly.
 * - Prevents duplicate imports via deterministic dedupe_key.
 */
export function migrateLocalStorageRecords(db, authUser, rawRecords) {
  if (!rawRecords || typeof rawRecords !== 'object' || Array.isArray(rawRecords)) {
    return { ok: false, statusCode: 400, error: 'Migration payload must be an object keyed by student ID.' }
  }

  let importedCount = 0
  let skippedDuplicates = 0
  const rejected = []
  const errors = []
  const importedConversationIds = []

  const studentIds = Object.keys(rawRecords).slice(0, 50)
  for (const studentId of studentIds) {
    const entry = rawRecords[studentId]
    if (!entry || typeof entry !== 'object') {
      errors.push({ studentId, reason: 'Invalid student record structure.' })
      continue
    }

    for (const perspective of ['parent', 'teacher']) {
      const roleData = entry[perspective]
      if (!roleData || typeof roleData !== 'object') continue

      const answers = Array.isArray(roleData.capturedAnswers) ? roleData.capturedAnswers : []
      if (answers.length === 0) continue

      const auth = authorizeStudentPerspective(db, authUser, studentId, perspective)
      if (!auth.ok) {
        rejected.push({
          studentId,
          perspective,
          observationCount: answers.length,
          reason: auth.error,
        })
        continue
      }

      const convResult = createOrResumeConversation(db, authUser, {
        studentId,
        perspective,
        language: roleData.language || 'en',
        resumeIfUnfinished: true,
        openingMessages: Array.isArray(roleData.messages) ? roleData.messages : [],
      })

      if (!convResult.ok) {
        errors.push({ studentId, perspective, reason: convResult.error })
        continue
      }

      const conversationId = convResult.conversation.id
      let importedAnyForConv = false

      // Preload existing normalized responses for (studentId, perspective) so migration NEVER duplicates
      // observations that were already persisted directly or via offline queue flush!
      const existingResponses = new Set(
        db
          .prepare(
            `SELECT original_response FROM assistance_observations
              WHERE student_id = ? AND perspective = ?`,
          )
          .all(studentId, perspective)
          .map((row) => normalizeResponseForDedupe(row.original_response)),
      )

      for (let i = 0; i < answers.length; i += 1) {
        const item = answers[i]
        const text = typeof item?.originalResponse === 'string'
          ? item.originalResponse.trim()
          : typeof item?.answer === 'string'
            ? item.answer.trim()
            : ''

        if (!text) {
          errors.push({
            studentId,
            perspective,
            index: i,
            reason: 'Skipped observation with empty text.',
          })
          continue
        }

        const normalizedText = normalizeResponseForDedupe(text)
        if (existingResponses.has(normalizedText)) {
          skippedDuplicates += 1
          continue
        }

        const dedupeKey = buildObservationDedupeKey({
          conversationId: 'local-migration',
          questionId: item?.questionId || '',
          originalResponse: text,
        })

        const saved = saveObservation(db, authUser, conversationId, {
          topic: item?.topic || item?.dimension || 'Migrated observation',
          dimension: item?.dimension || 'Observation',
          questionId: item?.questionId || '',
          questionTitle: item?.questionTitle || item?.topic || 'Migrated observation',
          originalResponse: text,
          capturedObservation: typeof item?.capturedObservation === 'string' && item.capturedObservation.trim()
            ? item.capturedObservation.trim()
            : text,
          language: item?.language,
          sourceType: 'direct_observation',
          timestamp: item?.timestamp || item?.capturedAt,
          clientDedupeKey: dedupeKey,
        })

        if (!saved.ok) {
          errors.push({ studentId, perspective, index: i, reason: saved.error })
          continue
        }

        if (saved.duplicate) {
          skippedDuplicates += 1
        } else {
          importedCount += 1
          importedAnyForConv = true
          existingResponses.add(normalizedText)
        }
      }

      if (importedAnyForConv) {
        importedConversationIds.push(conversationId)
      }
    }
  }

  return {
    ok: true,
    importedCount,
    skippedDuplicates,
    rejected,
    errors,
    importedConversationIds,
  }
}

function listObservationsByConversation(db, conversationId) {
  const rows = db
    .prepare(
      `SELECT * FROM assistance_observations
        WHERE conversation_id = ?
        ORDER BY observed_at ASC, created_at ASC`,
    )
    .all(conversationId)
  return rows.map(mapObservationRow)
}

function mapConversationRow(row, observations = []) {
  let messages = []
  try {
    const parsed = JSON.parse(row.messages_json || '[]')
    if (Array.isArray(parsed)) messages = parsed
  } catch {
    messages = []
  }

  return {
    id: row.id,
    conversationId: row.id,
    studentId: row.student_id,
    perspective: row.perspective,
    userId: row.user_id,
    status: row.status,
    language: row.language,
    questionIndex: Number(row.question_index) || 0,
    topicIndex: Number(row.topic_index) || 0,
    messages,
    observations,
    startedAt: row.started_at,
    completedAt: row.completed_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapObservationRow(row) {
  return {
    id: row.id,
    observationId: row.id,
    conversationId: row.conversation_id,
    studentId: row.student_id,
    perspective: row.perspective,
    userId: row.user_id,
    topic: row.topic,
    dimension: row.dimension,
    questionId: row.question_id,
    questionTitle: row.question_title,
    originalResponse: row.original_response,
    capturedObservation: row.captured_observation,
    answer: row.original_response,
    language: row.language,
    sourceType: row.source_type,
    timestamp: row.observed_at,
    capturedAt: row.observed_at,
    createdAt: row.created_at,
  }
}

function mapProfileRow(row) {
  return {
    id: row.id,
    profileId: row.id,
    studentId: row.student_id,
    version: Number(row.version),
    generatedByUserId: row.generated_by_user_id,
    parentObservationIds: safeParseJson(row.parent_observation_ids_json, []),
    teacherObservationIds: safeParseJson(row.teacher_observation_ids_json, []),
    data: safeParseJson(row.ai_synthesis_json, {}),
    aiSynthesis: safeParseJson(row.ai_synthesis_json, {}),
    verifiedSchoolRecord: safeParseJson(row.verified_school_record_json, {}),
    sourceType: row.source_type,
    generatedAt: row.generated_at,
    updatedAt: row.updated_at,
  }
}

function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return []
  return messages
    .filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .slice(-MAX_MESSAGES_STORED)
    .map((m) => ({
      id: typeof m.id === 'string' && m.id.trim() ? m.id.trim().slice(0, 80) : crypto.randomUUID(),
      role: m.role === 'assistant' ? 'assistant' : 'user',
      text: m.text.trim().slice(0, MAX_TEXT_LENGTH),
      fromLive: Boolean(m.fromLive),
    }))
}

function sanitizeConversationId(id) {
  if (typeof id !== 'string') return ''
  const cleaned = id.trim()
  if (!/^[A-Za-z0-9_-]{6,80}$/.test(cleaned)) return ''
  return cleaned
}

function isValidIsoDate(value) {
  if (typeof value !== 'string' || !value.trim()) return false
  const ms = Date.parse(value)
  return Number.isFinite(ms)
}

function safeParseJson(text, fallback) {
  try {
    const parsed = JSON.parse(text)
    return parsed ?? fallback
  } catch {
    return fallback
  }
}
