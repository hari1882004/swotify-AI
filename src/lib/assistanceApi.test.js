import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildClientDedupeKey,
  clearAssistanceSessionCache,
  flushPendingObservations,
  getPendingObservationCount,
  loadStudentAssistanceBundle,
  migrateLegacyLocalRecordsApi,
  saveObservationApi,
} from './assistanceApi.js'
import { isMeaningfulObservation } from '../data/assistanceQuestions.js'
import { getLegacyLocalRecordsForPerspective } from './assistanceStorage.js'

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map.entries()),
  }
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

test('Interrupted network request queues observation locally and flushes cleanly when connection returns', async () => {
  clearAssistanceSessionCache()
  const storage = createMemoryStorage()
  let networkOnline = false
  let savedCount = 0

  const fakeFetch = async (url) => {
    if (url === '/api/auth/preview-session') {
      return jsonResponse({ ok: true, token: 'tok-parent', user: { id: 'user-parent-priya', role: 'parent' } })
    }
    if (!networkOnline) {
      throw new TypeError('Failed to fetch')
    }
    if (url === '/api/assistance/conversations') {
      return jsonResponse({ ok: true, conversation: { id: 'conv_101' } }, 201)
    }
    if (url === '/api/assistance/conversations/conv_101/observations') {
      savedCount += 1
      return jsonResponse({
        ok: true,
        duplicate: false,
        observation: { id: 'obs_101', originalResponse: 'Diya loves drawing rainbows.' },
      }, 201)
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const obs = {
    topic: 'Interests and talents',
    dimension: 'Interests & Passions',
    questionId: 'P2',
    questionTitle: 'What does your child genuinely love doing?',
    originalResponse: 'Diya loves drawing rainbows.',
    timestamp: '2026-12-11T06:00:00.000Z',
  }

  await assert.rejects(
    () => saveObservationApi(
      { studentId: 'SW-2026-0315', perspective: 'parent', conversationId: '', observation: obs },
      { fetch: fakeFetch, storage },
    ),
    /Failed to fetch/,
  )

  assert.equal(getPendingObservationCount('SW-2026-0315', 'parent', storage), 1)
  assert.equal(savedCount, 0)

  // Network returns -> flush succeeds and empties queue
  networkOnline = true
  const flushed = await flushPendingObservations(
    { studentId: 'SW-2026-0315', perspective: 'parent' },
    { fetch: fakeFetch, storage },
  )
  assert.equal(flushed.flushed, 1)
  assert.equal(flushed.remaining, 0)
  assert.equal(savedCount, 1)
  assert.equal(getPendingObservationCount('SW-2026-0315', 'parent', storage), 0)
})

test('Concurrent duplicate observation submissions are prevented in-flight', async () => {
  clearAssistanceSessionCache()
  const storage = createMemoryStorage()
  let postCalls = 0

  const fakeFetch = async (url) => {
    if (url === '/api/auth/preview-session') {
      return jsonResponse({ ok: true, token: 'tok-parent', user: { id: 'user-parent-priya', role: 'parent' } })
    }
    if (url.endsWith('/observations')) {
      postCalls += 1
      await new Promise((r) => setTimeout(r, 15))
      return jsonResponse({ ok: true, duplicate: false, observation: { id: 'obs_202' } }, 201)
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const dedupeKey = buildClientDedupeKey('SW-2026-0315', 'parent', 'Same answer', '2026-12-11T06:05:00.000Z')
  const payload = {
    studentId: 'SW-2026-0315',
    perspective: 'parent',
    conversationId: 'conv_202',
    observation: {
      originalResponse: 'Same answer',
      timestamp: '2026-12-11T06:05:00.000Z',
      clientDedupeKey: dedupeKey,
    },
  }

  const [first, second] = await Promise.all([
    saveObservationApi(payload, { fetch: fakeFetch, storage }),
    saveObservationApi(payload, { fetch: fakeFetch, storage }),
  ])

  assert.equal(postCalls, 1)
  assert.equal(first.ok, true)
  assert.equal(second.skippedInFlight, true)
})

test('Legacy localStorage helper extracts only local-only answers without deleting swotify.assistance.v1', async () => {
  clearAssistanceSessionCache()
  const rawLegacy = JSON.stringify({
    'SW-2026-0315': {
      activeRole: 'parent',
      parent: {
        language: 'ta',
        capturedAnswers: [
          { questionId: 'P1', originalResponse: 'Legacy local note' },
          { id: 'obs_already_in_db', questionId: 'P2', originalResponse: 'Already synced note' },
        ],
      },
      teacher: {
        language: 'en',
        capturedAnswers: [{ questionId: 'T1', originalResponse: 'Teacher local note' }],
      },
    },
  })
  const storage = createMemoryStorage({ 'swotify.assistance.v1': rawLegacy })

  const parentSlice = getLegacyLocalRecordsForPerspective('SW-2026-0315', 'parent', storage)
  assert.ok(parentSlice)
  assert.equal(parentSlice['SW-2026-0315'].parent.capturedAnswers.length, 1)
  assert.equal(parentSlice['SW-2026-0315'].parent.capturedAnswers[0].originalResponse, 'Legacy local note')
  assert.equal(parentSlice['SW-2026-0315'].teacher, undefined)

  // Verify swotify.assistance.v1 was NEVER deleted or modified
  assert.equal(storage.getItem('swotify.assistance.v1'), rawLegacy)

  const fakeFetch = async (url) => {
    if (url === '/api/auth/preview-session') {
      return jsonResponse({ ok: true, token: 'tok-parent', user: { id: 'user-parent-priya', role: 'parent' } })
    }
    if (url === '/api/assistance/migrate-local') {
      return jsonResponse({ ok: true, importedCount: 1, skippedDuplicates: 0, rejected: [], errors: [] })
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const mig = await migrateLegacyLocalRecordsApi({ perspective: 'parent', records: parentSlice }, { fetch: fakeFetch })
  assert.equal(mig.importedCount, 1)
  assert.equal(storage.getItem('swotify.assistance.v1'), rawLegacy)
})

test('loadStudentAssistanceBundle restores active conversation, separate perspective observations, counts, and profile versions', async () => {
  clearAssistanceSessionCache()
  const fakeFetch = async (url) => {
    if (url === '/api/auth/preview-session') {
      return jsonResponse({ ok: true, token: 'tok-teacher', user: { id: 'user-teacher-meena', role: 'teacher' } })
    }
    if (url.includes('/conversations/active?perspective=teacher')) {
      return jsonResponse({ ok: true, conversation: { id: 'conv_t1', status: 'paused', language: 'en' } })
    }
    if (url.includes('/observations/teacher')) {
      return jsonResponse({ ok: true, observations: [{ id: 'obs_t1', perspective: 'teacher', originalResponse: 'Helps classmates.' }] })
    }
    if (url.includes('/observations/counts')) {
      return jsonResponse({ ok: true, counts: { parent: 2, teacher: 1 } })
    }
    if (url.endsWith('/profiles')) {
      return jsonResponse({
        ok: true,
        profiles: [
          { id: 'prof_2', version: 2, data: { whoIsThisChild: 'Updated summary' } },
          { id: 'prof_1', version: 1, data: { whoIsThisChild: 'Initial summary' } },
        ],
      })
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const bundle = await loadStudentAssistanceBundle(
    { studentId: 'SW-2026-0315', perspective: 'teacher' },
    { fetch: fakeFetch },
  )
  assert.equal(bundle.conversation.id, 'conv_t1')
  assert.equal(bundle.observations.length, 1)
  assert.deepEqual(bundle.counts, { parent: 2, teacher: 1 })
  assert.equal(bundle.latestProfile.version, 2)
  assert.equal(bundle.profiles.length, 2)
})

test('Pending offline queue survives simulated page refresh and failed migrations preserve localStorage', async () => {
  clearAssistanceSessionCache()
  const rawLegacy = JSON.stringify({
    'SW-2026-0315': {
      parent: {
        capturedAnswers: [{ questionId: 'P1', originalResponse: 'Diya builds tall block towers.' }],
      },
    },
  })
  const storage = createMemoryStorage({ 'swotify.assistance.v1': rawLegacy })

  // 1. Offline save queues in storage
  const offlineFetch = async (url) => {
    if (url === '/api/auth/preview-session') {
      return jsonResponse({ ok: true, token: 'tok-parent', user: { id: 'user-parent-priya', role: 'parent' } })
    }
    throw new TypeError('Network disconnected')
  }

  await assert.rejects(
    () => saveObservationApi(
      {
        studentId: 'SW-2026-0315',
        perspective: 'parent',
        conversationId: 'conv_offline_1',
        observation: { originalResponse: 'Diya builds tall block towers.' },
      },
      { fetch: offlineFetch, storage },
    ),
    /Network disconnected/,
  )

  // Failed migration must preserve swotify.assistance.v1 untouched
  await assert.rejects(
    () => migrateLegacyLocalRecordsApi(
      { perspective: 'parent', records: JSON.parse(rawLegacy) },
      { fetch: offlineFetch },
    ),
    /Network disconnected/,
  )
  assert.equal(storage.getItem('swotify.assistance.v1'), rawLegacy)

  // 2. Simulate full browser page refresh by wiping all in-memory caches
  clearAssistanceSessionCache()
  assert.equal(getPendingObservationCount('SW-2026-0315', 'parent', storage), 1)

  // 3. Reconnect after refresh -> pending item flushes cleanly and localStorage remains intact
  let flushedText = ''
  const onlineFetch = async (url, init) => {
    if (url === '/api/auth/preview-session') {
      return jsonResponse({ ok: true, token: 'tok-parent-2', user: { id: 'user-parent-priya', role: 'parent' } })
    }
    if (url.endsWith('/observations')) {
      flushedText = JSON.parse(init.body).originalResponse
      return jsonResponse({ ok: true, duplicate: false, observation: { id: 'obs_synced' } }, 201)
    }
    throw new Error(`Unexpected URL: ${url}`)
  }

  const flushRes = await flushPendingObservations(
    { studentId: 'SW-2026-0315', perspective: 'parent' },
    { fetch: onlineFetch, storage },
  )
  assert.equal(flushRes.flushed, 1)
  assert.equal(flushedText, 'Diya builds tall block towers.')
  assert.equal(getPendingObservationCount('SW-2026-0315', 'parent', storage), 0)
  assert.equal(storage.getItem('swotify.assistance.v1'), rawLegacy)
})

test('isMeaningfulObservation rejects trivial conversational fillers and preserves real Tamil, Tanglish, and English answers', () => {
  for (const filler of ['', '  ', 'hi', 'Hello!', 'ok', 'okay', 'hmm', 'yes', 'Vanakkam', 'sari', 'வணக்கம்', 'சரி']) {
    assert.equal(isMeaningfulObservation(filler), false, `Expected "${filler}" to be skipped`)
  }
  for (const valid of [
    'She loves painting butterflies at home.',
    'Avalukku kanakku romba pudikkum.',
    'அவள் படங்கள் வரைவதை மிகவும் விரும்புகிறாள்.',
  ]) {
    assert.equal(isMeaningfulObservation(valid), true, `Expected "${valid}" to be accepted`)
  }
})
