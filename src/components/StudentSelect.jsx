import Icon from './Icon.jsx'

export default function StudentSelect({ students, records, selectedId, onSelect, onStart }) {
  const selected = students.find((student) => student.id === selectedId)

  return (
    <section className="select-page">
      <div className="page-intro">
        <h1>Choose your child</h1>
        <p>Select a student to begin. Notes stay with each child, and you can switch at any time.</p>
      </div>

      <div className="student-grid">
        {students.map((student) => {
          const selectedCard = student.id === selectedId
          const status = statusLabel(records[student.id])
          return (
            <button
              key={student.id}
              type="button"
              className={selectedCard ? 'student-card is-selected' : 'student-card'}
              aria-pressed={selectedCard}
              onClick={() => onSelect(student.id)}
            >
              <div className="student-card-top">
                <div className="avatar avatar-lg">{student.initials}</div>
                {selectedCard && (
                  <span className="selected-mark" aria-hidden="true">
                    <Icon name="check" size={16} />
                  </span>
                )}
              </div>
              <div className="student-card-body">
                <h2>{student.name}</h2>
                <p>
                  {student.relationship} · {student.grade} — {student.section}
                </p>
                <p className="student-id">{student.id}</p>
              </div>
              <span className={`status-pill status-${status.key}`}>{status.label}</span>
            </button>
          )
        })}
      </div>

      <div className="select-actions">
        <div className="select-summary">
          {selected ? (
            <>
              <strong>{selected.name}</strong>
              <span> is selected</span>
            </>
          ) : (
            <span>Select a child to continue</span>
          )}
        </div>
        <button type="button" className="btn btn-primary" disabled={!selected} onClick={onStart}>
          {records[selectedId] ? 'Continue conversation' : 'Start conversation'}
        </button>
      </div>
    </section>
  )
}

function statusLabel(record) {
  const thread = record?.active
  if (!thread) return { key: 'new', label: 'Not started' }
  const notesKept =
    record.saved.length > 0 ||
    thread.insights.interests.length > 0 ||
    thread.insights.strengths ||
    thread.insights.routines ||
    thread.insights.difficulties
  if (thread.messages.length > 1) return { key: 'active', label: 'In progress' }
  if (thread.step >= 4 || notesKept) return { key: 'saved', label: 'Notes saved' }
  return { key: 'ready', label: 'Ready' }
}
