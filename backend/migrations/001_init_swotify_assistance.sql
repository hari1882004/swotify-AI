-- Swotify Phase 2: Persistent storage for Swotify Assistance conversations,
-- captured observations, and versioned Student Growth DNA profiles.

CREATE TABLE IF NOT EXISTS schools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  academic_year TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('parent', 'teacher', 'admin')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES schools(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  first_name TEXT NOT NULL,
  grade TEXT NOT NULL,
  section TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_student_access (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  perspective TEXT NOT NULL CHECK (perspective IN ('parent', 'teacher')),
  relationship TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (user_id, student_id, perspective)
);

CREATE INDEX IF NOT EXISTS idx_user_student_access_user
  ON user_student_access (user_id, student_id, perspective);

CREATE TABLE IF NOT EXISTS assistance_conversations (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  perspective TEXT NOT NULL CHECK (perspective IN ('parent', 'teacher')),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed')),
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'ta', 'tanglish', 'auto')),
  question_index INTEGER NOT NULL DEFAULT 0,
  topic_index INTEGER NOT NULL DEFAULT 0,
  messages_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT NOT NULL,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_assistance_conversations_student_perspective
  ON assistance_conversations (student_id, perspective, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_assistance_conversations_user
  ON assistance_conversations (user_id, student_id, perspective);

CREATE TABLE IF NOT EXISTS assistance_observations (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES assistance_conversations(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  perspective TEXT NOT NULL CHECK (perspective IN ('parent', 'teacher')),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  topic TEXT NOT NULL,
  dimension TEXT NOT NULL DEFAULT 'Observation',
  question_id TEXT NOT NULL DEFAULT '',
  question_title TEXT NOT NULL DEFAULT '',
  original_response TEXT NOT NULL,
  captured_observation TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'ta', 'tanglish')),
  source_type TEXT NOT NULL DEFAULT 'direct_observation'
    CHECK (source_type IN ('direct_observation', 'ai_interpretation', 'verified_record')),
  dedupe_key TEXT NOT NULL,
  observed_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (student_id, perspective, dedupe_key)
);

CREATE INDEX IF NOT EXISTS idx_assistance_observations_student_perspective
  ON assistance_observations (student_id, perspective, observed_at ASC);

CREATE INDEX IF NOT EXISTS idx_assistance_observations_conversation
  ON assistance_observations (conversation_id, observed_at ASC);

CREATE TABLE IF NOT EXISTS student_growth_profiles (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  generated_by_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  parent_observation_ids_json TEXT NOT NULL DEFAULT '[]',
  teacher_observation_ids_json TEXT NOT NULL DEFAULT '[]',
  ai_synthesis_json TEXT NOT NULL,
  verified_school_record_json TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'ai_interpretation'
    CHECK (source_type = 'ai_interpretation'),
  generated_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (student_id, version)
);

CREATE INDEX IF NOT EXISTS idx_student_growth_profiles_student_version
  ON student_growth_profiles (student_id, version DESC);
