import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_DB_PATH = path.join(__dirname, 'data', 'swotify.db')
export const MIGRATIONS_DIR = path.join(__dirname, 'migrations')

export const PREVIEW_SCHOOL = {
  id: 'SCH-SWOTIFY-01',
  name: 'Swotify Learning Academy',
  academicYear: 'AY 2026-27',
}

export const PREVIEW_STUDENTS = [
  {
    id: 'SW-2026-0142',
    name: 'Ananya Krishnan',
    firstName: 'Ananya',
    grade: 'Grade 6',
    section: 'Section A',
  },
  {
    id: 'SW-2026-0208',
    name: 'Arjun Krishnan',
    firstName: 'Arjun',
    grade: 'Grade 3',
    section: 'Section B',
  },
  {
    id: 'SW-2026-0315',
    name: 'Diya Krishnan',
    firstName: 'Diya',
    grade: 'Grade 1',
    section: 'Section A',
  },
]

export const PREVIEW_USERS = [
  {
    id: 'user-parent-priya',
    name: 'Priya Krishnan',
    role: 'parent',
    access: [
      { studentId: 'SW-2026-0142', perspective: 'parent', relationship: 'Daughter' },
      { studentId: 'SW-2026-0208', perspective: 'parent', relationship: 'Son' },
      { studentId: 'SW-2026-0315', perspective: 'parent', relationship: 'Daughter' },
    ],
  },
  {
    id: 'user-teacher-meena',
    name: 'Meena Nair',
    role: 'teacher',
    access: [
      { studentId: 'SW-2026-0142', perspective: 'teacher', relationship: 'Class Teacher' },
      { studentId: 'SW-2026-0208', perspective: 'teacher', relationship: 'Class Teacher' },
      { studentId: 'SW-2026-0315', perspective: 'teacher', relationship: 'Class Teacher' },
    ],
  },
]

export function openDatabase(dbPath = process.env.SWOTIFY_DB_PATH || DEFAULT_DB_PATH, options = {}) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  }

  const db = new DatabaseSync(dbPath)
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec('PRAGMA busy_timeout = 5000;')
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;')
  }

  runMigrations(db, options.migrationsDir || MIGRATIONS_DIR)

  if (options.seedPreview !== false) {
    seedPreviewSchoolData(db)
  }

  return db
}

export function runMigrations(db, migrationsDir = MIGRATIONS_DIR) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `)

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => /^\d+_.*\.sql$/i.test(file))
    .sort()

  const appliedRows = db.prepare('SELECT version FROM schema_migrations').all()
  const applied = new Set(appliedRows.map((row) => row.version))
  const insertMigration = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
  )

  const newlyApplied = []
  for (const file of files) {
    const version = file.split('_')[0]
    if (applied.has(version)) continue

    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8')
    db.exec('BEGIN IMMEDIATE;')
    try {
      db.exec(sql)
      insertMigration.run(version, file, new Date().toISOString())
      db.exec('COMMIT;')
      newlyApplied.push(file)
    } catch (err) {
      db.exec('ROLLBACK;')
      throw err
    }
  }

  return newlyApplied
}

export function seedPreviewSchoolData(db) {
  const now = new Date().toISOString()

  db.exec('BEGIN IMMEDIATE;')
  try {
    db.prepare(
      `INSERT OR IGNORE INTO schools (id, name, academic_year, created_at)
       VALUES (?, ?, ?, ?)`,
    ).run(PREVIEW_SCHOOL.id, PREVIEW_SCHOOL.name, PREVIEW_SCHOOL.academicYear, now)

    const insertStudent = db.prepare(
      `INSERT OR IGNORE INTO students (id, school_id, name, first_name, grade, section, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    for (const student of PREVIEW_STUDENTS) {
      insertStudent.run(
        student.id,
        PREVIEW_SCHOOL.id,
        student.name,
        student.firstName,
        student.grade,
        student.section,
        now,
        now,
      )
    }

    const insertUser = db.prepare(
      `INSERT OR IGNORE INTO users (id, school_id, name, role, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    const insertAccess = db.prepare(
      `INSERT OR IGNORE INTO user_student_access (user_id, student_id, perspective, relationship, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )

    for (const user of PREVIEW_USERS) {
      insertUser.run(user.id, PREVIEW_SCHOOL.id, user.name, user.role, now)
      for (const entry of user.access) {
        insertAccess.run(user.id, entry.studentId, entry.perspective, entry.relationship, now)
      }
    }

    db.exec('COMMIT;')
  } catch (err) {
    db.exec('ROLLBACK;')
    throw err
  }
}

export function getAppliedMigrations(db) {
  return db.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC').all()
}
