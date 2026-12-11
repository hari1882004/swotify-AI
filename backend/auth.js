import crypto from 'node:crypto'

const SESSION_COOKIE_NAME = 'swotify_session'
const DEFAULT_TTL_MS = 12 * 60 * 60 * 1000 // 12 hours
const EPHEMERAL_DEV_SECRET = crypto.randomBytes(32).toString('hex')

export function getSessionSecret() {
  const configured = (process.env.SWOTIFY_SESSION_SECRET || '').trim()
  if (configured.length >= 16) return configured
  if (process.env.NODE_ENV === 'production') {
    const err = new Error('SWOTIFY_SESSION_SECRET must be configured in production.')
    err.statusCode = 500
    throw err
  }
  return EPHEMERAL_DEV_SECRET
}

export function isPreviewAuthEnabled() {
  if (process.env.NODE_ENV === 'production') return false
  if (process.env.DISABLE_PREVIEW_AUTH === 'true') return false
  return true
}

export function createSessionToken(user, { ttlMs = DEFAULT_TTL_MS, secret = getSessionSecret(), now = Date.now() } = {}) {
  const payload = {
    sub: user.id,
    role: user.role,
    schoolId: user.school_id || user.schoolId,
    iat: now,
    exp: now + ttlMs,
    jti: crypto.randomUUID(),
  }
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const sig = signPayload(encoded, secret)
  return `${encoded}.${sig}`
}

export function verifySessionToken(token, { secret = getSessionSecret(), now = Date.now() } = {}) {
  if (typeof token !== 'string' || !token.includes('.')) return null
  const parts = token.split('.')
  if (parts.length !== 2) return null
  const [encoded, providedSig] = parts
  if (!encoded || !providedSig) return null

  const expectedSig = signPayload(encoded, secret)
  const a = Buffer.from(providedSig, 'utf8')
  const b = Buffer.from(expectedSig, 'utf8')
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    if (!payload || typeof payload.sub !== 'string' || typeof payload.exp !== 'number') return null
    if (payload.exp <= now) return null
    return payload
  } catch {
    return null
  }
}

export function extractTokenFromRequest(req) {
  const authHeader = req.headers?.authorization
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim()
  }
  const cookieHeader = req.headers?.cookie
  if (typeof cookieHeader === 'string' && cookieHeader) {
    const cookies = cookieHeader.split(';')
    for (const part of cookies) {
      const idx = part.indexOf('=')
      if (idx === -1) continue
      const name = part.slice(0, idx).trim()
      if (name === SESSION_COOKIE_NAME) {
        return decodeURIComponent(part.slice(idx + 1).trim())
      }
    }
  }
  return ''
}

export function formatSessionCookie(token, maxAgeSec = Math.floor(DEFAULT_TTL_MS / 1000)) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ]
  if (process.env.NODE_ENV === 'production') {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function createAuthMiddleware(db, { secret } = {}) {
  return function requireAuth(req, res, next) {
    const token = extractTokenFromRequest(req)
    if (!token) {
      res.status(401).json({ ok: false, error: 'Authentication required.' })
      return
    }

    let payload
    try {
      payload = verifySessionToken(token, { secret: secret || getSessionSecret() })
    } catch {
      res.status(500).json({ ok: false, error: 'Authentication service is not configured.' })
      return
    }

    if (!payload) {
      res.status(401).json({ ok: false, error: 'Invalid or expired session.' })
      return
    }

    const user = db
      .prepare('SELECT id, school_id, name, role FROM users WHERE id = ?')
      .get(payload.sub)

    if (!user) {
      res.status(401).json({ ok: false, error: 'User account not found.' })
      return
    }

    req.authUser = {
      id: user.id,
      schoolId: user.school_id,
      name: user.name,
      role: user.role,
    }
    next()
  }
}

export function getUserAuthorizedAccess(db, userId) {
  return db
    .prepare(
      `SELECT usa.student_id AS studentId, usa.perspective, usa.relationship,
              s.name, s.first_name AS firstName, s.grade, s.section, s.school_id AS schoolId
         FROM user_student_access usa
         JOIN students s ON s.id = usa.student_id
        WHERE usa.user_id = ?
        ORDER BY usa.student_id ASC, usa.perspective ASC`,
    )
    .all(userId)
}

export function getVerifiedStudent(db, studentId) {
  if (typeof studentId !== 'string' || !studentId.trim()) return null
  const row = db
    .prepare(
      `SELECT id, school_id AS schoolId, name, first_name AS firstName, grade, section
         FROM students
        WHERE id = ?`,
    )
    .get(studentId.trim())
  return row || null
}

/**
 * Verifies that `authUser` is authorized to act on `studentId` under `perspective` ('parent' | 'teacher').
 * School admins within the same school are also authorized.
 */
export function authorizeStudentPerspective(db, authUser, studentId, perspective) {
  if (!authUser || !studentId) {
    return { ok: false, statusCode: 401, error: 'Authentication required.' }
  }
  if (perspective !== 'parent' && perspective !== 'teacher') {
    return { ok: false, statusCode: 400, error: 'Perspective must be parent or teacher.' }
  }

  const student = getVerifiedStudent(db, studentId)
  if (!student) {
    return { ok: false, statusCode: 403, error: 'You are not authorized to access this student record.' }
  }

  if (authUser.schoolId !== student.schoolId) {
    return { ok: false, statusCode: 403, error: 'You are not authorized to access records from another school.' }
  }

  if (authUser.role === 'admin') {
    return { ok: true, student, perspective }
  }

  const grant = db
    .prepare(
      `SELECT id FROM user_student_access
        WHERE user_id = ? AND student_id = ? AND perspective = ?`,
    )
    .get(authUser.id, student.id, perspective)

  if (!grant) {
    return {
      ok: false,
      statusCode: 403,
      error: `You are not authorized for the ${perspective} perspective on this student.`,
    }
  }

  return { ok: true, student, perspective }
}

/**
 * Verifies that `authUser` is authorized for ANY perspective on `studentId` (used for viewing
 * combined 360° Growth DNA profiles and triggering server-side profile generation).
 */
export function authorizeStudentAccess(db, authUser, studentId) {
  if (!authUser || !studentId) {
    return { ok: false, statusCode: 401, error: 'Authentication required.' }
  }

  const student = getVerifiedStudent(db, studentId)
  if (!student) {
    return { ok: false, statusCode: 403, error: 'You are not authorized to access this student record.' }
  }

  if (authUser.schoolId !== student.schoolId) {
    return { ok: false, statusCode: 403, error: 'You are not authorized to access records from another school.' }
  }

  if (authUser.role === 'admin') {
    return { ok: true, student, perspectives: ['parent', 'teacher'] }
  }

  const grants = db
    .prepare(
      `SELECT perspective FROM user_student_access
        WHERE user_id = ? AND student_id = ?`,
    )
    .all(authUser.id, student.id)

  if (grants.length === 0) {
    return { ok: false, statusCode: 403, error: 'You are not authorized to access this student record.' }
  }

  return {
    ok: true,
    student,
    perspectives: grants.map((g) => g.perspective),
  }
}

export function resolvePreviewUser(db, perspective) {
  const targetId = perspective === 'teacher' ? 'user-teacher-meena' : 'user-parent-priya'
  const row = db
    .prepare('SELECT id, school_id AS schoolId, name, role FROM users WHERE id = ?')
    .get(targetId)
  return row || null
}

function signPayload(encoded, secret) {
  return crypto.createHmac('sha256', secret).update(encoded).digest('base64url')
}
