import { fileURLToPath } from 'node:url'

export const LEGAL_DIR = fileURLToPath(new URL('../legal/', import.meta.url))

export const LEGAL_PAGES = [
  {
    file: 'terms.md',
    path: '/terms/',
    title: 'Terms of service',
    description: 'The terms of service for Qivo, including the data processing agreement.',
  },
  {
    file: 'privacy.md',
    path: '/privacy/',
    title: 'Privacy notice',
    description: 'How Qivo collects and uses personal data, and the rights you have.',
  },
]
