import { useEffect, useState } from 'react'

export default function GrowthProfilePanel({
  student,
  activeRole = 'parent',
  activeObservations = [],
  parentAnswers = [],
  teacherAnswers = [],
  observationCounts,
  profileRecord,
  profileVersions = [],
  generating,
  profileError,
  onGenerate,
}) {
  const [showRaw, setShowRaw] = useState(false)
  const [selectedVersion, setSelectedVersion] = useState(null)

  const versions = Array.isArray(profileVersions) && profileVersions.length > 0
    ? profileVersions
    : profileRecord
      ? [profileRecord]
      : []

  useEffect(() => {
    setSelectedVersion(null)
  }, [student.id, profileRecord?.version])

  const displayedRecord = selectedVersion
    ? versions.find((item) => item.version === selectedVersion) || profileRecord
    : profileRecord

  const parentCount = observationCounts?.parent ?? parentAnswers.length
  const teacherCount = observationCounts?.teacher ?? teacherAnswers.length
  const totalCaptured = parentCount + teacherCount
  const visibleDirectObs = activeObservations.length > 0
    ? activeObservations
    : activeRole === 'teacher'
      ? teacherAnswers
      : parentAnswers

  const profile = displayedRecord?.data || displayedRecord?.aiSynthesis || null
  const verified = displayedRecord?.verifiedSchoolRecord || {
    studentId: student.id,
    name: student.name,
    grade: student.grade,
    section: student.section,
  }

  const updatedLabel = displayedRecord?.generatedAt
    ? new Date(displayedRecord.generatedAt).toLocaleDateString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : null

  return (
    <aside className="profile-panel" aria-label="Swotify 360 Growth Profile">
      <div className="profile-banner">
        <div className="profile-banner-top">
          <span className="profile-kicker">
            SWOTIFY · 360° GROWTH PROFILE
            {displayedRecord?.version ? ` · v${displayedRecord.version}` : ''}
          </span>
          {updatedLabel ? <span className="profile-date">Saved {updatedLabel}</span> : null}
        </div>
        <h2>{verified.name || student.name}</h2>
        <p className="profile-sub">
          Verified school record: {verified.grade || student.grade} · {verified.section || student.section} ({verified.studentId || student.id})
        </p>

        <div className="profile-perspectives">
          <span className="perspective-pill">
            Parent Voice: <strong>{parentCount}</strong> observations
          </span>
          <span className="perspective-pill">
            Teacher Voice: <strong>{teacherCount}</strong> observations
          </span>
        </div>

        {versions.length > 1 && (
          <label className="profile-version-select">
            <span>Profile version</span>
            <select
              value={displayedRecord?.version || versions[0].version}
              onChange={(e) => setSelectedVersion(Number(e.target.value))}
            >
              {versions.map((item) => (
                <option key={item.id || item.version} value={item.version}>
                  v{item.version} — {new Date(item.generatedAt).toLocaleString()}
                </option>
              ))}
            </select>
          </label>
        )}

        <button
          type="button"
          className="btn profile-generate-btn"
          disabled={generating || totalCaptured === 0}
          onClick={onGenerate}
        >
          {generating
            ? 'Synthesizing & Saving Profile…'
            : profile
              ? 'Generate New Profile Version'
              : 'Generate 360° Growth Profile'}
        </button>

        {profileError ? <p className="profile-error" role="alert">{profileError}</p> : null}
      </div>

      <div className="profile-body">
        {!profile ? (
          <div className="profile-empty">
            <h3>Every child has a story beyond marks.</h3>
            <p>
              Speak naturally as a <strong>Parent</strong> or <strong>Teacher</strong> on the left.
              Swotify Assistance securely saves each observation and synthesizes a versioned 360° Growth Profile
              without losing differences between home and school.
            </p>
          </div>
        ) : (
          <div className="profile-sections">
            <section className="profile-section">
              <h3>01. Who is this child?</h3>
              <p>{profile.whoIsThisChild}</p>
            </section>

            {profile.naturalStrengths?.length > 0 && (
              <section className="profile-section">
                <h3>02. Natural strengths</h3>
                <ul className="profile-chips">
                  {profile.naturalStrengths.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </section>
            )}

            <section className="profile-section">
              <h3>03. Learning preferences</h3>
              <p>{profile.learningPreferences}</p>
            </section>

            {profile.academicDevelopment?.length > 0 && (
              <section className="profile-section">
                <h3>04. Academic development</h3>
                <ul className="profile-academic-list">
                  {profile.academicDevelopment.map((item) => (
                    <li key={item.area}>
                      <span>{item.area}</span>
                      <span className="profile-status-tag">{item.status}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="profile-section">
              <h3>05. Emotional and social development</h3>
              <p>{profile.emotionalAndSocial}</p>
            </section>

            <section className="profile-section">
              <h3>06. What makes this child happy?</h3>
              <p>{profile.whatMakesHappy}</p>
            </section>

            {profile.growthOpportunities?.length > 0 && (
              <section className="profile-section">
                <h3>07. Growth opportunities</h3>
                <ul className="profile-bullets">
                  {profile.growthOpportunities.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </section>
            )}

            {profile.whatWorks?.length > 0 && (
              <section className="profile-section">
                <h3>08. What works for this child?</h3>
                <ul className="profile-bullets">
                  {profile.whatWorks.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </section>
            )}

            <section className="profile-story">
              <h3>The child’s growth story</h3>
              <p>{profile.growthStory}</p>
            </section>

            {profile.perspectiveComparisons?.length > 0 && (
              <section className="profile-section">
                <h3>Parent vs Teacher Perspectives</h3>
                <div className="comparison-list">
                  {profile.perspectiveComparisons.map((item) => (
                    <div key={item.area} className="comparison-card">
                      <div className="comparison-area">{item.area}</div>
                      <div className="comparison-grid">
                        <div>
                          <span className="comparison-label">Parent (Home)</span>
                          <p>{item.parentObservation}</p>
                        </div>
                        <div>
                          <span className="comparison-label">Teacher (School)</span>
                          <p>{item.teacherObservation}</p>
                        </div>
                      </div>
                      {item.insight ? <p className="comparison-insight">{item.insight}</p> : null}
                      {item.supportAction ? (
                        <p className="comparison-action">
                          <strong>Support action:</strong> {item.supportAction}
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            )}

            <p className="profile-disclaimer">
              AI-generated interpretation (v{displayedRecord?.version || 1}) synthesized from{' '}
              {displayedRecord?.parentObservationIds?.length ?? parentCount} Parent and{' '}
              {displayedRecord?.teacherObservationIds?.length ?? teacherCount} Teacher directly reported observations.
              Verified school details are stored separately and limited to student name, class, section, and ID.
            </p>
          </div>
        )}

        {visibleDirectObs.length > 0 && (
          <div className="profile-raw-wrap">
            <button
              type="button"
              className="text-button"
              aria-expanded={showRaw}
              onClick={() => setShowRaw((v) => !v)}
            >
              {showRaw
                ? `Hide your ${activeRole} observations`
                : `Review your ${activeRole} observations (${visibleDirectObs.length})`}
            </button>
            {showRaw && (
              <div className="profile-raw-list">
                {visibleDirectObs.map((item, idx) => (
                  <div key={item.id || `obs-${idx}`} className="raw-note">
                    <span className={`raw-tag ${activeRole === 'teacher' ? 'is-teacher' : 'is-parent'}`}>
                      {activeRole === 'teacher' ? 'Teacher' : 'Parent'} · {item.topic || item.dimension}
                      {item.language ? ` · ${item.language.toUpperCase()}` : ''}
                    </span>
                    <p>{item.originalResponse || item.answer}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}
