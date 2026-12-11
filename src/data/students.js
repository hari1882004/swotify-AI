export const parent = {
  name: 'Priya Krishnan',
  role: 'Parent',
  initials: 'PK',
}

export const students = [
  {
    id: 'SW-2026-0142',
    name: 'Ananya Krishnan',
    firstName: 'Ananya',
    grade: 'Grade 6',
    section: 'Section A',
    initials: 'AK',
    relationship: 'Daughter',
  },
  {
    id: 'SW-2026-0208',
    name: 'Arjun Krishnan',
    firstName: 'Arjun',
    grade: 'Grade 3',
    section: 'Section B',
    initials: 'AR',
    relationship: 'Son',
  },
  {
    id: 'SW-2026-0315',
    name: 'Diya Krishnan',
    firstName: 'Diya',
    grade: 'Grade 1',
    section: 'Section A',
    initials: 'DK',
    relationship: 'Daughter',
  },
]

export function emptyInsights() {
  return {
    interests: [],
    strengths: '',
    routines: '',
    difficulties: '',
    notes: [],
  }
}
