import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import express from 'express'
import { createAssistanceRouter } from './assistanceRoutes.js'
import { createSessionToken } from './auth.js'
import { getAppliedMigrations, openDatabase, runMigrations } from './db.js'

function createTestServer(db, opts = {}) {
  const app = express()
  app.use(express.json({ limit: '1mb' }))
  const generateProfile = opts.generateProfile || (async ({ student, parentAnswers, teacherAnswers }) => ({
    whoIsThisChild: `${student.firstName} brings joy across home (${parentAnswers.length}) and school (${teacherAnswers.length}).`,
    naturalStrengths: ['Curiosity', 'Kindness'],
    learningPreferences: 'Learns well through stories and hands-on tasks.',
    academicDevelopment: [{ area: 'Mathematics', status: 'Observed strength' }],
    emotionalAndSocial: 'Warm with friends and thoughtful.',
    whatMakesHappy: 'Drawing and building puzzles.',
    growthOpportunities: ['Speaking up in larger groups'],
    whatWorks: ['Gentle encouragement'],
    growthStory: `${student.firstName} is blossoming steadily with school and family partnership.`,
    perspectiveComparisons: parentAnswers.length > 0 && teacherAnswers.length > 0
      ? [{
          area: 'Confidence',
          parentObservation: parentAnswers[0].answer,
          teacherObservation: teacherAnswers[0].answer,
          insight: 'Comfortable in familiar settings and warming up in class.',
          supportAction: 'Start with pair sharing before group speaking.',
        }]
      : [],
  }))

  app.use(createAssistanceRouter({
    db,
    generateProfile,
    sessionSecret: 'test-session-secret-key-1234567890',
  }))

  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(r)),
      })
    })
  })
}

async function api(baseUrl, route, { method = 'GET', token = '', body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => null)
  return { status: res.status, data, headers: res.headers }
}

test('SQLite database runs migrations idempotently and persists data across DB close/reopen', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swotify-db-'))
  const dbPath = path.join(tmpDir, 'swotify-test.db')

  try {
    const db1 = openDatabase(dbPath)
    const migrations = getAppliedMigrations(db1)
    assert.equal(migrations.length, 1)
    assert.equal(migrations[0].version, '001')

    const srv1 = await createTestServer(db1)
    const loginRes = await api(srv1.baseUrl, '/api/auth/preview-session', {
      method: 'POST',
      body: { perspective: 'parent' },
    })
    assert.equal(loginRes.status, 200)
    const parentToken = loginRes.data.token

    const convRes = await api(srv1.baseUrl, '/api/assistance/conversations', {
      method: 'POST',
      token: parentToken,
      body: { studentId: 'SW-2026-0315', perspective: 'parent', language: 'ta' },
    })
    assert.equal(convRes.status, 201)
    const convId = convRes.data.conversation.id

    const obsRes = await api(srv1.baseUrl, `/api/assistance/conversations/${convId}/observations`, {
      method: 'POST',
      token: parentToken,
      body: {
        topic: 'Interests and talents',
        dimension: 'Interests & Passions',
        questionId: 'P2',
        questionTitle: 'What does your child genuinely love doing?',
        originalResponse: 'Diya loves painting butterflies at home.',
        capturedObservation: 'Shows strong creative joy in painting butterflies at home.',
      },
    })
    assert.equal(obsRes.status, 201)
    assert.equal(obsRes.data.observation.originalResponse, 'Diya loves painting butterflies at home.')
    assert.equal(obsRes.data.observation.capturedObservation, 'Shows strong creative joy in painting butterflies at home.')

    await srv1.close()
    db1.close()

    // Reopen SQLite file from disk to verify true persistence across restarts
    const db2 = openDatabase(dbPath)
    const srv2 = await createTestServer(db2)

    const fetched = await api(srv2.baseUrl, '/api/assistance/students/SW-2026-0315/observations/parent', {
      token: parentToken,
    })
    assert.equal(fetched.status, 200)
    assert.equal(fetched.data.observations.length, 1)
    assert.equal(fetched.data.observations[0].originalResponse, 'Diya loves painting butterflies at home.')
    assert.equal(fetched.data.observations[0].capturedObservation, 'Shows strong creative joy in painting butterflies at home.')

    await srv2.close()
    db2.close()
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Unauthorized access, cross-perspective access, and cross-student access are strictly rejected', async () => {
  const db = openDatabase(':memory:')
  // Add an unrelated family user and student to prove cross-student isolation
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO students (id, school_id, name, first_name, grade, section, created_at, updated_at)
     VALUES ('SW-2026-9999', 'SCH-SWOTIFY-01', 'Kabir Verma', 'Kabir', 'Grade 4', 'Section C', ?, ?)`,
  ).run(now, now)
  db.prepare(
    `INSERT INTO users (id, school_id, name, role, created_at)
     VALUES ('user-parent-other', 'SCH-SWOTIFY-01', 'Rohan Verma', 'parent', ?)`,
  ).run(now)
  db.prepare(
    `INSERT INTO user_student_access (user_id, student_id, perspective, relationship, created_at)
     VALUES ('user-parent-other', 'SW-2026-9999', 'parent', 'Son', ?)`,
  ).run(now)

  const srv = await createTestServer(db)
  try {
    // 1. Unauthenticated requests -> 401
    const unauth = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/observations/parent')
    assert.equal(unauth.status, 401)

    // 2. Tampered token -> 401
    const tampered = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/observations/parent', {
      token: 'eyJzdWIiOiJ1c2VyLXBhcmVudC1wcml5YSJ9.invalidsig',
    })
    assert.equal(tampered.status, 401)

    const parentAuth = await api(srv.baseUrl, '/api/auth/preview-session', {
      method: 'POST',
      body: { perspective: 'parent' },
    })
    const teacherAuth = await api(srv.baseUrl, '/api/auth/preview-session', {
      method: 'POST',
      body: { perspective: 'teacher' },
    })
    const otherParentToken = createSessionToken(
      { id: 'user-parent-other', role: 'parent', school_id: 'SCH-SWOTIFY-01' },
      { secret: 'test-session-secret-key-1234567890' },
    )

    // 3. Parent cannot create Teacher conversation or read Teacher observations -> 403
    const parentAsTeacherConv = await api(srv.baseUrl, '/api/assistance/conversations', {
      method: 'POST',
      token: parentAuth.data.token,
      body: { studentId: 'SW-2026-0315', perspective: 'teacher' },
    })
    assert.equal(parentAsTeacherConv.status, 403)

    const parentReadTeacher = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/observations/teacher', {
      token: parentAuth.data.token,
    })
    assert.equal(parentReadTeacher.status, 403)

    // 4. Teacher cannot create Parent conversation or read Parent observations -> 403
    const teacherAsParentConv = await api(srv.baseUrl, '/api/assistance/conversations', {
      method: 'POST',
      token: teacherAuth.data.token,
      body: { studentId: 'SW-2026-0315', perspective: 'parent' },
    })
    assert.equal(teacherAsParentConv.status, 403)

    const teacherReadParent = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/observations/parent', {
      token: teacherAuth.data.token,
    })
    assert.equal(teacherReadParent.status, 403)

    // 5. Unrelated parent cannot access Diya's data at all -> 403
    const otherReadDiya = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/observations/parent', {
      token: otherParentToken,
    })
    assert.equal(otherReadDiya.status, 403)

    const otherGenerateDiya = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/profiles/generate', {
      method: 'POST',
      token: otherParentToken,
    })
    assert.equal(otherGenerateDiya.status, 403)

    // 6. Preview auth endpoint refuses in NODE_ENV=production
    const prevEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
      const prodPreview = await api(srv.baseUrl, '/api/auth/preview-session', {
        method: 'POST',
        body: { perspective: 'parent' },
      })
      assert.equal(prodPreview.status, 403)
    } finally {
      process.env.NODE_ENV = prevEnv
    }
  } finally {
    await srv.close()
    db.close()
  }
})

test('Parent/Teacher separation, student isolation, duplicate prevention, conversation resume, and profile versioning', async () => {
  const db = openDatabase(':memory:')
  const srv = await createTestServer(db)

  try {
    const parentToken = (await api(srv.baseUrl, '/api/auth/preview-session', {
      method: 'POST',
      body: { perspective: 'parent' },
    })).data.token

    const teacherToken = (await api(srv.baseUrl, '/api/auth/preview-session', {
      method: 'POST',
      body: { perspective: 'teacher' },
    })).data.token

    // Start Parent conversation for Diya
    const diyaParentConv = await api(srv.baseUrl, '/api/assistance/conversations', {
      method: 'POST',
      token: parentToken,
      body: { studentId: 'SW-2026-0315', perspective: 'parent', language: 'en' },
    })
    assert.equal(diyaParentConv.status, 201)
    const convId = diyaParentConv.data.conversation.id

    // Save observation & test duplicate prevention
    const firstSave = await api(srv.baseUrl, `/api/assistance/conversations/${convId}/observations`, {
      method: 'POST',
      token: parentToken,
      body: {
        topic: 'Personality and strengths',
        dimension: 'Identity & Personality',
        questionId: 'P1',
        questionTitle: 'What makes your child special?',
        originalResponse: 'Diya is super caring and always helps her younger cousins.',
        clientDedupeKey: 'turn-diya-001',
      },
    })
    assert.equal(firstSave.status, 201)
    assert.equal(firstSave.data.duplicate, false)

    const duplicateSave = await api(srv.baseUrl, `/api/assistance/conversations/${convId}/observations`, {
      method: 'POST',
      token: parentToken,
      body: {
        topic: 'Personality and strengths',
        dimension: 'Identity & Personality',
        questionId: 'P1',
        questionTitle: 'What makes your child special?',
        originalResponse: 'Diya is super caring and always helps her younger cousins.',
        clientDedupeKey: 'turn-diya-001',
      },
    })
    assert.equal(duplicateSave.status, 200)
    assert.equal(duplicateSave.data.duplicate, true)
    assert.equal(duplicateSave.data.observation.id, firstSave.data.observation.id)

    // Pause conversation and verify safe resume returns exact same conversation + observations
    const paused = await api(srv.baseUrl, `/api/assistance/conversations/${convId}`, {
      method: 'PATCH',
      token: parentToken,
      body: { status: 'paused', topicIndex: 1 },
    })
    assert.equal(paused.status, 200)
    assert.equal(paused.data.conversation.status, 'paused')

    const resumed = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/conversations/active?perspective=parent', {
      token: parentToken,
    })
    assert.equal(resumed.status, 200)
    assert.equal(resumed.data.conversation.id, convId)
    assert.equal(resumed.data.conversation.observations.length, 1)

    // Add Teacher observation for Diya
    const diyaTeacherConv = await api(srv.baseUrl, '/api/assistance/conversations', {
      method: 'POST',
      token: teacherToken,
      body: { studentId: 'SW-2026-0315', perspective: 'teacher', language: 'en' },
    })
    assert.equal(diyaTeacherConv.status, 201)

    const teacherObs = await api(
      srv.baseUrl,
      `/api/assistance/conversations/${diyaTeacherConv.data.conversation.id}/observations`,
      {
        method: 'POST',
        token: teacherToken,
        body: {
          topic: 'Classroom strengths',
          dimension: 'Identity & Personality',
          questionId: 'T1',
          questionTitle: 'What makes this student stand out?',
          originalResponse: 'Diya listens attentively and shares crayons with classmates.',
        },
      },
    )
    assert.equal(teacherObs.status, 201)

    // Add Parent observation for Arjun (different student) — must NEVER appear in Diya's records
    const arjunConv = await api(srv.baseUrl, '/api/assistance/conversations', {
      method: 'POST',
      token: parentToken,
      body: { studentId: 'SW-2026-0208', perspective: 'parent', language: 'en' },
    })
    await api(srv.baseUrl, `/api/assistance/conversations/${arjunConv.data.conversation.id}/observations`, {
      method: 'POST',
      token: parentToken,
      body: {
        topic: 'Interests and talents',
        originalResponse: 'Arjun loves building Lego rockets.',
      },
    })

    // Verify separate Parent & Teacher lists for Diya do not bleed into each other or Arjun
    const diyaParentList = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/observations/parent', {
      token: parentToken,
    })
    assert.equal(diyaParentList.data.observations.length, 1)
    assert.equal(diyaParentList.data.observations[0].perspective, 'parent')
    assert.doesNotMatch(JSON.stringify(diyaParentList.data), /Lego rockets/)

    const diyaTeacherList = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/observations/teacher', {
      token: teacherToken,
    })
    assert.equal(diyaTeacherList.data.observations.length, 1)
    assert.equal(diyaTeacherList.data.observations[0].perspective, 'teacher')

    // Generate Growth DNA profile v1 -> combines Parent + Teacher observations & stores verified record separately
    const v1 = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/profiles/generate', {
      method: 'POST',
      token: parentToken,
    })
    assert.equal(v1.status, 201)
    assert.equal(v1.data.profile.version, 1)
    assert.equal(v1.data.profile.sourceType, 'ai_interpretation')
    assert.equal(v1.data.profile.verifiedSchoolRecord.sourceType, 'verified_record')
    assert.equal(v1.data.profile.verifiedSchoolRecord.name, 'Diya Krishnan')
    assert.equal(v1.data.profile.parentObservationIds.length, 1)
    assert.equal(v1.data.profile.teacherObservationIds.length, 1)
    assert.equal(v1.data.profile.data.perspectiveComparisons.length, 1)

    // Add a second Parent observation and generate v2 -> increments version cleanly
    await api(srv.baseUrl, `/api/assistance/conversations/${convId}/observations`, {
      method: 'POST',
      token: parentToken,
      body: {
        topic: 'Learning preferences',
        originalResponse: 'Avalukku padam paathu kathukka romba pudikkum.',
      },
    })

    const v2 = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/profiles/generate', {
      method: 'POST',
      token: teacherToken,
    })
    assert.equal(v2.status, 201)
    assert.equal(v2.data.profile.version, 2)
    assert.equal(v2.data.profile.parentObservationIds.length, 2)

    // Latest returns v2; versions list returns [v2, v1]; v1 remains intact
    const latest = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/profiles/latest', {
      token: parentToken,
    })
    assert.equal(latest.data.profile.version, 2)

    const allVersions = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/profiles', {
      token: parentToken,
    })
    assert.deepEqual(allVersions.data.profiles.map((p) => p.version), [2, 1])

    const historicalV1 = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/profiles/1', {
      token: parentToken,
    })
    assert.equal(historicalV1.status, 200)
    assert.equal(historicalV1.data.profile.version, 1)
    assert.equal(historicalV1.data.profile.parentObservationIds.length, 1)
  } finally {
    await srv.close()
    db.close()
  }
})

test('localStorage migration imports authorized records, skips duplicates, and rejects unauthorized perspectives/students', async () => {
  const db = openDatabase(':memory:')
  const srv = await createTestServer(db)

  try {
    const parentToken = (await api(srv.baseUrl, '/api/auth/preview-session', {
      method: 'POST',
      body: { perspective: 'parent' },
    })).data.token

    const legacySnapshot = {
      'SW-2026-0315': {
        activeRole: 'parent',
        parent: {
          language: 'ta',
          capturedAnswers: [
            {
              questionId: 'P1',
              dimension: 'Identity & Personality',
              topic: 'Personality and strengths',
              originalResponse: 'Diya is cheerful and empathetic.',
              timestamp: '2026-12-10T09:00:00.000Z',
            },
            {
              questionId: 'P2',
              originalResponse: '   ', // invalid empty entry -> reported in errors
            },
          ],
        },
        teacher: {
          language: 'en',
          capturedAnswers: [
            {
              questionId: 'T1',
              originalResponse: 'Teacher note that Parent user MUST NOT be allowed to import.',
            },
          ],
        },
      },
      'SW-UNKNOWN-999': {
        parent: {
          capturedAnswers: [
            { questionId: 'P1', originalResponse: 'Unauthorized student note.' },
          ],
        },
      },
    }

    const firstMigration = await api(srv.baseUrl, '/api/assistance/migrate-local', {
      method: 'POST',
      token: parentToken,
      body: { records: legacySnapshot },
    })
    assert.equal(firstMigration.status, 200)
    assert.equal(firstMigration.data.importedCount, 1)
    assert.equal(firstMigration.data.skippedDuplicates, 0)
    assert.equal(firstMigration.data.rejected.length, 2) // teacher perspective + unknown student
    assert.equal(firstMigration.data.errors.length, 1) // empty observation

    // Running migration a second time MUST NOT create duplicates
    const secondMigration = await api(srv.baseUrl, '/api/assistance/migrate-local', {
      method: 'POST',
      token: parentToken,
      body: { records: legacySnapshot },
    })
    assert.equal(secondMigration.status, 200)
    assert.equal(secondMigration.data.importedCount, 0)
    assert.equal(secondMigration.data.skippedDuplicates, 1)
  } finally {
    await srv.close()
    db.close()
  }
})

test('Phase 2.5 validation: expired tokens, cross-school access, profile history auth, FK integrity, idempotent migrations, and cross-path deduplication', async () => {
  const db = openDatabase(':memory:')
  const now = new Date().toISOString()

  // Repeated migrations are idempotent and leave FK integrity clean
  assert.deepEqual(runMigrations(db), [])
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])

  // SQLite foreign keys strictly reject orphan observations
  assert.throws(() => {
    db.prepare(
      `INSERT INTO assistance_observations (
         id, conversation_id, student_id, perspective, user_id,
         topic, original_response, captured_observation, language, source_type,
         dedupe_key, observed_at, created_at
       ) VALUES ('obs_orphan', 'conv_missing', 'SW-2026-0315', 'parent', 'user-parent-priya',
         'Topic', 'Text', 'Text', 'en', 'direct_observation', 'k1', ?, ?)`,
    ).run(now, now)
  }, /FOREIGN KEY/i)

  // Add a second school, cross-school admin, and even a misconfigured cross-school ACL row
  db.prepare(
    `INSERT INTO schools (id, name, academic_year, created_at)
     VALUES ('SCH-OTHER-02', 'Other School', 'AY 2026-27', ?)`,
  ).run(now)
  db.prepare(
    `INSERT INTO users (id, school_id, name, role, created_at)
     VALUES ('user-admin-other', 'SCH-OTHER-02', 'Other Admin', 'admin', ?)`,
  ).run(now)
  db.prepare(
    `INSERT INTO users (id, school_id, name, role, created_at)
     VALUES ('user-parent-cross', 'SCH-OTHER-02', 'Cross School Parent', 'parent', ?)`,
  ).run(now)
  db.prepare(
    `INSERT INTO user_student_access (user_id, student_id, perspective, relationship, created_at)
     VALUES ('user-parent-cross', 'SW-2026-0315', 'parent', 'Stale Link', ?)`,
  ).run(now)

  const srv = await createTestServer(db)
  try {
    // 1. Expired token -> 401
    const expiredToken = createSessionToken(
      { id: 'user-parent-priya', role: 'parent', school_id: 'SCH-SWOTIFY-01' },
      { secret: 'test-session-secret-key-1234567890', now: Date.now() - 60_000, ttlMs: 1_000 },
    )
    const expRes = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/observations/parent', {
      token: expiredToken,
    })
    assert.equal(expRes.status, 401)

    // 2. Cross-school admin & cross-school parent -> 403 on observations, profile gen, and profile history
    const otherAdminToken = createSessionToken(
      { id: 'user-admin-other', role: 'admin', school_id: 'SCH-OTHER-02' },
      { secret: 'test-session-secret-key-1234567890' },
    )
    const crossParentToken = createSessionToken(
      { id: 'user-parent-cross', role: 'parent', school_id: 'SCH-OTHER-02' },
      { secret: 'test-session-secret-key-1234567890' },
    )

    for (const token of [otherAdminToken, crossParentToken]) {
      assert.equal((await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/observations/parent', { token })).status, 403)
      assert.equal((await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/profiles/generate', { method: 'POST', token })).status, 403)
      assert.equal((await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/profiles', { token })).status, 403)
      assert.equal((await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/profiles/latest', { token })).status, 403)
      assert.equal((await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/profiles/1', { token })).status, 403)
    }

    // 3. Cross-path duplicate prevention: live save with key A + retry with different key B + migrate-local
    const parentToken = (await api(srv.baseUrl, '/api/auth/preview-session', {
      method: 'POST',
      body: { perspective: 'parent' },
    })).data.token

    const conv = await api(srv.baseUrl, '/api/assistance/conversations', {
      method: 'POST',
      token: parentToken,
      body: { studentId: 'SW-2026-0315', perspective: 'parent', language: 'en' },
    })
    const convId = conv.data.conversation.id

    const first = await api(srv.baseUrl, `/api/assistance/conversations/${convId}/observations`, {
      method: 'POST',
      token: parentToken,
      body: {
        topic: 'Interests and talents',
        originalResponse: 'Diya enjoys solving jigsaw puzzles.',
        clientDedupeKey: 'key-timestamp-01',
      },
    })
    assert.equal(first.status, 201)

    // Same text submitted seconds later with a different clientDedupeKey -> caught as duplicate!
    const second = await api(srv.baseUrl, `/api/assistance/conversations/${convId}/observations`, {
      method: 'POST',
      token: parentToken,
      body: {
        topic: 'Interests and talents',
        originalResponse: '  Diya   enjoys solving jigsaw puzzles. ',
        clientDedupeKey: 'key-timestamp-02',
      },
    })
    assert.equal(second.status, 200)
    assert.equal(second.data.duplicate, true)

    // Legacy migration containing the same text -> skipped as duplicate!
    const mig = await api(srv.baseUrl, '/api/assistance/migrate-local', {
      method: 'POST',
      token: parentToken,
      body: {
        records: {
          'SW-2026-0315': {
            parent: {
              capturedAnswers: [{ originalResponse: 'Diya enjoys solving jigsaw puzzles.' }],
            },
          },
        },
      },
    })
    assert.equal(mig.status, 200)
    assert.equal(mig.data.importedCount, 0)
    assert.equal(mig.data.skippedDuplicates, 1)

    // Strictly 1 row persisted
    const allObs = await api(srv.baseUrl, '/api/assistance/students/SW-2026-0315/observations/parent', {
      token: parentToken,
    })
    assert.equal(allObs.data.observations.length, 1)
  } finally {
    await srv.close()
    db.close()
  }
})
