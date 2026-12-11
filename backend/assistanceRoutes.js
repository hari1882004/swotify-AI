import express from 'express'
import { generateGrowthProfile } from './assistance.js'
import {
  createAuthMiddleware,
  createSessionToken,
  formatSessionCookie,
  getUserAuthorizedAccess,
  isPreviewAuthEnabled,
  resolvePreviewUser,
} from './auth.js'
import {
  createOrResumeConversation,
  getActiveConversation,
  getAllObservationsForProfileSynthesis,
  getGrowthProfileVersion,
  getLatestGrowthProfile,
  getObservationCounts,
  listGrowthProfileVersions,
  listPerspectiveObservations,
  listStudentConversations,
  migrateLocalStorageRecords,
  saveGrowthProfileVersion,
  saveObservation,
  updateConversation,
} from './assistanceStore.js'

export function createAssistanceRouter({
  db,
  generateProfile = generateGrowthProfile,
  sessionSecret,
} = {}) {
  const router = express.Router()
  const requireAuth = createAuthMiddleware(db, { secret: sessionSecret })

  /**
   * Local-preview-only session bootstrap.
   * Disabled automatically when NODE_ENV === 'production' or DISABLE_PREVIEW_AUTH === 'true'.
   * Issues a real HMAC-signed session token for a seeded preview persona so server-side
   * RBAC + student-perspective authorization is strictly enforced on every persistence API.
   */
  router.post('/api/auth/preview-session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    if (!isPreviewAuthEnabled()) {
      res.status(403).json({
        ok: false,
        error: 'Preview session bootstrap is disabled in production. Configure a real identity provider.',
      })
      return
    }

    const perspective = req.body?.perspective === 'teacher' ? 'teacher' : req.body?.perspective === 'parent' ? 'parent' : ''
    if (!perspective) {
      res.status(400).json({ ok: false, error: 'Perspective must be parent or teacher.' })
      return
    }

    const user = resolvePreviewUser(db, perspective)
    if (!user) {
      res.status(404).json({ ok: false, error: 'Preview account not found.' })
      return
    }

    const token = createSessionToken(user, { secret: sessionSecret })
    const authorizedAccess = getUserAuthorizedAccess(db, user.id)
    res.setHeader('Set-Cookie', formatSessionCookie(token))
    res.json({
      ok: true,
      previewOnly: true,
      token,
      user,
      authorizedAccess,
    })
  })

  router.get('/api/auth/me', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const authorizedAccess = getUserAuthorizedAccess(db, req.authUser.id)
    res.json({
      ok: true,
      user: req.authUser,
      authorizedAccess,
    })
  })

  /** Create a new assistance conversation or safely resume an unfinished one. */
  router.post('/api/assistance/conversations', requireAuth, (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const result = createOrResumeConversation(db, req.authUser, {
      studentId: body.studentId,
      perspective: body.perspective,
      language: body.language,
      resumeIfUnfinished: body.resumeIfUnfinished !== false,
      openingMessages: body.openingMessages,
      conversationId: body.conversationId,
    })
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    res.status(result.resumed ? 200 : 201).json(result)
  })

  /** Retrieve conversations for an authorized student (strictly filtered to authorized perspectives). */
  router.get('/api/assistance/students/:studentId/conversations', requireAuth, (req, res) => {
    const perspective = typeof req.query?.perspective === 'string' ? req.query.perspective.trim() : ''
    const result = listStudentConversations(db, req.authUser, {
      studentId: req.params.studentId,
      perspective,
    })
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    res.json(result)
  })

  /** Retrieve the latest unfinished (active/paused) conversation for safe resume. */
  router.get('/api/assistance/students/:studentId/conversations/active', requireAuth, (req, res) => {
    const perspective = typeof req.query?.perspective === 'string' ? req.query.perspective.trim() : ''
    const result = getActiveConversation(db, req.authUser, {
      studentId: req.params.studentId,
      perspective,
    })
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    res.json(result)
  })

  /** Update conversation status, language, progress indices, or transcript messages. */
  router.patch('/api/assistance/conversations/:conversationId', requireAuth, (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const result = updateConversation(db, req.authUser, req.params.conversationId, {
      status: body.status,
      language: body.language,
      questionIndex: body.questionIndex,
      topicIndex: body.topicIndex,
      messages: body.messages,
    })
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    res.json(result)
  })

  /** Save a captured observation inside an authorized conversation (deduplicated). */
  router.post('/api/assistance/conversations/:conversationId/observations', requireAuth, (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {}
    const result = saveObservation(db, req.authUser, req.params.conversationId, body)
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    res.status(result.duplicate ? 200 : 201).json(result)
  })

  /** Retrieve Parent observations separately (requires authorized parent or school admin). */
  router.get('/api/assistance/students/:studentId/observations/parent', requireAuth, (req, res) => {
    const result = listPerspectiveObservations(db, req.authUser, {
      studentId: req.params.studentId,
      perspective: 'parent',
    })
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    res.json(result)
  })

  /** Retrieve Teacher observations separately (requires authorized teacher or school admin). */
  router.get('/api/assistance/students/:studentId/observations/teacher', requireAuth, (req, res) => {
    const result = listPerspectiveObservations(db, req.authUser, {
      studentId: req.params.studentId,
      perspective: 'teacher',
    })
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    res.json(result)
  })

  /** Retrieve separate Parent and Teacher observation counts for an authorized student. */
  router.get('/api/assistance/students/:studentId/observations/counts', requireAuth, (req, res) => {
    const result = getObservationCounts(db, req.authUser, req.params.studentId)
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    res.json(result)
  })

  /** Generate and persist a new versioned Student Growth DNA profile from authoritative DB records. */
  router.post('/api/assistance/students/:studentId/profiles/generate', requireAuth, async (req, res) => {
    const gathered = getAllObservationsForProfileSynthesis(db, req.authUser, req.params.studentId)
    if (!gathered.ok) {
      res.status(gathered.statusCode || 403).json({ ok: false, error: gathered.error })
      return
    }

    const { student, parentObservations, teacherObservations } = gathered
    if (parentObservations.length === 0 && teacherObservations.length === 0) {
      res.status(400).json({
        ok: false,
        error: 'Share at least one parent or teacher observation before generating a profile.',
      })
      return
    }

    try {
      const synthesis = await generateProfile({
        student: {
          id: student.id,
          name: student.name,
          firstName: student.firstName,
          grade: student.grade,
          section: student.section,
        },
        parentAnswers: parentObservations.map((obs) => ({
          questionId: obs.questionId,
          dimension: obs.dimension,
          questionTitle: obs.questionTitle,
          answer: obs.originalResponse,
        })),
        teacherAnswers: teacherObservations.map((obs) => ({
          questionId: obs.questionId,
          dimension: obs.dimension,
          questionTitle: obs.questionTitle,
          answer: obs.originalResponse,
        })),
      })

      const saved = saveGrowthProfileVersion(db, req.authUser, {
        studentId: student.id,
        parentObservationIds: parentObservations.map((obs) => obs.id),
        teacherObservationIds: teacherObservations.map((obs) => obs.id),
        aiSynthesis: synthesis,
      })
      if (!saved.ok) {
        res.status(saved.statusCode || 500).json({ ok: false, error: saved.error })
        return
      }

      res.status(201).json({
        ok: true,
        profile: saved.profile,
        counts: {
          parent: parentObservations.length,
          teacher: teacherObservations.length,
        },
      })
    } catch (err) {
      const status = err?.statusCode || 502
      res.status(status).json({
        ok: false,
        error: err?.message || 'Could not generate the 360° Growth Profile. Please try again.',
      })
    }
  })

  /** Retrieve the latest saved Growth DNA profile for an authorized student. */
  router.get('/api/assistance/students/:studentId/profiles/latest', requireAuth, (req, res) => {
    const result = getLatestGrowthProfile(db, req.authUser, req.params.studentId)
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    const countsResult = getObservationCounts(db, req.authUser, req.params.studentId)
    res.json({
      ...result,
      counts: countsResult.ok ? countsResult.counts : { parent: 0, teacher: 0 },
    })
  })

  /** Retrieve all saved Growth DNA profile versions (latest + previous versions). */
  router.get('/api/assistance/students/:studentId/profiles', requireAuth, (req, res) => {
    const result = listGrowthProfileVersions(db, req.authUser, req.params.studentId)
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    res.json(result)
  })

  /** Retrieve a specific historical Growth DNA profile version. */
  router.get('/api/assistance/students/:studentId/profiles/:version', requireAuth, (req, res) => {
    const result = getGrowthProfileVersion(db, req.authUser, req.params.studentId, req.params.version)
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    res.json(result)
  })

  /** Safely migrate legacy localStorage (`swotify.assistance.v1`) records for authorized user. */
  router.post('/api/assistance/migrate-local', requireAuth, (req, res) => {
    const records = req.body?.records
    const result = migrateLocalStorageRecords(db, req.authUser, records)
    if (!result.ok) {
      res.status(result.statusCode || 400).json({ ok: false, error: result.error })
      return
    }
    res.json(result)
  })

  return router
}
