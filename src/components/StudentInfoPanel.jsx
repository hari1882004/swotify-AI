import { useState } from 'react'

export default function StudentInfoPanel({ student, insights, savedConversations }) {
  const [open, setOpen] = useState(false)

  return (
    <aside className={open ? 'info-panel is-open' : 'info-panel'} aria-label="Student information">
      <button
        type="button"
        className="info-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span>Collected information</span>
        <span className="info-toggle-hint">{open ? 'Hide' : 'Show'}</span>
      </button>
      <div className="info-body">
        <header className="info-header">
          <h2>Collected information</h2>
          <p>
            Saved on this device for {student.firstName}. Switching children keeps each set separate.
            Only parent-reported details are stored here — not AI guesses.
          </p>
        </header>

        <div className="info-student">
          <div className="avatar avatar-lg">{student.initials}</div>
          <div>
            <strong>{student.name}</strong>
            <p>
              Class {student.grade} — {student.section}
            </p>
            <p className="student-id">Student ID {student.id}</p>
          </div>
        </div>

        <Field label="Interests" empty={insights.interests.length === 0}>
          <ul className="chip-list">
            {insights.interests.map((interest) => (
              <li key={interest}>{interest}</li>
            ))}
          </ul>
        </Field>

        <Field label="Strengths" empty={!insights.strengths}>
          <p>{insights.strengths}</p>
        </Field>

        <Field label="Difficulties" empty={!insights.difficulties}>
          <p className={insights.difficulties === 'No difficulties shared' ? 'is-calm' : undefined}>
            {insights.difficulties}
          </p>
        </Field>

        <Field label="Routines" empty={!insights.routines}>
          <p>{insights.routines}</p>
        </Field>

        {savedConversations.length > 0 && (
          <Field label="Saved conversations" empty={false}>
            <ul className="note-list">
              {savedConversations.map((item) => (
                <li key={item.id}>
                  <span className="saved-when">{formatWhen(item.savedAt)}</span>
                  {item.messages.find((message) => message.role === 'parent')?.text || 'Saved conversation'}
                </li>
              ))}
            </ul>
          </Field>
        )}
      </div>
    </aside>
  )
}

function Field({ label, empty, children }) {
  return (
    <section className="info-field">
      <h3>{label}</h3>
      {empty ? <p className="empty">Not mentioned yet</p> : children}
    </section>
  )
}

function formatWhen(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return 'Saved earlier'
  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  })
}
