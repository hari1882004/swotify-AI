import Icon from './Icon.jsx'
import { parent } from '../data/students.js'

export default function Sidebar({
  open,
  inert,
  view,
  hasStudent,
  onToggle,
  onShowStudents,
  onShowConversation,
  onShowAssistance,
}) {
  return (
    <aside className="sidebar" id="app-sidebar" inert={inert || undefined}>
      <div className="sidebar-top">
        <div className="sidebar-brand-row">
          <div className="brand">
            <div className="brand-mark">
              <Icon name="school" size={20} />
            </div>
            <div className="brand-copy">
              <div className="brand-name">Swotify</div>
              <div className="brand-sub">Parent Assistant</div>
            </div>
          </div>

          <button
            type="button"
            className="menu-button sidebar-menu-button"
            aria-label={open ? 'Close menu' : 'Open menu'}
            aria-expanded={open}
            aria-controls="app-sidebar"
            onClick={onToggle}
          >
            <Icon name="menu" />
          </button>
        </div>

        <nav aria-label="Main" className="sidebar-nav">
          <div className="nav-label">For parents</div>
          <ul className="nav-list">
            <li>
              <button
                type="button"
                className={view === 'students' ? 'nav-item is-active' : 'nav-item'}
                aria-current={view === 'students' ? 'page' : undefined}
                onClick={onShowStudents}
              >
                <Icon name="children" />
                <span>My children</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={view === 'conversation' ? 'nav-item is-active' : 'nav-item'}
                aria-current={view === 'conversation' ? 'page' : undefined}
                disabled={!hasStudent}
                onClick={onShowConversation}
              >
                <Icon name="chat" />
                <span>Speak with AI</span>
              </button>
            </li>
            <li>
              <button
                type="button"
                className={view === 'assistance' ? 'nav-item is-active' : 'nav-item'}
                aria-current={view === 'assistance' ? 'page' : undefined}
                disabled={!hasStudent}
                onClick={onShowAssistance}
              >
                <Icon name="sparkle" />
                <span>Swotify Assistance</span>
              </button>
            </li>
          </ul>
        </nav>
      </div>

      <div className="sidebar-footer">
        <div className="avatar">{parent.initials}</div>
        <div className="person">
          <div className="person-name">{parent.name}</div>
          <div className="person-role">{parent.role}</div>
        </div>
      </div>
    </aside>
  )
}
