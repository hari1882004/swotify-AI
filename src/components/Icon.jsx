export default function Icon({ name, size = 20 }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  )
}

const paths = {
  school: (
    <>
      <path d="M3 10.5 12 5l9 5.5" />
      <path d="M6 12.2V18h12v-5.8" />
      <path d="M12 10.5v7.5" />
    </>
  ),
  children: (
    <>
      <circle cx="8" cy="9" r="2.2" />
      <circle cx="16" cy="9" r="2.2" />
      <path d="M4.5 18c.4-2.2 2-3.4 3.5-3.4s3.1 1.2 3.5 3.4" />
      <path d="M12.5 18c.4-2.2 2-3.4 3.5-3.4s3.1 1.2 3.5 3.4" />
    </>
  ),
  chat: (
    <>
      <path d="M6 16.5 4 20l4.2-1.4A8 8 0 1 0 6 16.5Z" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3.5" width="6" height="10" rx="3" />
      <path d="M6.5 11a5.5 5.5 0 0 0 11 0" />
      <path d="M12 16.5V20" />
      <path d="M9 20h6" />
    </>
  ),
  micOff: (
    <>
      <line x1="3" y1="3" x2="21" y2="21" />
      <path d="M9 9v1.5a3 3 0 0 0 5.12 2.12" />
      <path d="M15 9.34V6.5a3 3 0 0 0-5.94-.6" />
      <path d="M17.5 11a5.5 5.5 0 0 1-1.08 3.28" />
      <path d="M6.5 11a5.5 5.5 0 0 0 8.58 4.55" />
      <path d="M12 16.5V20" />
      <path d="M9 20h6" />
    </>
  ),
  wave: (
    <>
      <path d="M4 10v4" />
      <path d="M8 7v10" />
      <path d="M12 4v16" />
      <path d="M16 7v10" />
      <path d="M20 10v4" />
    </>
  ),
  stop: <rect x="7" y="7" width="10" height="10" rx="1.5" />,
  send: (
    <>
      <path d="M12 19V6" />
      <path d="m6.5 11.5 5.5-5.5 5.5 5.5" />
    </>
  ),
  menu: (
    <>
      <path d="M4 7h16" />
      <path d="M4 12h16" />
      <path d="M4 17h16" />
    </>
  ),
  check: <path d="m5 12.5 4.2 4.2L19 7.5" />,
  chevron: <path d="m9 6 6 6-6 6" />,
  sparkle: (
    <>
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
      <path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z" />
    </>
  ),
}
