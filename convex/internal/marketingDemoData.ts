/* Northstar Labs is a fictional, replayable marketing scenario. Keep symbolic
 * keys stable across edits: persisted identifiers derive from them, never from
 * array position or dates. No registered functions, deployment access, credentials,
 * auth identities or storage URLs belong in this module. */

import type { IssuePriority, IssueStatus, LinkType } from '../lib/enums'

declare const crypto: {
  subtle: { digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer> }
}
declare class TextEncoder {
  encode(input: string): Uint8Array
}

export const MARKETING_DEMO_VERSION = 12

export type DemoPerson = {
  key: string
  name: string
  initials: string
  color: string
  role: 'admin' | 'user' | 'viewer'
  kind: 'person' | 'agent'
  // Last Team sync, as a negative day offset from the anchor at
  // DEMO_SYNC_TIME. The public demo's anchor is this week's Monday, so 0 or
  // later could lie in the future. Absent = never synced: the page's default
  // reading.
  syncDay?: number
  // Top-level projects (DemoProject keys) the person stars, which the All
  // projects directory, Search in and the pickers list first. Every person
  // sees every top-level project through the teams' shares, so the seed
  // writes each row directly (model/demoSeed.ts).
  favorites?: readonly string[]
}

export type DemoTeam = {
  key: string
  name: string
  lead: string
  members: string[]
}

export type DemoProject = {
  key: string
  code: string
  name: string
  description: string
  parent?: string
  // Root rows retain a preferred team only to choose the stronger explicit
  // share when the demo is seeded. Database projects are team-less.
  team?: string
  lead: string
}

export type DemoIssue = {
  key: string
  project: string
  title: string
  description: string
  status: IssueStatus
  priority: IssuePriority
  assignee?: string
  // Same edit-access rule as the assignee, never the assignee, never a parent.
  // Owns the task only while it is In Review (lib/review.ts).
  reviewer?: string
  reporter?: string
  archived?: boolean
  parent?: string
  // A task with subtasks has no plan weeks of its own. The app calculates
  // them from its subtasks.
  startWeek?: number
  endWeek?: number
  dueDay?: number
  remaining?: number
  paused?: boolean // the reason belongs in the task's comments
  // Handed to review (issues.review_at), as a negative day offset from the
  // anchor at DEMO_EVENT_TIME: every Review task, and a Done task reviewed to
  // Done. Absent = never handed over.
  reviewDay?: number
  // Last written (updated_at), as a negative day offset at DEMO_EVENT_TIME,
  // so Team sync reads the task as untouched or its review as waiting.
  // Absent = the seed instant.
  touchedDay?: number
  labels: string[]
}

const ACCEPTANCE_SECTION = '\n\n**Acceptance criteria**\n\n'

function descriptionMarkdown(summary: string, criteria: string[]): string {
  return `${summary}${ACCEPTANCE_SECTION}${criteria.map((item) => `- ${item}`).join('\n')}`
}

type IssueInput = Omit<DemoIssue, 'project' | 'description' | 'priority' | 'labels'> & {
  summary: string
  accept: string[]
  priority?: IssuePriority
  labels?: string[]
}

function inProject(project: string, rows: IssueInput[]): DemoIssue[] {
  return rows.map(({ summary, accept, priority = 'medium', labels = [], ...row }) => ({
    ...row,
    project,
    priority,
    labels,
    description: descriptionMarkdown(summary, accept),
  }))
}

const people: DemoPerson[] = [
  {
    key: 'nora',
    name: 'Nora Berg',
    initials: 'NB',
    color: '#0F766E',
    role: 'admin',
    kind: 'person',
    // the last top-level project by name, so her list shows favorites first
    favorites: ['launch'],
  },
  {
    key: 'leo',
    name: 'Leo Martins',
    initials: 'LM',
    color: '#B45309',
    role: 'user',
    kind: 'person',
    syncDay: -6,
    favorites: ['sensor'],
  },
  {
    key: 'aisha',
    name: 'Aisha Rahman',
    initials: 'AR',
    color: '#7C3AED',
    role: 'user',
    kind: 'person',
    syncDay: -4,
  },
  {
    key: 'emil',
    name: 'Emil Strand',
    initials: 'ES',
    color: '#0369A1',
    role: 'user',
    kind: 'person',
    syncDay: -5,
  },
  {
    key: 'daniel',
    name: 'Daniel Park',
    initials: 'DP',
    color: '#2563EB',
    role: 'user',
    kind: 'person',
    syncDay: -3,
    favorites: ['cloud'],
  },
  {
    key: 'sofia',
    name: 'Sofia Andersson',
    initials: 'SA',
    color: '#DB2777',
    role: 'user',
    kind: 'person',
    syncDay: -3,
  },
  {
    key: 'ben',
    name: 'Ben Carter',
    initials: 'BC',
    color: '#EA580C',
    role: 'user',
    kind: 'person',
    syncDay: -3,
    favorites: ['launch'],
  },
  {
    key: 'ingrid',
    name: 'Ingrid Holm',
    initials: 'IH',
    color: '#4D7C0F',
    role: 'viewer',
    kind: 'person',
  },
  { key: 'atlas', name: 'Atlas', initials: 'AT', color: '#475569', role: 'user', kind: 'agent' },
]

const teams: DemoTeam[] = [
  {
    key: 'northstar',
    name: 'Northstar Hardware',
    lead: 'leo',
    members: ['nora', 'leo', 'aisha', 'emil', 'sofia', 'atlas'],
  },
  {
    key: 'cloud-launch',
    name: 'Northstar Cloud & Launch',
    lead: 'daniel',
    members: ['nora', 'daniel', 'sofia', 'ben', 'ingrid', 'atlas'],
  },
]

const projects: DemoProject[] = [
  {
    key: 'sensor',
    team: 'northstar',
    code: 'SENS',
    name: 'Luma Sensor',
    lead: 'leo',
    description:
      'A quiet, connected sensor for healthier workplaces. Take the CO₂, temperature and humidity device from revision B electronics through a validated 30-unit pilot batch.',
  },
  {
    key: 'electronics',
    code: 'ELEC',
    name: 'Electronics',
    parent: 'sensor',
    lead: 'leo',
    description: 'Sensor selection, PCB design, power integrity and prototype bring-up.',
  },
  {
    key: 'firmware',
    code: 'FW',
    name: 'Firmware',
    parent: 'sensor',
    lead: 'aisha',
    description: 'Reliable readings, secure connectivity and safe remote updates.',
  },
  {
    key: 'mechanical',
    code: 'MECH',
    name: 'Mechanical & Industrial Design',
    parent: 'sensor',
    lead: 'emil',
    description:
      'A considered enclosure with natural airflow, clear indicators and simple installation.',
  },
  {
    key: 'compliance',
    code: 'TEST',
    name: 'Testing & Compliance',
    parent: 'sensor',
    lead: 'leo',
    description: 'Calibration, reliability and pre-compliance evidence for pilot readiness.',
  },
  {
    key: 'manufacturing',
    code: 'MFG',
    name: 'Manufacturing',
    parent: 'sensor',
    lead: 'emil',
    description: 'Suppliers, assembly documentation and the first 30 production-intent devices.',
  },
  {
    key: 'cloud',
    team: 'cloud-launch',
    code: 'CLOUD',
    name: 'Luma Cloud',
    lead: 'daniel',
    description:
      'A web workspace for understanding indoor air quality. Help workplace managers compare rooms, onboard devices and respond to sustained changes during the private beta.',
  },
  {
    key: 'ux',
    code: 'UX',
    name: 'Product & UX',
    parent: 'cloud',
    lead: 'sofia',
    description: 'Customer journeys, usable dashboards and accessible product decisions.',
  },
  {
    key: 'frontend',
    code: 'WEB',
    name: 'Frontend',
    parent: 'cloud',
    lead: 'daniel',
    description: 'Room dashboards, device setup and responsive data visualizations.',
  },
  {
    key: 'backend',
    code: 'API',
    name: 'Backend & Integrations',
    parent: 'cloud',
    lead: 'daniel',
    description: 'Device ingestion, organization boundaries and trustworthy notifications.',
  },
  {
    key: 'release',
    code: 'REL',
    name: 'Quality & Release',
    parent: 'cloud',
    lead: 'daniel',
    description: 'Regression coverage, accessibility and a calm beta release.',
  },
  {
    key: 'launch',
    team: 'cloud-launch',
    code: 'PILOT',
    name: 'Pilot & Launch',
    lead: 'ben',
    description:
      'Bring Luma to three fictional customer offices, learn from everyday use, and prepare a clear, practical launch. Pilot sites: Birch Studio, Cedar Works and Fjord House.',
  },
  {
    key: 'customer-pilot',
    code: 'CUST',
    name: 'Customer Pilot',
    parent: 'launch',
    lead: 'ben',
    description: 'Site readiness, installation and structured learning at three pilot offices.',
  },
  {
    key: 'brand',
    code: 'BRAND',
    name: 'Brand & Content',
    parent: 'launch',
    lead: 'sofia',
    description: 'Product imagery, an honest landing page and a useful launch story.',
  },
  {
    key: 'success',
    code: 'CS',
    name: 'Launch & Customer Success',
    parent: 'launch',
    lead: 'ben',
    description: 'Onboarding, support preparation and the first customer-facing launch.',
  },
]

/* A mention's destination before the seed knows the person's id, which
 * differs between namespaces (marketingId): `person:<key>` in place of
 * lib/md.ts MENTION_DEST's `user:<uuid>`. */
const MENTION_PLACEHOLDER = /\]\(person:([a-z][a-z0-9-]*)\)/g

/* A person key the placeholder can name, the whole of it. */
const MENTION_KEY = /^[a-z][a-z0-9-]*$/

/** A mention of person `key` in a task description, as the editor writes
 * one, with the placeholder destination resolveMentions replaces. It
 * refuses a key the placeholder cannot name, which would stay unresolved,
 * and a key no person has. */
export function mentionOf(key: string): string {
  if (!MENTION_KEY.test(key))
    throw new Error(`marketing demo: a mention cannot name the person key ${key}`)
  const person = people.find((p) => p.key === key)
  if (person === undefined) throw new Error(`marketing demo: no person ${key} to mention`)
  return `@[${person.name}](person:${key})`
}

/** `description` with each mention (mentionOf) pointing at the id `idOf`
 * gives its person's key, so it reads as a mention of that profile. */
export const resolveMentions = (description: string, idOf: (key: string) => string): string =>
  description.replace(MENTION_PLACEHOLDER, (_, key: string) => `](user:${idOf(key)})`)

const issues: DemoIssue[] = [
  ...inProject('electronics', [
    {
      key: 'sensor-selection',
      title: 'Select the CO₂ sensor for the pilot',
      status: 'done',
      assignee: 'leo',
      startWeek: -3,
      endWeek: -3,
      remaining: 0,
      labels: ['hardware'],
      summary:
        'Compare the shortlisted modules against the response time, footprint and supply requirements for a 30-unit pilot.',
      accept: [
        'Record the selection and the rejected alternatives.',
        'Confirm availability with two authorized suppliers.',
      ],
    },
    {
      key: 'pcb-revb',
      title: 'Release PCB revision B',
      status: 'progress',
      assignee: 'leo',
      dueDay: 11,
      priority: 'high',
      labels: ['hardware', 'pilot'],
      summary:
        'Close the two remaining review items before releasing the fabrication package. This parent groups the design and bring-up work.',
      accept: [
        'Close the power and RF review comments.',
        'Attach the reviewed fabrication package and revision notes.',
      ],
    },
    {
      key: 'pcb-review',
      title: 'Review the revision B schematic and layout',
      status: 'review',
      assignee: 'leo',
      reviewer: 'aisha',
      parent: 'pcb-revb',
      startWeek: 0,
      endWeek: 0,
      remaining: 6,
      reviewDay: -4,
      dueDay: 4,
      labels: ['hardware'],
      summary:
        'Check the revised analog supply, antenna keep-out and test points before ordering the boards.',
      accept: [
        'Resolve every critical ERC and DRC finding.',
        'Record independent sign-off on the release checklist.',
      ],
    },
    {
      key: 'pcb-bringup',
      title: 'Bring up the first revision B board',
      status: 'todo',
      assignee: 'leo',
      parent: 'pcb-revb',
      startWeek: 1,
      endWeek: 1,
      remaining: 14,
      dueDay: 11,
      labels: ['hardware'],
      summary:
        'Power the assembled board through the bench supply and confirm every rail before enabling the radio.',
      accept: [
        'Save rail measurements and startup traces.',
        'Read all three sensors through the debug interface.',
      ],
    },
    {
      key: 'standby-power',
      title: 'Reduce standby power consumption',
      status: 'progress',
      assignee: 'leo',
      startWeek: 0,
      endWeek: 0,
      remaining: 12,
      priority: 'high',
      labels: ['hardware', 'performance'],
      summary:
        'The radio sleep transition leaves the sensor rail enabled. Isolate the source and compare the revised power sequence.',
      accept: [
        'Measure the same firmware build before and after the change.',
        'Meet the agreed standby budget without losing stored samples.',
      ],
    },
    {
      key: 'usb-protection',
      archived: true,
      title: 'Verify USB-C protection components',
      status: 'done',
      assignee: 'leo',
      startWeek: -2,
      endWeek: -2,
      remaining: 0,
      labels: ['hardware'],
      summary:
        'Review connector protection and the power-only USB-C configuration used by the pilot device.',
      accept: [
        'Document protection ratings and connector polarity tests.',
        'Update the bill of materials with approved alternates.',
      ],
    },
    {
      key: 'radio-matching',
      title: 'Tune the antenna matching network',
      status: 'todo',
      assignee: 'leo',
      startWeek: 2,
      endWeek: 2,
      remaining: 16,
      labels: ['hardware'],
      summary:
        'Measure the assembled device in its enclosure so the final antenna network reflects the actual mechanical design.',
      accept: [
        'Capture measurements with the enclosure fitted.',
        'Confirm stable connectivity in all three mounting orientations.',
      ],
    },
    {
      key: 'battery-option',
      title: 'Explore a battery-powered variant',
      status: 'backlog',
      assignee: 'leo',
      remaining: 12,
      priority: 'low',
      labels: ['discovery'],
      summary:
        'Assess a future battery option after the USB-powered pilot. Keep this outside the committed launch scope.',
      accept: [
        'Estimate battery life for two sampling intervals.',
        'Describe enclosure and certification impacts.',
      ],
    },
  ]),
  ...inProject('firmware', [
    {
      key: 'sensor-driver',
      title: 'Read and normalize environmental measurements',
      status: 'done',
      assignee: 'aisha',
      startWeek: -3,
      endWeek: -2,
      remaining: 0,
      labels: ['firmware'],
      summary:
        'Provide one typed measurement interface for CO₂, temperature and relative humidity.',
      accept: [
        'Normalize units and reject sensor error codes.',
        'Include a device timestamp and sample sequence number.',
      ],
    },
    {
      key: 'telemetry',
      title: 'Deliver reliable device telemetry',
      status: 'progress',
      assignee: 'aisha',
      dueDay: 11,
      priority: 'high',
      labels: ['firmware', 'pilot'],
      summary:
        'Carry readings safely from the device to Luma Cloud, including temporary network outages.',
      accept: [
        'Demonstrate live and buffered delivery with the same payload contract.',
        'Record the recovery behavior in the device protocol notes.',
      ],
    },
    {
      key: 'telemetry-contract',
      title: 'Agree the versioned telemetry payload',
      status: 'done',
      assignee: 'aisha',
      parent: 'telemetry',
      startWeek: -1,
      endWeek: -1,
      remaining: 0,
      labels: ['firmware', 'integration'],
      summary:
        'Agree the device identifier, sample sequence and measurement fields with the cloud team.',
      accept: [
        'Publish a valid example and one rejected example.',
        'Document how a future payload version is detected.',
      ],
    },
    {
      key: 'offline-buffer',
      title: 'Replay buffered samples after reconnecting',
      status: 'progress',
      assignee: 'aisha',
      reviewer: 'leo',
      parent: 'telemetry',
      startWeek: 0,
      endWeek: 1,
      remaining: 24,
      priority: 'high',
      labels: ['firmware', 'reliability'],
      summary: `Retain measurements during a short Wi-Fi outage and replay them without duplicating readings in the dashboard. ${mentionOf('leo')} checks the replay order on the bench rig before review.`,
      accept: [
        'Recover a 30-minute outage with ordered timestamps.',
        'Keep live sampling responsive while draining the buffer.',
      ],
    },
    {
      key: 'wifi-setup',
      title: 'Recover gracefully from an incorrect Wi-Fi password',
      status: 'review',
      assignee: 'aisha',
      reviewer: 'leo',
      startWeek: 0,
      endWeek: 0,
      remaining: 4,
      reviewDay: -3,
      labels: ['firmware', 'ux'],
      summary:
        'Replace an endless connecting indicator with a clear retry path during initial device setup.',
      accept: [
        'Return to setup after a failed connection attempt.',
        'Keep previously working credentials until replacement succeeds.',
      ],
    },
    {
      key: 'safe-updates',
      title: 'Add signed firmware updates and rollback',
      status: 'todo',
      assignee: 'aisha',
      startWeek: 2,
      endWeek: 3,
      remaining: 36,
      priority: 'high',
      labels: ['firmware', 'security'],
      summary:
        'Prepare a controlled update path for pilot devices so a failed installation does not require an office visit. Sign each image as the [update signing runbook](https://docs.northstar.example/fw/ota-keys) describes.',
      accept: [
        'Reject an invalid signature before installation.',
        'Return to the last working image after a failed boot.',
      ],
    },
    {
      key: 'indicator-states',
      title: 'Implement the setup and connectivity light patterns',
      status: 'todo',
      assignee: 'aisha',
      startWeek: 1,
      endWeek: 1,
      remaining: 8,
      labels: ['firmware', 'ux'],
      summary:
        'Use the approved low-distraction indicator language for setup, reconnecting and a successful connection.',
      accept: [
        'Match timing and brightness to the interaction specification.',
        'Allow the customer to disable the normal-operation light.',
      ],
    },
    {
      key: 'diagnostic-bundle',
      title: 'Export a privacy-conscious device diagnostic bundle',
      status: 'backlog',
      assignee: 'aisha',
      remaining: 10,
      priority: 'low',
      labels: ['firmware', 'support'],
      summary: 'Define the smallest useful support bundle for troubleshooting a pilot device.',
      accept: [
        'Include firmware version and recent error codes.',
        'Exclude Wi-Fi credentials and tokens from the output.',
      ],
    },
  ]),
  ...inProject('mechanical', [
    {
      key: 'enclosure',
      title: 'Finalize the pilot enclosure',
      status: 'progress',
      assignee: 'emil',
      dueDay: 18,
      priority: 'high',
      labels: ['design', 'pilot'],
      summary:
        'Resolve appearance and airflow together before releasing the enclosure for the pilot batch.',
      accept: [
        'Approve the finish sample and validated vent geometry.',
        'Release dimensioned files with assembly clearances.',
      ],
    },
    {
      key: 'enclosure-finish',
      title: 'Approve the warm-white enclosure finish',
      status: 'review',
      assignee: 'sofia',
      parent: 'enclosure',
      startWeek: 0,
      endWeek: 0,
      remaining: 6,
      reviewDay: -4,
      dueDay: 4,
      labels: ['design'],
      summary:
        'Compare three physical finish samples under daylight and office lighting. The selected finish will also appear in launch photography.',
      accept: [
        'Choose the finish and document the sample reference.',
        'Confirm indicator visibility through the selected material.',
      ],
    },
    {
      key: 'airflow-validation',
      title: 'Validate airflow through the enclosure',
      status: 'progress',
      assignee: 'emil',
      parent: 'enclosure',
      startWeek: 0,
      endWeek: 1,
      remaining: 20,
      dueDay: 11,
      labels: ['hardware', 'quality'],
      summary:
        'Check that the vent geometry allows useful readings in both desk and wall-mounted orientations.',
      accept: [
        'Compare response time against the uncovered reference device.',
        'Keep measured self-heating within the agreed correction range.',
      ],
    },
    {
      key: 'mounting-concept',
      archived: true,
      title: 'Choose the desk and wall mounting approach',
      status: 'done',
      assignee: 'emil',
      startWeek: -3,
      endWeek: -3,
      remaining: 0,
      labels: ['design'],
      summary:
        'Choose one enclosure that supports a stable desk position and a simple removable wall mount.',
      accept: [
        'Review both orientations with the pilot site contact.',
        'Record installation constraints and required accessories.',
      ],
    },
    {
      key: 'indicator-design',
      title: 'Define a calm indicator language',
      status: 'done',
      assignee: 'sofia',
      startWeek: -2,
      endWeek: -1,
      remaining: 0,
      labels: ['design', 'ux'],
      summary:
        'Create recognizable setup and connection states without turning the office device into a distracting light source.',
      accept: [
        'Specify timing, brightness and a no-light option.',
        'Use patterns as well as color to distinguish states.',
      ],
    },
    {
      key: 'wall-bracket',
      title: 'Test the tool-free wall bracket',
      status: 'todo',
      assignee: 'emil',
      startWeek: 2,
      endWeek: 2,
      remaining: 10,
      labels: ['hardware', 'quality'],
      summary:
        'Verify retention and removal using the prototype bracket and typical pilot office wall surfaces.',
      accept: [
        'Pass repeated mount and removal cycles.',
        'Keep the device level with the charging cable connected.',
      ],
    },
    {
      key: 'packaging-insert',
      title: 'Prototype the recyclable packaging insert',
      status: 'todo',
      assignee: 'emil',
      startWeek: 3,
      endWeek: 3,
      remaining: 8,
      labels: ['design', 'launch'],
      summary:
        'Protect the sensor and cable using a compact paper-based insert for the pilot shipment.',
      accept: [
        'Keep the device restrained after the handling test.',
        'Make the setup card visible when opening the box.',
      ],
    },
    {
      key: 'color-variants',
      title: 'Explore finish options for shared workspaces',
      status: 'backlog',
      assignee: 'sofia',
      remaining: 6,
      priority: 'low',
      labels: ['discovery', 'design'],
      summary: 'Collect a small set of finish directions for the post-pilot product review.',
      accept: [
        'Show each direction in desk and wall contexts.',
        'Capture manufacturing cost implications before recommending a variant.',
      ],
    },
  ]),
  ...inProject('compliance', [
    {
      key: 'validation-plan',
      reporter: 'nora',
      title: 'Agree prototype validation gates',
      status: 'done',
      assignee: 'nora',
      startWeek: -3,
      endWeek: -3,
      remaining: 0,
      labels: ['quality', 'pilot'],
      summary:
        'Give the team a shared definition of a prototype that is ready to install in a customer office.',
      accept: [
        'List owners and evidence for each validation gate.',
        'Separate pilot requirements from later production certification.',
      ],
    },
    {
      key: 'calibration',
      title: 'Compare readings with the reference instrument',
      status: 'progress',
      assignee: 'leo',
      startWeek: 0,
      endWeek: 1,
      remaining: 16,
      dueDay: 11,
      priority: 'high',
      labels: ['hardware', 'quality'],
      summary:
        'Collect side-by-side readings in three indoor conditions using the calibrated reference instrument.',
      accept: [
        'Record environmental conditions and instrument identifiers.',
        'Report observed error and any correction applied in firmware.',
      ],
    },
    {
      key: 'soak-test',
      title: 'Run the 72-hour telemetry soak test',
      status: 'todo',
      assignee: 'atlas',
      startWeek: 2,
      endWeek: 2,
      remaining: 6,
      labels: ['quality', 'agent'],
      summary:
        'Prepare an automated report on sample gaps, duplicates and reconnect behavior during a long-running device test.',
      accept: [
        'Track expected versus received sample sequences.',
        'Link each anomaly to a reproducible trace for human review.',
      ],
    },
    {
      key: 'precompliance',
      title: 'Book the radio and EMC pre-compliance session',
      status: 'todo',
      assignee: 'nora',
      startWeek: 1,
      endWeek: 1,
      remaining: 4,
      dueDay: 11,
      priority: 'high',
      labels: ['quality', 'pilot'],
      summary:
        'Reserve lab time and prepare the device modes needed for an early emissions assessment.',
      accept: [
        'Confirm the test scope and lab booking.',
        'Provide firmware instructions and the hardware revision list.',
      ],
    },
    {
      key: 'thermal-check',
      title: 'Measure enclosure self-heating at steady state',
      status: 'todo',
      assignee: 'emil',
      startWeek: 2,
      endWeek: 2,
      remaining: 10,
      labels: ['hardware', 'quality'],
      summary:
        'Characterize temperature rise during normal operation and an extended network reconnect.',
      accept: [
        'Measure both mounting orientations.',
        'Share the correction evidence with firmware and calibration owners.',
      ],
    },
    {
      key: 'drop-test',
      title: 'Complete packaged-device handling tests',
      status: 'todo',
      assignee: 'emil',
      startWeek: 4,
      endWeek: 4,
      remaining: 8,
      labels: ['quality'],
      summary:
        'Validate that the pilot packaging protects the assembled sensor during common delivery handling.',
      accept: [
        'Record the agreed test sequence and photographs.',
        'Confirm enclosure integrity and a successful device self-test afterward.',
      ],
    },
    {
      key: 'validation-signoff',
      title: 'Review the prototype validation evidence',
      status: 'todo',
      assignee: 'nora',
      startWeek: 3,
      endWeek: 3,
      remaining: 6,
      dueDay: 25,
      priority: 'high',
      labels: ['quality', 'pilot'],
      summary:
        'Make the pilot readiness decision with engineering and customer success using the collected test evidence.',
      accept: [
        'Close launch-blocking findings or explicitly defer the pilot.',
        'Record owners and dates for accepted non-blocking follow-up work.',
      ],
    },
    {
      key: 'production-certification',
      title: 'Map the production certification work',
      status: 'backlog',
      assignee: 'nora',
      remaining: 8,
      priority: 'low',
      labels: ['discovery', 'quality'],
      summary:
        'Outline the certification path for a later commercial batch after learning from the pilot.',
      accept: [
        'List target markets and specialist review needs.',
        'Estimate external lead times and budget ranges.',
      ],
    },
  ]),
  ...inProject('manufacturing', [
    {
      key: 'supplier-shortlist',
      title: 'Shortlist pilot assembly suppliers',
      status: 'done',
      assignee: 'emil',
      startWeek: -3,
      endWeek: -2,
      remaining: 0,
      labels: ['hardware', 'pilot'],
      summary:
        'Compare local assembly partners that can build and inspect a small production-intent batch.',
      accept: [
        'Compare lead time, inspection and rework capabilities.',
        'Record the preferred supplier and a backup.',
      ],
    },
    {
      key: 'bom-alternates',
      title: 'Approve alternates for long-lead components',
      status: 'review',
      assignee: 'emil',
      reviewer: 'leo',
      startWeek: 0,
      endWeek: 0,
      remaining: 6,
      reviewDay: -6,
      labels: ['hardware'],
      summary:
        'Reduce pilot schedule risk by approving compatible alternates for the two longest-lead parts.',
      accept: [
        'Have electronics review electrical compatibility.',
        'Update supplier references and procurement notes.',
      ],
    },
    {
      key: 'assembly-guide',
      title: 'Write the pilot assembly instructions',
      status: 'progress',
      assignee: 'emil',
      startWeek: 0,
      endWeek: 1,
      remaining: 16,
      labels: ['documentation', 'hardware'],
      summary:
        'Document an assembly sequence that a supplier can follow without relying on the design team being present.',
      accept: [
        'Include connector routing, fastener guidance and inspection points.',
        'Have a second person assemble a device from the instructions.',
      ],
    },
    {
      key: 'factory-check',
      title: 'Define the end-of-line functional check',
      status: 'todo',
      assignee: 'aisha',
      startWeek: 3,
      endWeek: 3,
      remaining: 10,
      labels: ['firmware', 'quality'],
      summary:
        'Provide a repeatable factory check before each sensor is packed for its pilot office.',
      accept: [
        'Verify device identity, sensor readings and connectivity.',
        'Produce a pass or fail record tied to the device serial number.',
      ],
    },
    {
      key: 'pilot-batch',
      title: 'Assemble the 30-unit pilot batch',
      status: 'todo',
      assignee: 'emil',
      startWeek: 4,
      endWeek: 4,
      remaining: 16,
      dueDay: 32,
      priority: 'high',
      paused: true, // the comments below carry the reason: the validation gate
      labels: ['hardware', 'pilot'],
      summary:
        'Coordinate assembly of 30 validated devices, with a small reserve for replacements and internal demonstrations.',
      accept: [
        'Record inspection results for all 30 serial numbers.',
        'Separate customer allocations from the replacement reserve.',
      ],
    },
    {
      key: 'serial-labels',
      title: 'Prepare serial labels and setup codes',
      status: 'todo',
      assignee: 'aisha',
      startWeek: 4,
      endWeek: 4,
      remaining: 8,
      labels: ['integration', 'pilot'],
      summary:
        'Make each physical device identifiable during installation and support without printing any reusable credentials.',
      accept: [
        'Verify uniqueness against the pilot device register.',
        'Test scanning at the final printed label size.',
      ],
    },
    {
      key: 'shipping-manifest',
      title: 'Prepare the three pilot shipment manifests',
      status: 'todo',
      assignee: 'emil',
      startWeek: 4,
      endWeek: 4,
      remaining: 6,
      labels: ['pilot'],
      summary:
        'Allocate the pilot devices and accessories across Birch Studio, Cedar Works and Fjord House.',
      accept: [
        'List device serial numbers and the destination contact.',
        'Keep two ready-to-ship replacement kits in reserve.',
      ],
    },
    {
      key: 'batch-cost-review',
      title: 'Review the pilot unit cost breakdown',
      status: 'backlog',
      assignee: 'nora',
      remaining: 6,
      priority: 'low',
      labels: ['discovery'],
      summary:
        'Use actual pilot quotations to identify where a larger batch could reduce cost without compromising reliability.',
      accept: [
        'Separate recurring unit cost from one-time setup fees.',
        'Rank the three most useful cost investigations.',
      ],
    },
  ]),
  ...inProject('ux', [
    {
      key: 'customer-journeys',
      archived: true,
      title: 'Map the workplace manager’s first week',
      status: 'done',
      assignee: 'sofia',
      startWeek: -3,
      endWeek: -2,
      remaining: 0,
      labels: ['ux', 'discovery'],
      summary:
        'Map the path from opening a pilot box to using room-level evidence in a workplace conversation.',
      accept: [
        'Identify the first useful outcome and likely setup obstacles.',
        'Review the journey with customer success and two pilot contacts.',
      ],
    },
    {
      key: 'room-dashboard-design',
      title: 'Design the room comparison dashboard',
      status: 'progress',
      assignee: 'sofia',
      startWeek: 0,
      endWeek: 0,
      remaining: 18,
      dueDay: 4,
      priority: 'high',
      labels: ['ux', 'design'],
      summary:
        'Help a workplace manager compare current room conditions and understand which spaces deserve a closer look.',
      accept: [
        'Include normal, stale-data and empty-room states.',
        'Show comparable periods and explain the units beside each measure.',
      ],
    },
    {
      key: 'device-onboarding-design',
      title: 'Review the device setup prototype',
      status: 'review',
      assignee: 'nora',
      reviewer: 'daniel',
      startWeek: 0,
      endWeek: 0,
      remaining: 4,
      reviewDay: -3,
      labels: ['ux'],
      summary:
        'Walk through the prototype with a new user and check that the physical device and web steps remain understandable.',
      accept: [
        'Cover an incorrect Wi-Fi password and a device already claimed.',
        'Record the three highest-value usability fixes.',
      ],
    },
    {
      key: 'alert-copy',
      title: 'Write clear and actionable air-quality alerts',
      status: 'todo',
      assignee: 'sofia',
      startWeek: 1,
      endWeek: 1,
      remaining: 8,
      labels: ['ux', 'documentation'],
      summary: 'Explain a sustained change without alarmist language or unsupported health claims.',
      accept: [
        'Include the room, duration and a practical next step.',
        'Review recovery messages and notification preference labels.',
      ],
    },
    {
      key: 'design-tokens',
      title: 'Define accessible chart and status colors',
      status: 'done',
      assignee: 'sofia',
      reviewer: 'daniel',
      startWeek: -2,
      endWeek: -1,
      remaining: 0,
      reviewDay: -5,
      labels: ['design', 'accessibility'],
      summary:
        'Create a small visual language for measurements, connectivity and attention states across the application.',
      accept: [
        'Pair color with labels or shapes where meaning depends on it.',
        'Document light-background contrast checks.',
      ],
    },
    {
      key: 'usability-sessions',
      title: 'Test room comparison with three pilot managers',
      status: 'todo',
      assignee: 'sofia',
      startWeek: 2,
      endWeek: 2,
      remaining: 12,
      dueDay: 18,
      labels: ['ux', 'pilot'],
      summary:
        'Observe whether a manager can find a poorly ventilated room and explain the evidence without coaching.',
      accept: [
        'Use the same three tasks in each session.',
        'Summarize observed problems with severity and proposed follow-up.',
      ],
    },
    {
      key: 'empty-state-review',
      title: 'Review empty states and missing-data explanations',
      status: 'todo',
      assignee: 'sofia',
      startWeek: 1,
      endWeek: 1,
      remaining: 6,
      labels: ['ux'],
      summary:
        'Make it clear whether a room has no device, no recent samples or no data in the selected period.',
      accept: [
        'Give each state a specific next action.',
        'Avoid displaying missing measurements as zero.',
      ],
    },
    {
      key: 'portfolio-report-design',
      title: 'Explore a weekly workplace summary',
      status: 'backlog',
      assignee: 'sofia',
      remaining: 8,
      priority: 'low',
      labels: ['ux', 'discovery'],
      summary: 'Sketch a future weekly summary for managers responsible for more than one office.',
      accept: [
        'Use aggregated room data and a clearly stated time period.',
        'Validate the proposed decisions the summary would support.',
      ],
    },
  ]),
  ...inProject('frontend', [
    {
      key: 'web-shell',
      archived: true,
      title: 'Build the responsive application shell',
      status: 'done',
      assignee: 'daniel',
      startWeek: -3,
      endWeek: -2,
      remaining: 0,
      labels: ['software'],
      summary:
        'Establish navigation, room selection and the account menu for desktop and smaller screens.',
      accept: [
        'Keep the current office and room visible in navigation.',
        'Support keyboard access to the primary destinations.',
      ],
    },
    {
      key: 'room-dashboard',
      title: 'Build the room comparison dashboard',
      status: 'progress',
      assignee: 'daniel',
      dueDay: 18,
      priority: 'high',
      labels: ['software', 'pilot'],
      summary:
        'Turn the approved room comparison design into the primary daily view for pilot managers.',
      accept: [
        'Deliver the comparison cards and historical chart subtasks.',
        'Review the complete page with real-shaped sample data.',
      ],
    },
    {
      key: 'room-cards',
      title: 'Implement room cards with data freshness',
      status: 'progress',
      assignee: 'daniel',
      reviewer: 'sofia',
      parent: 'room-dashboard',
      startWeek: 0,
      endWeek: 1,
      remaining: 20,
      touchedDay: -4,
      labels: ['software', 'ux'],
      summary: 'Show the latest room readings with timestamps and a clear stale-data state.',
      accept: [
        'Distinguish disconnected devices from rooms awaiting a first sample.',
        'Keep comparison cards aligned as values change.',
      ],
    },
    {
      key: 'history-chart',
      title: 'Add the room history chart and period controls',
      status: 'todo',
      assignee: 'daniel',
      parent: 'room-dashboard',
      startWeek: 2,
      endWeek: 2,
      remaining: 24,
      labels: ['software', 'accessibility'],
      summary:
        'Let managers inspect the pattern behind a current measurement and compare consistent periods.',
      accept: [
        'Label measurement units and gaps in the series.',
        'Provide a keyboard-accessible summary of the selected period.',
      ],
    },
    {
      key: 'device-setup-ui',
      title: 'Connect the guided device setup flow',
      status: 'todo',
      assignee: 'daniel',
      startWeek: 3,
      endWeek: 4,
      remaining: 24,
      labels: ['software', 'integration'],
      summary:
        'Guide a manager from scanning the setup code to assigning the device to its first room.',
      accept: [
        'Handle expired setup codes without losing the selected room.',
        'Confirm the first received reading before declaring setup complete.',
      ],
    },
    {
      key: 'dashboard-regression',
      title: 'Capture dashboard visual regression baselines',
      status: 'review',
      assignee: 'atlas',
      reviewer: 'daniel',
      startWeek: 0,
      endWeek: 0,
      remaining: 3,
      reviewDay: -3,
      labels: ['quality', 'agent'],
      summary:
        'Create reviewable visual baselines for loaded, empty, stale and narrow-screen dashboard states.',
      accept: [
        'Use deterministic sample values and fixed viewport sizes.',
        'Report unexpected changes with a matching screenshot pair.',
      ],
    },
    {
      key: 'notification-settings',
      title: 'Build notification preferences for each office',
      status: 'todo',
      assignee: 'daniel',
      startWeek: 4,
      endWeek: 4,
      remaining: 16,
      labels: ['software', 'ux'],
      summary:
        'Let managers select practical thresholds and delivery preferences without editing device settings.',
      accept: [
        'Explain when an alert triggers and when it recovers.',
        'Validate preferences and preserve them after reloading.',
      ],
    },
    {
      key: 'dashboard-export',
      title: 'Explore an export for workplace reviews',
      status: 'backlog',
      assignee: 'daniel',
      remaining: 8,
      priority: 'low',
      labels: ['software', 'discovery'],
      summary:
        'Investigate a future export for workplace review meetings after learning how the pilot dashboards are used.',
      accept: [
        'Choose an export format with pilot managers.',
        'Specify the date range, units and source context that must accompany it.',
      ],
    },
  ]),
  ...inProject('backend', [
    {
      key: 'org-boundaries',
      title: 'Enforce organization boundaries for room data',
      status: 'done',
      assignee: 'daniel',
      startWeek: -3,
      endWeek: -2,
      remaining: 0,
      priority: 'high',
      labels: ['software', 'security'],
      summary:
        'Keep each customer organization’s rooms, devices and readings within its authorized workspace.',
      accept: [
        'Derive organization scope from authenticated access.',
        'Refuse foreign room and device identifiers in direct requests.',
      ],
    },
    {
      key: 'ingestion',
      title: 'Ingest versioned device telemetry',
      status: 'progress',
      assignee: 'daniel',
      startWeek: 0,
      endWeek: 0,
      remaining: 20,
      dueDay: 4,
      priority: 'high',
      labels: ['software', 'integration'],
      summary:
        'Validate the agreed firmware payload and persist measurements without duplicating replayed samples.',
      accept: [
        'Reject malformed payloads with an actionable device error.',
        'Use the sample sequence to make replay idempotent.',
      ],
    },
    {
      key: 'alerting',
      title: 'Send alerts for sustained high CO₂',
      status: 'todo',
      assignee: 'daniel',
      dueDay: 25,
      priority: 'high',
      labels: ['software', 'pilot'],
      summary:
        'Notify managers about sustained conditions using the agreed thresholds and clear recovery behavior.',
      accept: [
        'Complete the rule evaluation and message delivery subtasks.',
        'Demonstrate one alert and one recovery through the full path.',
      ],
    },
    {
      key: 'alert-rules',
      title: 'Evaluate alert duration and recovery thresholds',
      status: 'todo',
      assignee: 'daniel',
      parent: 'alerting',
      startWeek: 1,
      endWeek: 1,
      remaining: 16,
      labels: ['software'],
      summary:
        'Use a sustained window and recovery threshold to avoid repeated notifications around a boundary.',
      accept: [
        'Ignore short spikes that do not meet the configured duration.',
        'Evaluate out-of-order samples without duplicating a transition.',
      ],
    },
    {
      key: 'alert-delivery',
      title: 'Deliver one notification per alert transition',
      status: 'todo',
      assignee: 'daniel',
      parent: 'alerting',
      startWeek: 3,
      endWeek: 3,
      remaining: 12,
      labels: ['software', 'reliability'],
      summary:
        'Queue alert notifications and retry temporary delivery failures without sending the same message twice.',
      accept: [
        'Persist a delivery identity for each transition.',
        'Surface a failed delivery for support follow-up.',
      ],
    },
    {
      key: 'access-tests',
      title: 'Test organization access boundaries',
      status: 'review',
      assignee: 'atlas',
      reviewer: 'nora',
      startWeek: 0,
      endWeek: 0,
      remaining: 5,
      reviewDay: -4,
      priority: 'high',
      labels: ['quality', 'security', 'agent'],
      summary:
        'Exercise direct requests across two synthetic customer organizations, including guessed room and device identifiers.',
      accept: [
        'Assert explicit authorization refusals for cross-organization requests.',
        'Include authorized control cases so an unavailable service cannot pass.',
      ],
    },
    {
      key: 'retention-settings',
      title: 'Document beta measurement retention',
      status: 'todo',
      assignee: 'nora',
      startWeek: 1,
      endWeek: 1,
      remaining: 6,
      labels: ['documentation', 'pilot'],
      summary:
        'Agree the pilot measurement retention period and communicate it during customer onboarding.',
      accept: [
        'Document the configured period and deletion behavior.',
        'Have engineering verify the description against the implemented behavior.',
      ],
    },
    {
      key: 'public-api',
      title: 'Gather requirements for a facilities API',
      status: 'backlog',
      assignee: 'nora',
      remaining: 8,
      priority: 'low',
      labels: ['discovery', 'integration'],
      summary:
        'Collect the facilities integration use cases that emerge during the pilot before committing to a public API.',
      accept: [
        'Identify the decisions and systems each integration supports.',
        'Rank read-only needs before considering remote device controls.',
      ],
    },
  ]),
  ...inProject('release', [
    {
      key: 'beta-checklist',
      title: 'Define the Cloud beta release checklist',
      status: 'done',
      assignee: 'nora',
      startWeek: -2,
      endWeek: -2,
      remaining: 0,
      labels: ['quality', 'pilot'],
      summary: 'Make release readiness visible across product, engineering and customer success.',
      accept: [
        'Assign an owner to each release requirement.',
        'Include rollback, support and pilot communication checks.',
      ],
    },
    {
      key: 'accessibility-audit',
      title: 'Audit keyboard navigation and chart alternatives',
      status: 'progress',
      assignee: 'atlas',
      startWeek: 0,
      endWeek: 1,
      remaining: 8,
      labels: ['quality', 'accessibility', 'agent'],
      summary:
        'Run repeatable keyboard checks and collect findings for a human review of the dashboard and setup flow.',
      accept: [
        'Record focus order, visible focus and escape behavior.',
        'Check that chart meaning is available without relying on color.',
      ],
    },
    {
      key: 'reconnect-tests',
      title: 'Exercise delayed and duplicate telemetry end to end',
      status: 'todo',
      assignee: 'atlas',
      startWeek: 2,
      endWeek: 2,
      remaining: 8,
      labels: ['quality', 'integration', 'agent'],
      summary:
        'Replay a disconnected device session through ingestion and the dashboard using a captured synthetic fixture.',
      accept: [
        'Confirm delayed samples appear in the correct historical period.',
        'Keep current values stable when an old sample arrives.',
      ],
    },
    {
      key: 'beta-runbook',
      title: 'Write the beta release and rollback runbook',
      status: 'progress',
      assignee: 'atlas',
      startWeek: 0,
      endWeek: 1,
      remaining: 6,
      labels: ['documentation', 'agent'],
      summary:
        'Draft the release procedure from the current deployment configuration for Daniel to review.',
      accept: [
        'List preflight checks and the rollback decision point.',
        'Include a post-release verification of device ingestion and login.',
      ],
    },
    {
      key: 'load-test',
      title: 'Verify ingestion at the pilot traffic envelope',
      status: 'todo',
      assignee: 'atlas',
      startWeek: 3,
      endWeek: 3,
      remaining: 6,
      labels: ['quality', 'performance', 'agent'],
      summary: 'Exercise realistic periodic samples plus a reconnect burst from all pilot devices.',
      accept: [
        'Report latency and rejected requests at the agreed test load.',
        'Confirm the system returns to normal after the burst.',
      ],
    },
    {
      key: 'beta-release',
      title: 'Release Luma Cloud beta to the pilot offices',
      status: 'todo',
      assignee: 'daniel',
      startWeek: 4,
      endWeek: 4,
      remaining: 4,
      dueDay: 32,
      priority: 'high',
      paused: true, // the comments below carry the reason: verification pending
      labels: ['software', 'pilot'],
      summary:
        'Complete the release checklist and make the reviewed beta available for the three pilot installations.',
      accept: [
        'Record release approval and the deployed version.',
        'Verify login, one live measurement and a test notification.',
      ],
    },
    {
      key: 'beta-release-notes',
      title: 'Prepare customer-facing beta release notes',
      status: 'todo',
      assignee: 'ben',
      startWeek: 3,
      endWeek: 3,
      remaining: 4,
      labels: ['documentation', 'pilot'],
      summary:
        'Explain what pilot managers can use, known limitations and the feedback route in everyday language.',
      accept: [
        'Describe only capabilities present in the reviewed build.',
        'Include support contact details and the planned feedback cadence.',
      ],
    },
    {
      key: 'localization',
      title: 'Assess language needs after the pilot',
      status: 'backlog',
      assignee: 'ben',
      remaining: 4,
      priority: 'low',
      labels: ['discovery', 'ux'],
      summary:
        'Record which interface and onboarding languages would help the next customer cohort.',
      accept: [
        'Separate interface, alert and support content needs.',
        'Estimate the smallest useful first translation scope.',
      ],
    },
  ]),
  ...inProject('customer-pilot', [
    {
      key: 'pilot-sites',
      archived: true,
      title: 'Confirm the three pilot offices and success criteria',
      status: 'done',
      assignee: 'ben',
      startWeek: -3,
      endWeek: -2,
      remaining: 0,
      labels: ['pilot', 'discovery'],
      summary:
        'Prepare the fictional pilot at Birch Studio, Cedar Works and Fjord House with a named contact and a shared learning objective.',
      accept: [
        'Record site size, installation constraints and a contact role.',
        'Agree what each site hopes to learn from the first two weeks.',
      ],
    },
    {
      key: 'installation-checklist',
      title: 'Prepare the installation checklist',
      status: 'review',
      assignee: 'ben',
      reviewer: 'nora',
      startWeek: 0,
      endWeek: 0,
      remaining: 4,
      reviewDay: -3,
      touchedDay: -3,
      labels: ['pilot', 'documentation'],
      summary:
        'Combine physical placement, network readiness and room setup into one short checklist for an office contact.',
      accept: [
        'Include placement guidance and network prerequisites.',
        'Rehearse the checklist using an unopened pilot kit.',
      ],
    },
    {
      key: 'pilot-installations',
      title: 'Install Luma at the three pilot offices',
      status: 'todo',
      assignee: 'ben',
      dueDay: 39,
      priority: 'high',
      labels: ['pilot'],
      summary:
        'Coordinate three independently booked installations after the sensor batch and Cloud beta are ready, using the rehearsed setup checklist at every office.',
      accept: [
        'Complete both installation subtasks.',
        'Confirm each office can see a live reading and knows how to request help.',
      ],
    },
    {
      key: 'birch-installation',
      title: 'Install the Birch Studio pilot',
      status: 'todo',
      assignee: 'ben',
      parent: 'pilot-installations',
      startWeek: 5,
      endWeek: 5,
      remaining: 8,
      dueDay: 39,
      labels: ['pilot'],
      summary:
        'Install the allocated devices at Birch Studio using the rehearsed kit, setup flow and customer handover. Share observations with the team during installation week.',
      accept: [
        'Capture setup duration and any points of confusion.',
        'Obtain confirmation that all allocated rooms report readings.',
      ],
    },
    {
      key: 'remaining-installations',
      title: 'Onboard Cedar Works and Fjord House',
      status: 'todo',
      assignee: 'ben',
      parent: 'pilot-installations',
      startWeek: 5,
      endWeek: 5,
      remaining: 12,
      dueDay: 39,
      labels: ['pilot'],
      summary:
        'Complete the independently booked installations at Cedar Works and Fjord House using the rehearsed checklist, and share observations alongside the Birch Studio pilot.',
      accept: [
        'Verify room placement and a live reading at both offices.',
        'Record device allocations and handover notes for both sites.',
      ],
    },
    {
      key: 'pilot-feedback',
      reporter: 'nora',
      title: 'Turn pilot feedback into launch priorities',
      status: 'todo',
      assignee: 'nora',
      startWeek: 5,
      endWeek: 5,
      remaining: 10,
      dueDay: 39,
      priority: 'high',
      labels: ['pilot', 'discovery'],
      summary:
        'Gather setup observations and customer conversations throughout installation week. Prioritize early improvements as feedback arrives, without waiting for every office to finish onboarding.',
      accept: [
        'Distinguish observed problems from suggested solutions.',
        'Assign owners to the three highest-value improvements.',
      ],
    },
  ]),
  ...inProject('brand', [
    {
      key: 'positioning',
      title: 'Agree the Luma launch story',
      status: 'done',
      assignee: 'ben',
      startWeek: -2,
      endWeek: -1,
      remaining: 0,
      labels: ['launch', 'design'],
      summary:
        'Describe Luma around a practical customer outcome: understanding indoor conditions and taking informed workplace action.',
      accept: [
        'Agree the audience, core promise and product vocabulary.',
        'Remove claims that the pilot cannot yet substantiate.',
      ],
    },
    {
      key: 'landing-page-art',
      title: 'Create the landing page hero and product visuals',
      status: 'todo',
      assignee: 'sofia',
      startWeek: 3,
      endWeek: 3,
      remaining: 18,
      dueDay: 25,
      labels: ['design', 'launch'],
      summary:
        'Prepare the first launch visuals in week 3, after the enclosure finish is approved and the room dashboard design is ready. Keep this week focused on the product design deadlines.',
      accept: [
        'Produce desktop and mobile hero compositions.',
        'Use fictional customer data and approved product appearances.',
      ],
    },
    {
      key: 'photo-shot-list',
      title: 'Prepare the product photography shot list',
      status: 'todo',
      assignee: 'sofia',
      startWeek: 2,
      endWeek: 2,
      remaining: 8,
      labels: ['design', 'launch'],
      summary:
        'Plan a compact shoot showing the sensor on a desk, mounted on a wall and alongside the web dashboard.',
      accept: [
        'List the props, sample devices and image crops needed.',
        'Include one clear image of the setup kit contents.',
      ],
    },
    {
      key: 'landing-copy',
      title: 'Write the pilot launch landing page',
      status: 'progress',
      assignee: 'ben',
      startWeek: 0,
      endWeek: 1,
      remaining: 16,
      touchedDay: -4,
      labels: ['launch', 'documentation'],
      summary:
        'Write a concise explanation of the hardware, the web application and what joining the pilot involves.',
      accept: [
        'Match every product claim to reviewed functionality.',
        'Explain pilot expectations and the next step for an interested customer.',
      ],
    },
    {
      key: 'demo-video',
      title: 'Storyboard the two-minute Luma walkthrough',
      status: 'todo',
      assignee: 'sofia',
      startWeek: 4,
      endWeek: 4,
      remaining: 12,
      labels: ['design', 'launch'],
      summary:
        'Show a connected story from placing a sensor to comparing rooms and responding to an alert.',
      accept: [
        'Keep the story understandable without audio.',
        'List the exact product states and shots needed for recording.',
      ],
    },
    {
      key: 'case-study-outline',
      title: 'Outline a pilot customer story template',
      status: 'backlog',
      assignee: 'ben',
      remaining: 6,
      priority: 'low',
      labels: ['launch', 'discovery'],
      summary:
        'Prepare interview prompts for a later customer story; this fictional demo contains no real testimonial or measured customer result.',
      accept: [
        'Ask about the customer’s prior process and observed change.',
        'Identify evidence and permission needed before publishing a real story.',
      ],
    },
  ]),
  ...inProject('success', [
    {
      key: 'support-topics',
      archived: true,
      title: 'Map the most likely pilot support questions',
      status: 'done',
      assignee: 'ben',
      startWeek: -2,
      endWeek: -1,
      remaining: 0,
      labels: ['support', 'pilot'],
      summary:
        'Anticipate the questions around placement, Wi-Fi, missing readings and notification behavior.',
      accept: [
        'Group questions by the customer’s stage of use.',
        'Assign an engineering escalation owner for each technical category.',
      ],
    },
    {
      key: 'onboarding-guide',
      title: 'Draft the customer onboarding guide',
      status: 'review',
      assignee: 'atlas',
      reviewer: 'ben',
      startWeek: 0,
      endWeek: 0,
      remaining: 4,
      reviewDay: -5,
      touchedDay: -5,
      labels: ['documentation', 'agent', 'support'],
      summary:
        'Prepare a draft from the approved setup flow and installation checklist for Ben to verify with a real device.',
      accept: [
        'Use clear steps with an expected result after each stage.',
        'Flag uncertain instructions for human verification instead of inventing them.',
      ],
    },
    {
      key: 'support-playbook',
      title: 'Prepare the pilot support playbook',
      status: 'progress',
      assignee: 'ben',
      startWeek: 0,
      endWeek: 1,
      remaining: 12,
      labels: ['support', 'documentation'],
      summary:
        'Give customer success a short path for diagnosing a disconnected device and routing hardware or software problems.',
      accept: [
        'Include the information to collect without requesting credentials.',
        'Document replacement-kit and engineering escalation steps.',
      ],
    },
    {
      key: 'onboarding-rehearsal',
      title: 'Rehearse the customer onboarding walkthrough',
      status: 'todo',
      assignee: 'ben',
      startWeek: 3,
      endWeek: 3,
      remaining: 6,
      labels: ['support', 'pilot'],
      summary: 'Ask Nora to act as a first-time customer and follow the guide with a pilot kit.',
      accept: [
        'Finish the setup without undocumented assistance.',
        'Record and assign confusing steps before customer installation.',
      ],
    },
    {
      key: 'launch-webinar',
      title: 'Prepare the launch webinar and live demo',
      status: 'todo',
      assignee: 'ben',
      startWeek: 6,
      endWeek: 6,
      remaining: 12,
      dueDay: 46,
      labels: ['launch'],
      summary:
        'Build a short launch session around the pilot learning, a live room comparison and practical audience questions.',
      accept: [
        'Prepare a timed agenda and a recording fallback.',
        'Review product claims and screenshots against the release build.',
      ],
    },
    {
      key: 'launch-review',
      reporter: 'nora',
      title: 'Review pilot outcomes and approve the next cohort',
      status: 'todo',
      assignee: 'nora',
      startWeek: 6,
      endWeek: 6,
      remaining: 6,
      dueDay: 46,
      priority: 'high',
      labels: ['launch', 'pilot'],
      summary:
        'Decide whether the product and support process are ready for a broader customer cohort using the first pilot evidence.',
      accept: [
        'Review open risks, support load and pilot feedback.',
        'Record the decision and the conditions for the next cohort.',
      ],
    },
  ]),
]

/** One change in a task's history. The seed writes it after the task's
 * import row, in the words the app's own writer uses (model/demoSeed.ts).
 * `day` is a negative day offset from the anchor; `time` a UTC time of day. */
export type DemoChange = {
  key: string
  issue: string
  actor: string
  day: number
  time: string
} & (
  | { kind: 'status'; from: IssueStatus; to: IssueStatus; via?: 'mcp' }
  | { kind: 'label'; label: string } // a label key the task carries
  | { kind: 'link'; target: string } // a task key this task blocks in `links`
)

/* Oldest first within each task, on the weekdays of the week before the
 * anchor. A move into Done is at DEMO_DONE_DAY and DEMO_DONE_TIME, and the
 * last move into Review of a task still In Review, or reviewed to Done, is
 * at its reviewDay and DEMO_EVENT_TIME, so the stamps agree with the history
 * (northstarTaskTimes). Atlas, an agent, writes only the MCP change. */
const history: DemoChange[] = [
  {
    key: 'pcb-review-started',
    issue: 'pcb-review',
    actor: 'leo',
    day: -7,
    time: '10:00:00.000Z',
    kind: 'status',
    from: 'todo',
    to: 'progress',
  },
  {
    key: 'pcb-review-handed',
    issue: 'pcb-review',
    actor: 'leo',
    day: -4,
    time: '16:00:00.000Z',
    kind: 'status',
    from: 'progress',
    to: 'review',
  },
  {
    key: 'telemetry-contract-started',
    issue: 'telemetry-contract',
    actor: 'aisha',
    day: -7,
    time: '10:00:00.000Z',
    kind: 'status',
    from: 'todo',
    to: 'progress',
  },
  {
    key: 'telemetry-contract-blocks-ingestion',
    issue: 'telemetry-contract',
    actor: 'aisha',
    day: -6,
    time: '15:00:00.000Z',
    kind: 'link',
    target: 'ingestion',
  },
  {
    key: 'telemetry-contract-done',
    issue: 'telemetry-contract',
    actor: 'aisha',
    day: -3,
    time: '15:00:00.000Z',
    kind: 'status',
    from: 'progress',
    to: 'done',
  },
  {
    key: 'offline-buffer-started',
    issue: 'offline-buffer',
    actor: 'aisha',
    day: -7,
    time: '10:00:00.000Z',
    kind: 'status',
    from: 'todo',
    to: 'progress',
  },
  {
    key: 'offline-buffer-reliability',
    issue: 'offline-buffer',
    actor: 'aisha',
    day: -5,
    time: '15:00:00.000Z',
    kind: 'label',
    label: 'reliability',
  },
  {
    key: 'offline-buffer-handed',
    issue: 'offline-buffer',
    actor: 'aisha',
    day: -4,
    time: '15:00:00.000Z',
    kind: 'status',
    from: 'progress',
    to: 'review',
  },
  {
    key: 'offline-buffer-returned',
    issue: 'offline-buffer',
    actor: 'leo',
    day: -3,
    time: '16:00:00.000Z',
    kind: 'status',
    from: 'review',
    to: 'progress',
  },
  {
    key: 'design-tokens-handed',
    issue: 'design-tokens',
    actor: 'sofia',
    day: -5,
    time: '16:00:00.000Z',
    kind: 'status',
    from: 'progress',
    to: 'review',
  },
  {
    key: 'design-tokens-done',
    issue: 'design-tokens',
    actor: 'daniel',
    day: -3,
    time: '15:00:00.000Z',
    kind: 'status',
    from: 'review',
    to: 'done',
  },
  {
    key: 'room-cards-started',
    issue: 'room-cards',
    actor: 'daniel',
    day: -7,
    time: '10:00:00.000Z',
    kind: 'status',
    from: 'todo',
    to: 'progress',
  },
  {
    key: 'accessibility-audit-started',
    issue: 'accessibility-audit',
    actor: 'atlas',
    day: -6,
    time: '11:00:00.000Z',
    kind: 'status',
    from: 'todo',
    to: 'progress',
    via: 'mcp',
  },
  {
    key: 'installation-checklist-started',
    issue: 'installation-checklist',
    actor: 'ben',
    day: -7,
    time: '10:00:00.000Z',
    kind: 'status',
    from: 'todo',
    to: 'progress',
  },
  {
    key: 'installation-checklist-handed',
    issue: 'installation-checklist',
    actor: 'ben',
    day: -3,
    time: '16:00:00.000Z',
    kind: 'status',
    from: 'progress',
    to: 'review',
  },
  {
    key: 'birch-installation-planned',
    issue: 'birch-installation',
    actor: 'ben',
    day: -3,
    time: '11:00:00.000Z',
    kind: 'status',
    from: 'backlog',
    to: 'todo',
  },
]

const links: { source: string; target: string; type: LinkType }[] = [
  { source: 'sensor-selection', target: 'pcb-review', type: 'blocks' },
  { source: 'pcb-review', target: 'pcb-bringup', type: 'blocks' },
  { source: 'telemetry-contract', target: 'ingestion', type: 'blocks' },
  { source: 'ingestion', target: 'offline-buffer', type: 'relates' },
  { source: 'enclosure-finish', target: 'landing-page-art', type: 'blocks' },
  { source: 'airflow-validation', target: 'radio-matching', type: 'blocks' },
  { source: 'indicator-design', target: 'indicator-states', type: 'blocks' },
  { source: 'room-dashboard-design', target: 'history-chart', type: 'blocks' },
  { source: 'offline-buffer', target: 'reconnect-tests', type: 'blocks' },
  { source: 'ingestion', target: 'reconnect-tests', type: 'blocks' },
  { source: 'alert-copy', target: 'alert-delivery', type: 'blocks' },
  { source: 'alert-rules', target: 'alert-delivery', type: 'blocks' },
  { source: 'calibration', target: 'validation-signoff', type: 'blocks' },
  { source: 'thermal-check', target: 'validation-signoff', type: 'blocks' },
  { source: 'validation-signoff', target: 'pilot-batch', type: 'blocks' },
  { source: 'packaging-insert', target: 'drop-test', type: 'blocks' },
  { source: 'reconnect-tests', target: 'beta-release', type: 'blocks' },
  { source: 'alert-delivery', target: 'beta-release', type: 'blocks' },
  { source: 'pilot-batch', target: 'birch-installation', type: 'blocks' },
  { source: 'beta-release', target: 'birch-installation', type: 'blocks' },
  { source: 'birch-installation', target: 'remaining-installations', type: 'relates' },
  { source: 'installation-checklist', target: 'onboarding-guide', type: 'relates' },
  { source: 'remaining-installations', target: 'pilot-feedback', type: 'relates' },
  { source: 'pilot-feedback', target: 'launch-review', type: 'blocks' },
]

export const MARKETING_DEMO = {
  organization: { name: 'Northstar Labs', slug: 'northstar-labs-demo' },
  teams,
  people,
  projects,
  issues,
  labels: [
    { key: 'hardware', name: 'Hardware', color: '#D97706' },
    { key: 'firmware', name: 'Firmware', color: '#7C3AED' },
    { key: 'software', name: 'Software', color: '#2563EB' },
    { key: 'design', name: 'Design', color: '#DB2777' },
    { key: 'ux', name: 'UX', color: '#BE185D' },
    { key: 'quality', name: 'Quality', color: '#0F766E' },
    { key: 'pilot', name: 'Pilot', color: '#0891B2' },
    { key: 'launch', name: 'Launch', color: '#EA580C' },
    { key: 'integration', name: 'Integration', color: '#4F46E5' },
    { key: 'security', name: 'Security', color: '#475569' },
    { key: 'accessibility', name: 'Accessibility', color: '#15803D' },
    { key: 'performance', name: 'Performance', color: '#B45309' },
    { key: 'reliability', name: 'Reliability', color: '#0369A1' },
    { key: 'documentation', name: 'Documentation', color: '#64748B' },
    { key: 'support', name: 'Support', color: '#C2410C' },
    { key: 'discovery', name: 'Discovery', color: '#9333EA' },
    { key: 'agent', name: 'Agent', color: '#334155' },
  ],
  links,
  history,
  milestones: [
    // what Northstar finished before the anchor, three on each top-level
    // project and outside the recorded Roadmap's weeks -3 to 6, so the
    // Milestones window's Past and its search show rows on every copy
    {
      key: 'requirements-signed',
      project: 'sensor',
      name: 'Sensor requirements signed off',
      week: -12,
    },
    { key: 'rev-a-tested', project: 'sensor', name: 'Revision A boards tested', week: -8 },
    { key: 'enclosure-frozen', project: 'sensor', name: 'Enclosure design frozen', week: -5 },
    { key: 'schema-agreed', project: 'cloud', name: 'Telemetry schema agreed', week: -11 },
    { key: 'onboarding-api-live', project: 'cloud', name: 'Device onboarding API live', week: -7 },
    { key: 'alert-rules-drafted', project: 'cloud', name: 'Alert rules drafted', week: -4 },
    { key: 'pilot-sites-chosen', project: 'launch', name: 'Pilot sites chosen', week: -10 },
    { key: 'office-survey-done', project: 'launch', name: 'Office survey complete', week: -6 },
    { key: 'installers-booked', project: 'launch', name: 'Installer training booked', week: -4 },
    { key: 'pcb-released', project: 'sensor', name: 'Revision B ready', week: 1 },
    { key: 'prototype-validated', project: 'sensor', name: 'Prototype validated', week: 3 },
    { key: 'batch-ready', project: 'sensor', name: 'Pilot batch ready', week: 4 },
    { key: 'dashboard-ready', project: 'cloud', name: 'Dashboard ready for feedback', week: 2 },
    { key: 'cloud-beta-ready', project: 'cloud', name: 'Cloud beta ready', week: 4 },
    { key: 'pilot-installed', project: 'launch', name: 'Three offices live', week: 5 },
    { key: 'pilot-launch', project: 'launch', name: 'Pilot launch review', week: 6 },
  ],
  comments: [
    {
      key: 'power-review',
      issue: 'standby-power',
      author: 'aisha',
      day: -3,
      body: 'The sensor rail stays on after the radio enters sleep. I have a firmware branch ready to compare once the new power sequence is confirmed.',
    },
    {
      key: 'power-measurement',
      issue: 'standby-power',
      author: 'leo',
      day: -2,
      body: 'I reproduced the transition on the bench. Next step is to compare both sequences using the same sampling interval and save the traces with the review.',
    },
    {
      key: 'finish-review',
      issue: 'enclosure-finish',
      author: 'emil',
      day: -2,
      body: 'All three samples are ready. Please check indicator visibility in daylight as well as under office lighting before we release the finish reference.',
    },
    {
      key: 'dashboard-feedback',
      issue: 'room-dashboard-design',
      author: 'ben',
      day: -2,
      body: 'The pilot managers asked to see when each room last reported. A quiet room with stale data should not look like a room with reassuring readings.',
    },
    {
      key: 'dashboard-response',
      issue: 'room-dashboard-design',
      author: 'sofia',
      day: -1,
      body: 'Added separate states for stale readings and rooms awaiting a first sample. The comparison header now keeps the selected period visible.',
    },
    {
      key: 'design-conflict',
      issue: 'landing-page-art',
      author: 'nora',
      day: -1,
      body: 'Sofia has 24 hours planned this week against the default 32 hours of capacity for the enclosure review and dashboard design. The 18-hour hero task is scheduled in week 3, after the finish approval and before its due date.',
    },
    {
      key: 'design-resolution',
      issue: 'landing-page-art',
      author: 'sofia',
      day: -1,
      body: 'The schedule works for me. I will finish the dashboard and enclosure review first, then create the launch visuals using the approved product state in week 3.',
    },
    {
      key: 'access-test-report',
      issue: 'access-tests',
      author: 'atlas',
      day: -1,
      body: 'Draft coverage includes foreign room IDs, foreign device IDs and an authorized control request. Daniel: please review the refusal assertions before approving the suite.',
    },
    {
      key: 'guide-human-review',
      issue: 'onboarding-guide',
      author: 'atlas',
      day: -5,
      body: 'The draft follows the reviewed setup flow. I flagged the indicator timing and the failed Wi-Fi recovery step for Ben to verify with a physical device.',
    },
    {
      key: 'guide-review-plan',
      issue: 'onboarding-guide',
      author: 'ben',
      day: -5,
      body: 'I will use an unopened kit for the rehearsal and check those two steps before sharing the guide with the pilot contacts.',
    },
    {
      key: 'pilot-batch-gate',
      issue: 'pilot-batch',
      author: 'emil',
      day: -1,
      body: 'The assembly slot is reserved. Release remains on hold until the prototype validation review is complete; components can be prepared in the meantime.',
    },
    {
      key: 'beta-release-gate',
      issue: 'beta-release',
      author: 'daniel',
      day: -1,
      body: 'The beta release is waiting on the reconnect scenario and notification path. Atlas has the verification tasks; I will review their evidence before signing off.',
    },
    {
      key: 'sensor-selection-supply-note',
      issue: 'sensor-selection',
      author: 'emil',
      day: -7,
      body: 'The preferred module and its approved connector are available from both suppliers. I recorded their order multiples so the pilot purchase does not create an unexpected excess.',
    },
    {
      key: 'sensor-selection-decision-note',
      issue: 'sensor-selection',
      author: 'leo',
      day: -4,
      body: 'Selection recorded: the smaller module meets the response requirement without changing the enclosure depth. The comparison also explains why we rejected the lowest-cost option.',
    },
    {
      key: 'pcb-revb-release-scope',
      issue: 'pcb-revb',
      author: 'leo',
      day: -6,
      body: 'Revision B is limited to the analog supply, antenna clearance and additional test points. Please keep feature requests for a later board revision.',
    },
    {
      key: 'pcb-revb-firmware-handoff',
      issue: 'pcb-revb',
      author: 'aisha',
      day: -4,
      body: 'I will check the revised pin map before the fabrication package is frozen. Bring-up needs a way to disable the radio while we inspect the sensor rails.',
    },
    {
      key: 'pcb-revb-release-gate',
      issue: 'pcb-revb',
      author: 'nora',
      day: -1,
      body: 'Keep the release open until both the independent layout review and first-board bring-up are recorded. A fabrication package alone does not close this parent task.',
    },
    {
      key: 'pcb-review-power-check',
      issue: 'pcb-review',
      author: 'aisha',
      day: -5,
      body: 'Please trace the sensor enable signal through reset as well as normal startup. The standby investigation suggests its default state deserves another look.',
    },
    {
      key: 'pcb-review-clearance-check',
      issue: 'pcb-review',
      author: 'emil',
      day: -4,
      body: 'Use the latest enclosure outline for the antenna keep-out check. The wall-mount position brings the cable bend closer to that corner than the desk position does.',
    },
    {
      key: 'pcb-review-open-findings',
      issue: 'pcb-review',
      author: 'leo',
      day: -2,
      body: 'The remaining review notes are grouped into electrical rules and enclosure clearance. I am holding the order until both groups have an explicit reviewer decision.',
    },
    {
      key: 'pcb-review-signoff-record',
      issue: 'pcb-review',
      author: 'nora',
      day: -1,
      body: 'Please put the reviewer name and board revision beside the sign-off. That will let us distinguish approval of this package from the earlier prototype.',
    },
    {
      key: 'pcb-bringup-sequence-note',
      issue: 'pcb-bringup',
      author: 'leo',
      day: -5,
      body: 'The first power-up will use the current-limited bench supply with the radio disabled. We will enable one rail at a time and save the startup traces.',
    },
    {
      key: 'pcb-bringup-debug-build',
      issue: 'pcb-bringup',
      author: 'aisha',
      day: -2,
      body: 'I will prepare a diagnostic build that reads each sensor separately. It should make a wiring fault distinguishable from a problem in the combined measurement loop.',
    },
    {
      key: 'standby-power-measurement-context',
      issue: 'standby-power',
      author: 'atlas',
      day: -1,
      body: 'Please include supply voltage, sample interval and firmware revision with each trace. I can then compare the captures without treating a configuration change as a power saving.',
    },
    {
      key: 'usb-protection-verification-record',
      issue: 'usb-protection',
      author: 'leo',
      day: -4,
      body: 'Protection ratings and both connector orientations are recorded in the review notes. The approved alternates use the same footprint, so procurement can substitute them without a board change.',
    },
    {
      key: 'radio-matching-enclosure-fixture',
      issue: 'radio-matching',
      author: 'emil',
      day: -6,
      body: 'I will reserve an enclosure from the airflow build for these measurements. Please keep the fitted lid and final cable route in place during tuning.',
    },
    {
      key: 'radio-matching-test-order',
      issue: 'radio-matching',
      author: 'leo',
      day: -3,
      body: 'We should measure the untuned board first, then change one matching component at a time. Desk, wall and side orientations all need a recorded result.',
    },
    {
      key: 'radio-matching-release-condition',
      issue: 'radio-matching',
      author: 'nora',
      day: -1,
      body: 'Keep the tuning session after airflow validation. If the vent geometry changes, we need to know before treating the enclosure measurements as final.',
    },
    {
      key: 'battery-option-scope-note',
      issue: 'battery-option',
      author: 'nora',
      day: -3,
      body: 'Keep this as a post-pilot comparison. A useful first result is the battery-life tradeoff at two sampling intervals, including the space and servicing cost of the battery.',
    },
    {
      key: 'sensor-driver-unit-review',
      issue: 'sensor-driver',
      author: 'leo',
      day: -8,
      body: 'Please keep the raw sensor error codes separate from valid measurements. A missing temperature reading must not become a believable zero in the normalized output.',
    },
    {
      key: 'sensor-driver-interface-record',
      issue: 'sensor-driver',
      author: 'aisha',
      day: -6,
      body: 'The shared interface now carries units, sample sequence and device timestamp alongside the measurements. Invalid sensor responses return an explicit error instead of a numeric reading.',
    },
    {
      key: 'sensor-driver-fixture-review',
      issue: 'sensor-driver',
      author: 'atlas',
      day: -4,
      body: 'The fixture set covers a valid sample, a sensor error and a sequence increment. The expected outputs keep temperature and relative humidity distinct from the CO₂ value.',
    },
    {
      key: 'telemetry-delivery-scope',
      issue: 'telemetry',
      author: 'aisha',
      day: -6,
      body: 'The payload agreement is complete; reconnect behavior is the remaining work in this parent. Live and buffered samples must pass through the same validation path.',
    },
    {
      key: 'telemetry-memory-budget',
      issue: 'telemetry',
      author: 'leo',
      day: -4,
      body: 'Please include the buffer memory budget in the protocol notes. I want to check it against the production-intent board before we promise a longer outage window.',
    },
    {
      key: 'telemetry-evidence-request',
      issue: 'telemetry',
      author: 'nora',
      day: -2,
      body: 'For the review, show one uninterrupted session and one outage/recovery session from the same device. That will make the difference in delivery behavior clear.',
    },
    {
      key: 'telemetry-open-work-note',
      issue: 'telemetry',
      author: 'aisha',
      day: -1,
      body: 'I am keeping this open while the replay work is in progress. The agreed payload is stable, but we still need evidence that a reconnect does not create duplicate readings.',
    },
    {
      key: 'telemetry-contract-version-note',
      issue: 'telemetry-contract',
      author: 'aisha',
      day: -6,
      body: 'The agreed example includes a payload version, device identifier and sample sequence. An unknown version is rejected explicitly rather than interpreted as the current format.',
    },
    {
      key: 'telemetry-contract-handoff-note',
      issue: 'telemetry-contract',
      author: 'atlas',
      day: -4,
      body: 'The valid and rejected examples are ready for the firmware and ingestion checks to share. Keeping one fixture pair should help us spot contract drift on either side.',
    },
    {
      key: 'offline-buffer-outage-case',
      issue: 'offline-buffer',
      author: 'leo',
      day: -6,
      body: 'Please include an outage that ends while a new measurement is being sampled. That is the point where I would expect replay and live delivery to compete.',
    },
    {
      key: 'offline-buffer-sequence-plan',
      issue: 'offline-buffer',
      author: 'aisha',
      day: -5,
      body: 'I am using the device sequence to keep buffered samples ordered. The replay queue still needs a bounded drain rate so sampling cannot be starved.',
    },
    {
      key: 'offline-buffer-observation-plan',
      issue: 'offline-buffer',
      author: 'atlas',
      day: -3,
      body: 'I can compare expected and received sequences for the 30-minute outage fixture. Please expose queue depth in the test log so we can see whether replay is making steady progress.',
    },
    {
      key: 'offline-buffer-capacity-edge',
      issue: 'offline-buffer',
      author: 'nora',
      day: -2,
      body: 'Document what happens when the buffer fills, even if that is outside the agreed outage window. The support guide needs an honest description of any measurements we cannot recover.',
    },
    {
      key: 'offline-buffer-next-check',
      issue: 'offline-buffer',
      author: 'aisha',
      day: -1,
      body: 'Next I will combine the full-buffer case with a reconnect burst. The normal replay path is under test; I have not yet signed off recovery with live sampling active.',
    },
    {
      key: 'wifi-setup-retry-copy',
      issue: 'wifi-setup',
      author: 'sofia',
      day: -5,
      body: 'The retry state should say that the network details need checking, without displaying the password again. Keep the action label consistent with the setup prototype.',
    },
    {
      key: 'wifi-setup-credential-review',
      issue: 'wifi-setup',
      author: 'aisha',
      day: -3,
      body: 'The review build keeps the last working credentials until the replacement connection succeeds. Please check the retry path both on a new device and one that has connected before.',
    },
    {
      key: 'wifi-setup-review-case',
      issue: 'wifi-setup',
      author: 'leo',
      day: -1,
      body: 'I will also try a network that disappears during connection. We should distinguish that recovery path from a rejected password before approving the change.',
    },
    {
      key: 'safe-updates-failure-matrix',
      issue: 'safe-updates',
      author: 'aisha',
      day: -6,
      body: 'I propose three initial failure cases: invalid signature, interrupted download and a new image that does not boot. Each needs a clear expected device state.',
    },
    {
      key: 'safe-updates-power-case',
      issue: 'safe-updates',
      author: 'leo',
      day: -4,
      body: 'Add power loss between writing the image and switching the boot target. We need to know which image the device selects after that interruption.',
    },
    {
      key: 'safe-updates-rollout-scope',
      issue: 'safe-updates',
      author: 'nora',
      day: -2,
      body: 'Start with a controlled update on internal devices. Pilot-office rollout should wait until rollback has been demonstrated and the support steps are written down.',
    },
    {
      key: 'safe-updates-evidence-format',
      issue: 'safe-updates',
      author: 'atlas',
      day: -1,
      body: 'I can prepare a result table keyed by old image, new image and failure point. Please include the booted version in the evidence so a successful restart cannot hide a failed rollback.',
    },
    {
      key: 'indicator-states-design-handoff',
      issue: 'indicator-states',
      author: 'sofia',
      day: -4,
      body: 'The approved patterns distinguish setup and reconnecting by timing as well as color. Please preserve the low brightness and the normal-operation no-light option.',
    },
    {
      key: 'indicator-states-implementation-plan',
      issue: 'indicator-states',
      author: 'aisha',
      day: -1,
      body: 'I will drive the patterns from connection state changes, with a single timing table. That should make the design timings easy to review without reading the networking logic.',
    },
    {
      key: 'diagnostic-bundle-data-boundary',
      issue: 'diagnostic-bundle',
      author: 'nora',
      day: -3,
      body: 'For the first proposal, list each diagnostic field and the support question it answers. Firmware version and recent error codes are useful; network secrets must stay out of the bundle.',
    },
    {
      key: 'enclosure-release-checklist',
      issue: 'enclosure',
      author: 'emil',
      day: -6,
      body: 'I am tracking finish approval and airflow validation separately. The enclosure release needs both, plus the dimensioned assembly clearances for the supplier.',
    },
    {
      key: 'enclosure-visual-reference',
      issue: 'enclosure',
      author: 'sofia',
      day: -4,
      body: 'Once the finish is approved, I will use that sample reference for the launch visuals. Please flag any geometry change that alters the front view or indicator opening.',
    },
    {
      key: 'enclosure-board-clearance',
      issue: 'enclosure',
      author: 'leo',
      day: -2,
      body: 'Please retain access to the revision B test points until bring-up is complete. A small removable fixture is preferable to leaving extra openings in the pilot enclosure.',
    },
    {
      key: 'enclosure-open-gates',
      issue: 'enclosure',
      author: 'emil',
      day: -1,
      body: 'The two subtasks still hold the release open. I will issue one revision package after their decisions so the assembly partner does not combine an old finish note with new geometry.',
    },
    {
      key: 'enclosure-finish-comparison-plan',
      issue: 'enclosure-finish',
      author: 'sofia',
      day: -4,
      body: 'I will compare the samples beside the dashboard palette and under the pilot office lighting conditions. The selection needs to work as a physical product before we use it in imagery.',
    },
    {
      key: 'enclosure-finish-light-check',
      issue: 'enclosure-finish',
      author: 'leo',
      day: -1,
      body: 'Please check the indicator at its approved low brightness, not the bench-test maximum. Otherwise a finish can look acceptable during review and obscure the real setup signal.',
    },
    {
      key: 'airflow-validation-reference-setup',
      issue: 'airflow-validation',
      author: 'emil',
      day: -6,
      body: 'I am pairing each enclosed reading with an uncovered reference device in the same position. We need response time as well as steady-state offset.',
    },
    {
      key: 'airflow-validation-cable-position',
      issue: 'airflow-validation',
      author: 'leo',
      day: -5,
      body: 'Keep the USB cable route consistent between runs. In the wall position it can sit near the lower vent and change the airflow we are trying to measure.',
    },
    {
      key: 'airflow-validation-firmware-context',
      issue: 'airflow-validation',
      author: 'aisha',
      day: -3,
      body: 'Please record the sampling interval and radio duty cycle with the measurements. I need those conditions before deciding whether a firmware temperature correction is appropriate.',
    },
    {
      key: 'airflow-validation-comparison-table',
      issue: 'airflow-validation',
      author: 'atlas',
      day: -2,
      body: 'I will separate desk and wall results in the comparison table. Averaging the two orientations would hide a slow response in just one mounting position.',
    },
    {
      key: 'airflow-validation-next-run',
      issue: 'airflow-validation',
      author: 'emil',
      day: -1,
      body: 'The next run will repeat the orientation comparison with the cable secured. I am leaving the vent geometry open until we have a consistent result across both positions.',
    },
    {
      key: 'mounting-concept-installation-note',
      issue: 'mounting-concept',
      author: 'sofia',
      day: -7,
      body: 'The desk position keeps the indicator visible without pointing it directly at a seated user. The removable wall mount gives us the same front appearance in both locations.',
    },
    {
      key: 'mounting-concept-decision-record',
      issue: 'mounting-concept',
      author: 'emil',
      day: -4,
      body: 'The shared enclosure approach is recorded with its placement constraints and accessory list. Bracket retention remains a separate validation task before pilot installation.',
    },
    {
      key: 'indicator-design-approved-patterns',
      issue: 'indicator-design',
      author: 'sofia',
      day: -4,
      body: 'The interaction specification now records timing, brightness and the no-light option. Setup and reconnecting use distinct rhythms, so the meaning does not depend on recognizing a color.',
    },
    {
      key: 'wall-bracket-surface-list',
      issue: 'wall-bracket',
      author: 'emil',
      day: -5,
      body: 'I will use the two wall finishes represented in the pilot offices and repeat removal on each. Please flag any additional surface before we prepare the fixtures.',
    },
    {
      key: 'wall-bracket-cable-load',
      issue: 'wall-bracket',
      author: 'leo',
      day: -3,
      body: 'Include the normal cable bend and a gentle sideways pull in the setup. The bracket must keep the sensor level while the cable is connected.',
    },
    {
      key: 'wall-bracket-inspection-note',
      issue: 'wall-bracket',
      author: 'sofia',
      day: -1,
      body: 'After the removal cycles, check the visible edges as well as retention. A mount that holds but leaves obvious marks will make repositioning harder to recommend.',
    },
    {
      key: 'packaging-insert-opening-order',
      issue: 'packaging-insert',
      author: 'sofia',
      day: -4,
      body: 'Put the setup card above the cable compartment so it is the first thing someone sees. The device should lift out without pulling on its indicator opening.',
    },
    {
      key: 'packaging-insert-prototype-plan',
      issue: 'packaging-insert',
      author: 'emil',
      day: -1,
      body: 'I will compare two folded-paper layouts before committing to the insert. Both need enough restraint for the handling test and space for the same cable used in the pilot kit.',
    },
    {
      key: 'color-variants-cost-question',
      issue: 'color-variants',
      author: 'emil',
      day: -3,
      body: 'When this reaches discovery, include supplier minimum quantities beside each finish direction. A color that works visually may still be unsuitable for a small follow-on batch.',
    },
    {
      key: 'validation-plan-evidence-owners',
      issue: 'validation-plan',
      author: 'nora',
      day: -7,
      body: 'Every pilot gate now has an evidence owner and a named reviewer. The checklist separates the prototype decision from the later commercial certification work.',
    },
    {
      key: 'validation-plan-engineering-review',
      issue: 'validation-plan',
      author: 'leo',
      day: -4,
      body: 'Engineering has reviewed the calibration, thermal and connectivity gates. The sign-off task can use this checklist to record any accepted follow-up work without losing the original requirement.',
    },
    {
      key: 'calibration-reference-identity',
      issue: 'calibration',
      author: 'nora',
      day: -6,
      body: 'Please record the reference instrument identifier and its calibration status before collecting the comparison series. We need to be able to explain the origin of the reference values.',
    },
    {
      key: 'calibration-condition-plan',
      issue: 'calibration',
      author: 'leo',
      day: -4,
      body: 'I am keeping the three indoor conditions as separate runs. Each will include the placement, settling time and raw readings before any correction is applied.',
    },
    {
      key: 'calibration-correction-handoff',
      issue: 'calibration',
      author: 'aisha',
      day: -2,
      body: 'Share the raw and corrected values together. I want to confirm that any proposed firmware offset does not compensate for an enclosure effect that changes with orientation.',
    },
    {
      key: 'calibration-review-threshold',
      issue: 'calibration',
      author: 'leo',
      day: -1,
      body: 'The comparison is still in progress. I will bring the observed error range to the validation review rather than summarizing the result as a single average.',
    },
    {
      key: 'soak-test-sequence-accounting',
      issue: 'soak-test',
      author: 'atlas',
      day: -6,
      body: 'I will prepare the report around expected versus received sample sequences. A continuous stream of log lines should not count as evidence that every sample arrived.',
    },
    {
      key: 'soak-test-network-interruption',
      issue: 'soak-test',
      author: 'aisha',
      day: -5,
      body: 'Reserve one controlled network interruption in the run plan. The report should distinguish missing samples from buffered samples that arrive later.',
    },
    {
      key: 'soak-test-power-conditions',
      issue: 'soak-test',
      author: 'leo',
      day: -3,
      body: 'Keep the device on its normal power supply throughout the planned outage. We can test power interruption separately without confusing the reconnect result.',
    },
    {
      key: 'soak-test-trace-links',
      issue: 'soak-test',
      author: 'atlas',
      day: -2,
      body: 'Each anomaly entry will point to its sample range and source trace. I will leave the outcome fields empty until the full 72-hour run has finished.',
    },
    {
      key: 'soak-test-human-review',
      issue: 'soak-test',
      author: 'nora',
      day: -1,
      body: 'Aisha should review any gap classification before the report is used for readiness. We need a human decision on whether an anomaly is understood or still open.',
    },
    {
      key: 'precompliance-booking-scope',
      issue: 'precompliance',
      author: 'leo',
      day: -4,
      body: 'Ask the lab to cover the radio-active and normal sampling modes on revision B. We should confirm their fixture requirements before packing the prototype.',
    },
    {
      key: 'precompliance-request-plan',
      issue: 'precompliance',
      author: 'nora',
      day: -1,
      body: 'I will request a provisional slot with that scope and the firmware-mode instructions. The booking is still pending; this task stays open until the lab confirms it.',
    },
    {
      key: 'thermal-check-steady-state',
      issue: 'thermal-check',
      author: 'emil',
      day: -5,
      body: 'I will define a settling period before measuring the enclosure rise. A brief startup reading would miss the steady-state condition we need for calibration.',
    },
    {
      key: 'thermal-check-radio-case',
      issue: 'thermal-check',
      author: 'aisha',
      day: -3,
      body: 'For the reconnect case, use a controlled unsuccessful connection attempt rather than changing networks by hand. That should give us a repeatable period of radio activity.',
    },
    {
      key: 'thermal-check-result-handoff',
      issue: 'thermal-check',
      author: 'leo',
      day: -1,
      body: 'Please keep desk and wall results separate when you share them. I will compare each with the calibration setup before we choose any correction strategy.',
    },
    {
      key: 'drop-test-sequence-plan',
      issue: 'drop-test',
      author: 'emil',
      day: -2,
      body: 'The handling sequence will use the completed packaging insert and a fully assembled sensor. I will photograph the package before opening it, then check the enclosure and device self-test.',
    },
    {
      key: 'validation-signoff-review-packet',
      issue: 'validation-signoff',
      author: 'nora',
      day: -6,
      body: 'The review packet should contain the calibration comparison and thermal results, with unresolved findings visible on the first page. Please avoid a slide that only says all tests passed.',
    },
    {
      key: 'validation-signoff-electronics-input',
      issue: 'validation-signoff',
      author: 'leo',
      day: -4,
      body: 'I will provide the calibration evidence and identify any limits of the tested conditions. We should separate a known operating limit from an unexplained measurement error.',
    },
    {
      key: 'validation-signoff-mechanical-input',
      issue: 'validation-signoff',
      author: 'emil',
      day: -2,
      body: 'I will bring the thermal evidence for both orientations. Assembly release remains on hold until this review records the pilot decision.',
    },
    {
      key: 'validation-signoff-decision-record',
      issue: 'validation-signoff',
      author: 'nora',
      day: -1,
      body: 'If we accept follow-up work, the decision needs an owner, a date and a reason it does not block the pilot. Any launch-blocking finding means deferring the batch.',
    },
    {
      key: 'production-certification-market-scope',
      issue: 'production-certification',
      author: 'nora',
      day: -5,
      body: 'Start the later assessment by confirming the intended markets and product configuration. The pilot pre-compliance session should not be presented as commercial certification.',
    },
    {
      key: 'production-certification-specialist-input',
      issue: 'production-certification',
      author: 'leo',
      day: -2,
      body: 'I suggest getting specialist advice on the final radio and enclosure combination before estimating the external test budget. We can gather lead-time ranges without committing the pilot schedule.',
    },
    {
      key: 'supplier-shortlist-inspection-note',
      issue: 'supplier-shortlist',
      author: 'leo',
      day: -8,
      body: 'The comparison should show whether each partner can inspect the fine-pitch components and handle a small rework batch. Price alone will not tell us whether bring-up support is practical.',
    },
    {
      key: 'supplier-shortlist-choice-record',
      issue: 'supplier-shortlist',
      author: 'emil',
      day: -6,
      body: 'The preferred partner and backup are recorded with lead times, inspection coverage and rework terms. Both understand that this is a 30-unit production-intent pilot.',
    },
    {
      key: 'supplier-shortlist-commercial-review',
      issue: 'supplier-shortlist',
      author: 'nora',
      day: -4,
      body: 'The shortlist gives us a clear fallback if the preferred slot moves. Keep the comparison with the purchasing notes so a later order does not need to repeat the assessment.',
    },
    {
      key: 'bom-alternates-risk-list',
      issue: 'bom-alternates',
      author: 'emil',
      day: -6,
      body: 'The review is focused on the two longest-lead components. I have separated electrical compatibility from supplier availability so neither gets mistaken for approval of the other.',
    },
    {
      key: 'bom-alternates-electrical-check',
      issue: 'bom-alternates',
      author: 'leo',
      day: -4,
      body: 'I will check tolerance, voltage rating and startup behavior for both candidates. Matching the footprint is necessary, but it is not enough to approve an alternate.',
    },
    {
      key: 'bom-alternates-firmware-question',
      issue: 'bom-alternates',
      author: 'aisha',
      day: -2,
      body: 'Please flag any alternate that changes the sensor startup time. The firmware should not need a hidden delay adjustment just because procurement used the backup part.',
    },
    {
      key: 'bom-alternates-procurement-gate',
      issue: 'bom-alternates',
      author: 'emil',
      day: -1,
      body: 'I am holding the procurement note in review until Leo closes the electrical checks. The supplier references will include the exact approved part numbers.',
    },
    {
      key: 'assembly-guide-routing-photos',
      issue: 'assembly-guide',
      author: 'emil',
      day: -6,
      body: 'The draft sequence starts with cable routing before the lid is fitted. I am adding close-up views at the two places where the cable can be pinched.',
    },
    {
      key: 'assembly-guide-esd-note',
      issue: 'assembly-guide',
      author: 'leo',
      day: -5,
      body: 'Please put the handling precautions before the first board step. An inspection reminder at the end comes too late to prevent damage during assembly.',
    },
    {
      key: 'assembly-guide-firmware-boundary',
      issue: 'assembly-guide',
      author: 'aisha',
      day: -3,
      body: 'Keep flashing and the end-of-line check as named steps with an expected result. The guide should make it clear when a unit is ready to pack and when it needs investigation.',
    },
    {
      key: 'assembly-guide-independent-read',
      issue: 'assembly-guide',
      author: 'sofia',
      day: -2,
      body: 'I can follow the draft using a spare enclosure and record where I need to ask for help. The fastener illustrations need to show orientation as well as position.',
    },
    {
      key: 'assembly-guide-next-revision',
      issue: 'assembly-guide',
      author: 'emil',
      day: -1,
      body: 'I will use that walkthrough to revise the draft before supplier handoff. The task stays in progress until a second person can complete the sequence without verbal instructions.',
    },
    {
      key: 'factory-check-result-format',
      issue: 'factory-check',
      author: 'atlas',
      day: -4,
      body: 'I can draft a result record with serial number, test version and a separate result for identity, readings and connectivity. A single pass flag would make rework harder to diagnose.',
    },
    {
      key: 'factory-check-operator-flow',
      issue: 'factory-check',
      author: 'aisha',
      day: -1,
      body: 'I will keep the operator flow short, with a clear stop on failure. Retesting must create a new result for the same serial number rather than overwrite the first attempt.',
    },
    {
      key: 'pilot-batch-validation-hold',
      issue: 'pilot-batch',
      author: 'nora',
      day: -6,
      body: 'Please keep preparation separate from assembly release. The reserved slot is useful, but the prototype validation decision remains the gate for starting the batch.',
    },
    {
      key: 'pilot-batch-part-staging',
      issue: 'pilot-batch',
      author: 'leo',
      day: -4,
      body: 'Components can be checked and staged while that gate is open. Keep any unapproved alternates out of the build trays so they cannot slip into the pilot units.',
    },
    {
      key: 'pilot-batch-device-records',
      issue: 'pilot-batch',
      author: 'aisha',
      day: -2,
      body: 'I will plan the firmware and functional-check records around the device serials. The replacement reserve should have the same inspection evidence as the office allocations.',
    },
    {
      key: 'serial-labels-scan-layout',
      issue: 'serial-labels',
      author: 'sofia',
      day: -5,
      body: 'Please leave enough quiet space around the setup code at the final printed size. I can review placement on the enclosure and on the kit card before we choose the label layout.',
    },
    {
      key: 'serial-labels-identity-boundary',
      issue: 'serial-labels',
      author: 'aisha',
      day: -3,
      body: 'The label will identify the device for setup without including a reusable credential. I will check the printed value against the device register before each label is accepted.',
    },
    {
      key: 'serial-labels-duplicate-check',
      issue: 'serial-labels',
      author: 'atlas',
      day: -1,
      body: 'I can prepare a duplicate check across the planned label set. Please include one intentionally repeated code in the test input to prove that the check rejects it.',
    },
    {
      key: 'shipping-manifest-allocation-plan',
      issue: 'shipping-manifest',
      author: 'emil',
      day: -4,
      body: 'I will prepare a separate manifest for Birch Studio, Cedar Works and Fjord House, then reconcile the three against the batch register. Two complete replacement kits remain outside the office allocations.',
    },
    {
      key: 'shipping-manifest-handover-detail',
      issue: 'shipping-manifest',
      author: 'nora',
      day: -1,
      body: 'Include the destination contact and kit contents beside the device serials. That will let customer success check a delivery without needing access to the supplier packing notes.',
    },
    {
      key: 'batch-cost-review-comparison-scope',
      issue: 'batch-cost-review',
      author: 'emil',
      day: -3,
      body: 'For the later cost review, separate tooling and setup fees from recurring parts and assembly. Otherwise the small pilot quantity will make every production estimate look more expensive than it is.',
    },
    {
      key: 'customer-journeys-first-outcome',
      issue: 'customer-journeys',
      author: 'sofia',
      day: -8,
      body: 'The first useful outcome is seeing a real reading for a named room. I moved trend comparison into the second visit so the first session stays focused on setup.',
    },
    {
      key: 'customer-journeys-contact-review',
      issue: 'customer-journeys',
      author: 'ben',
      day: -6,
      body: 'Both pilot contacts recognized the handoff problem: the person opening the box may not have the Wi-Fi details. The journey now asks for a network contact before delivery.',
    },
    {
      key: 'customer-journeys-accepted-map',
      issue: 'customer-journeys',
      author: 'nora',
      day: -4,
      body: 'Reviewed with customer success. The setup checklist and first-week check-in each have an owner; this map is ready to guide the pilot material.',
    },
    {
      key: 'room-dashboard-design-comparison-scope',
      issue: 'room-dashboard-design',
      author: 'sofia',
      day: -6,
      body: 'I am keeping the first comparison to current readings and one shared historical period. Per-room date controls would make it too easy to compare different days without noticing.',
    },
    {
      key: 'room-dashboard-design-unit-labels',
      issue: 'room-dashboard-design',
      author: 'daniel',
      day: -5,
      body: 'Please keep ppm beside the CO₂ value on each card. A unit shown only in the page header disappears when someone shares a cropped screenshot.',
    },
    {
      key: 'room-dashboard-design-room-order',
      issue: 'room-dashboard-design',
      author: 'nora',
      day: -3,
      body: 'Keep rooms in a stable order as readings update. A room can draw attention through its label without jumping between cards while someone is reading.',
    },
    {
      key: 'device-onboarding-design-observed-handoff',
      issue: 'device-onboarding-design',
      author: 'sofia',
      day: -6,
      body: 'In the walkthrough, the participant looked at the device after submitting the Wi-Fi password and missed the web confirmation. The waiting step needs to explain what to watch in both places.',
    },
    {
      key: 'device-onboarding-design-recovery-question',
      issue: 'device-onboarding-design',
      author: 'ben',
      day: -4,
      body: 'For an incorrect password, can we keep the chosen room and return directly to the network step? Repeating the entire flow would make support calls harder.',
    },
    {
      key: 'device-onboarding-design-claim-message',
      issue: 'device-onboarding-design',
      author: 'daniel',
      day: -2,
      body: 'The already-claimed state should offer a support route without identifying the other workspace. I have marked that copy for the prototype review.',
    },
    {
      key: 'device-onboarding-design-review-shortlist',
      issue: 'device-onboarding-design',
      author: 'nora',
      day: -1,
      body: 'The review shortlist is the waiting explanation, password recovery, and the already-claimed message. I will check those three changes before approving the prototype.',
    },
    {
      key: 'alert-copy-duration-context',
      issue: 'alert-copy',
      author: 'ben',
      day: -4,
      body: 'Please include how long the condition has lasted. A manager receiving the message away from the office needs more context than a single high reading.',
    },
    {
      key: 'alert-copy-recovery-wording',
      issue: 'alert-copy',
      author: 'sofia',
      day: -2,
      body: 'I will draft the alert and recovery together so they use the same room name and units. The next step will suggest checking ventilation without making a health claim.',
    },
    {
      key: 'design-tokens-noncolor-cues',
      issue: 'design-tokens',
      author: 'sofia',
      day: -7,
      body: 'The final set pairs attention colors with text labels, and connectivity has its own icon. No room state depends on telling green from amber.',
    },
    {
      key: 'design-tokens-contrast-review',
      issue: 'design-tokens',
      author: 'daniel',
      day: -4,
      body: 'Checked the chart strokes and status labels on the light surfaces used by the app. The token names and contrast notes are ready for the dashboard implementation.',
    },
    {
      key: 'usability-sessions-common-prompt',
      issue: 'usability-sessions',
      author: 'sofia',
      day: -5,
      body: 'I propose starting each session with the same question: which room would you investigate first, and why? I will avoid naming CO₂ until the participant explains their choice.',
    },
    {
      key: 'usability-sessions-recruiting',
      issue: 'usability-sessions',
      author: 'ben',
      day: -3,
      body: 'I will ask each office for a manager who did not help design the pilot. We should hear their interpretation before giving a product tour.',
    },
    {
      key: 'usability-sessions-observation-log',
      issue: 'usability-sessions',
      author: 'nora',
      day: -1,
      body: "Capture the participant's action separately from our proposed fix. That will help us distinguish a confusing label from a missing capability when we prioritize the findings.",
    },
    {
      key: 'empty-state-review-three-cases',
      issue: 'empty-state-review',
      author: 'daniel',
      day: -3,
      body: 'Please prepare separate examples for no device, no first sample, and no readings in the chosen period. The implementation can then offer the right next action for each case.',
    },
    {
      key: 'portfolio-report-design-decision-first',
      issue: 'portfolio-report-design',
      author: 'nora',
      day: -4,
      body: 'Before we sketch a weekly report, I would like to learn whether managers use it to plan room changes or to brief someone else. Those uses need different levels of detail.',
    },
    {
      key: 'web-shell-room-context',
      issue: 'web-shell',
      author: 'daniel',
      day: -7,
      body: 'The office and room now remain visible above the main navigation at narrow widths. Switching offices clears the previous room selection instead of carrying it into the new workspace.',
    },
    {
      key: 'web-shell-keyboard-signoff',
      issue: 'web-shell',
      author: 'sofia',
      day: -4,
      body: 'Checked the primary destinations and account menu with the keyboard. Focus stays visible, and closing the menu returns it to the account button. Ready to close this foundation task.',
    },
    {
      key: 'room-dashboard-delivery-split',
      issue: 'room-dashboard',
      author: 'daniel',
      day: -6,
      body: 'I am building the room cards first and keeping the historical chart in its own subtask. That lets us review freshness behavior before the full page is assembled.',
    },
    {
      key: 'room-dashboard-sample-shape',
      issue: 'room-dashboard',
      author: 'atlas',
      day: -4,
      body: 'The sample set includes a disconnected room, a room awaiting its first reading, and a short gap in an otherwise complete history. These should expose layout assumptions early.',
    },
    {
      key: 'room-dashboard-review-question',
      issue: 'room-dashboard',
      author: 'sofia',
      day: -2,
      body: 'At the page review, I will check that the selected period means the same thing in the cards and chart. A shared heading should make that relationship clear.',
    },
    {
      key: 'room-dashboard-parent-acceptance',
      issue: 'room-dashboard',
      author: 'nora',
      day: -1,
      body: 'Keep the parent open until the cards and history work together on the complete page. Individual subtask approvals will not replace the end-to-end comparison review.',
    },
    {
      key: 'room-cards-freshness-label',
      issue: 'room-cards',
      author: 'daniel',
      day: -5,
      body: 'The first pass shows the measurement time beside each reading. I am checking the transition from a recent sample to stale data without shifting the card height.',
    },
    {
      key: 'room-cards-stale-treatment',
      issue: 'room-cards',
      author: 'sofia',
      day: -4,
      body: 'Keep the last value visible when it becomes stale, but label it as an earlier reading. Replacing it with zero would suggest an actual measurement.',
    },
    {
      key: 'room-cards-width-fixture',
      issue: 'room-cards',
      author: 'atlas',
      day: -4,
      body: 'The layout fixture now includes long room names and values that gain a digit. Both cases need to remain aligned with the timestamp in the narrow card.',
    },
    {
      key: 'history-chart-gap-behavior',
      issue: 'history-chart',
      author: 'sofia',
      day: -4,
      body: 'Please leave a visible break where samples are missing. Joining points across an outage would imply that we know what happened during that period.',
    },
    {
      key: 'history-chart-keyboard-plan',
      issue: 'history-chart',
      author: 'daniel',
      day: -2,
      body: 'I will make the period controls keyboard accessible and provide a text summary of the selected range. The summary will name the units and any missing intervals.',
    },
    {
      key: 'device-setup-ui-expired-code',
      issue: 'device-setup-ui',
      author: 'ben',
      day: -5,
      body: 'The recovery plan should let someone scan a fresh code without re-entering the room they already chose. That is a likely interruption during a busy office installation.',
    },
    {
      key: 'device-setup-ui-completion-condition',
      issue: 'device-setup-ui',
      author: 'daniel',
      day: -3,
      body: 'I will distinguish a claimed device from a device that has sent its first reading. The flow should stay in a waiting state until that reading arrives.',
    },
    {
      key: 'device-setup-ui-waiting-copy',
      issue: 'device-setup-ui',
      author: 'sofia',
      day: -1,
      body: 'I will supply copy for the waiting state and the retry path. The manager should know when to check the device instead of repeatedly submitting the same setup code.',
    },
    {
      key: 'dashboard-regression-fixed-inputs',
      issue: 'dashboard-regression',
      author: 'atlas',
      day: -6,
      body: 'The baseline set uses fixed timestamps as well as fixed readings. Relative freshness labels were otherwise changing between identical captures.',
    },
    {
      key: 'dashboard-regression-state-coverage',
      issue: 'dashboard-regression',
      author: 'daniel',
      day: -5,
      body: 'Please include an empty office and a stale room alongside the loaded dashboard. Those layouts have different text lengths and actions.',
    },
    {
      key: 'dashboard-regression-mobile-check',
      issue: 'dashboard-regression',
      author: 'sofia',
      day: -3,
      body: 'The narrow capture should include the longest room name in the fixture. I want to see whether the timestamp remains readable when the heading wraps.',
    },
    {
      key: 'dashboard-regression-review-pairs',
      issue: 'dashboard-regression',
      author: 'atlas',
      day: -2,
      body: 'The review set now pairs each candidate image with its matching baseline at the same viewport. The stale-room label is the only intended text change in that pair.',
    },
    {
      key: 'dashboard-regression-human-approval',
      issue: 'dashboard-regression',
      author: 'daniel',
      day: -1,
      body: 'I will review the remaining narrow-screen differences before accepting these baselines. Please leave unexplained shifts visible in the report.',
    },
    {
      key: 'notification-settings-threshold-help',
      issue: 'notification-settings',
      author: 'sofia',
      day: -3,
      body: 'I will prepare help text that explains the sustained duration and the recovery threshold together. Showing only a CO₂ number would hide when a manager should expect a message.',
    },
    {
      key: 'dashboard-export-meeting-use',
      issue: 'dashboard-export',
      author: 'ben',
      day: -4,
      body: 'At the pilot check-ins, I will ask whether managers need raw readings or a page they can bring to a workplace meeting. We should choose the format after seeing that use.',
    },
    {
      key: 'org-boundaries-scope-source',
      issue: 'org-boundaries',
      author: 'daniel',
      day: -7,
      body: 'Room and device lookups now use the workspace from authenticated access. Passing a different organization identifier in the request cannot widen that scope.',
    },
    {
      key: 'org-boundaries-review-result',
      issue: 'org-boundaries',
      author: 'nora',
      day: -4,
      body: 'Reviewed the direct-request examples for foreign room and device identifiers. Both refuse access, while the matching workspace examples succeed. This implementation is ready for the independent test review.',
    },
    {
      key: 'ingestion-version-validation',
      issue: 'ingestion',
      author: 'daniel',
      day: -6,
      body: 'The parser now separates an unsupported payload version from malformed fields. I am keeping the device error specific enough to identify which firmware payload needs attention.',
    },
    {
      key: 'ingestion-replay-fixture',
      issue: 'ingestion',
      author: 'atlas',
      day: -5,
      body: 'The replay fixture sends the same sample sequence twice, then appends one new sample. The expected stored set contains the original samples and only that new addition.',
    },
    {
      key: 'ingestion-device-sequence-scope',
      issue: 'ingestion',
      author: 'daniel',
      day: -3,
      body: "I am checking duplicate detection across two devices that use the same sequence values. A replay key must include device identity so one sensor cannot suppress another's reading.",
    },
    {
      key: 'ingestion-support-error',
      issue: 'ingestion',
      author: 'ben',
      day: -2,
      body: 'Please retain the payload version in the diagnostic detail. When a pilot unit cannot report, support will need to distinguish an older firmware version from a temporary connection problem.',
    },
    {
      key: 'ingestion-finish-evidence',
      issue: 'ingestion',
      author: 'nora',
      day: -1,
      body: 'For review, include one accepted payload, one explicit malformed-payload refusal, and the duplicate replay result. Those examples will also anchor the reconnect test.',
    },
    {
      key: 'alerting-transition-demo',
      issue: 'alerting',
      author: 'nora',
      day: -5,
      body: 'Plan the parent review around one complete alert and recovery for the same room. We need to see the rule decision reach the manager with the correct explanation.',
    },
    {
      key: 'alerting-subtask-boundary',
      issue: 'alerting',
      author: 'daniel',
      day: -3,
      body: 'The rules subtask will produce a stable transition identity. Delivery can then retry that transition independently without evaluating the readings again.',
    },
    {
      key: 'alerting-customer-context',
      issue: 'alerting',
      author: 'ben',
      day: -1,
      body: "I will review the end-to-end example from a manager's perspective: room, duration, practical next step, then a clear recovery. Please use one of the fictional pilot room names throughout.",
    },
    {
      key: 'alert-rules-short-spike',
      issue: 'alert-rules',
      author: 'atlas',
      day: -6,
      body: 'I will include a brief threshold crossing that recovers before the configured duration. That series should never produce an alert transition.',
    },
    {
      key: 'alert-rules-recovery-boundary',
      issue: 'alert-rules',
      author: 'daniel',
      day: -4,
      body: 'The recovery threshold should differ from the trigger threshold. I will test values around both boundaries to keep a fluctuating reading from producing repeated messages.',
    },
    {
      key: 'alert-rules-late-sample',
      issue: 'alert-rules',
      author: 'nora',
      day: -2,
      body: 'Please make the late-sample decision explicit in the test notes. We should be able to explain why an old reading does or does not change the current alert state.',
    },
    {
      key: 'alert-rules-sequence-plan',
      issue: 'alert-rules',
      author: 'atlas',
      day: -1,
      body: 'The planned cases cover a sustained rise, brief spike, recovery, and reordered samples. I will record expected transitions beside each series before running the implementation.',
    },
    {
      key: 'alert-delivery-retry-identity',
      issue: 'alert-delivery',
      author: 'daniel',
      day: -4,
      body: 'I will key delivery attempts to the persisted transition identity. A temporary provider failure must reuse that identity when the queue retries.',
    },
    {
      key: 'alert-delivery-support-followup',
      issue: 'alert-delivery',
      author: 'ben',
      day: -2,
      body: 'For a delivery that stays failed, please expose the affected room and attempt time to support. We need enough context to contact the pilot manager without asking them to reproduce the alert.',
    },
    {
      key: 'access-tests-direct-request-scope',
      issue: 'access-tests',
      author: 'daniel',
      day: -6,
      body: 'Include direct room and device requests with identifiers copied from the other synthetic organization. Hiding those records in navigation is only one part of the boundary.',
    },
    {
      key: 'access-tests-control-cases',
      issue: 'access-tests',
      author: 'atlas',
      day: -4,
      body: 'I have paired each foreign request with an authorized request of the same shape. The control must return the expected fixture record before its refusal case is meaningful.',
    },
    {
      key: 'access-tests-refusal-review',
      issue: 'access-tests',
      author: 'nora',
      day: -2,
      body: 'Please distinguish a typed access refusal from a timeout or a missing response in the report. An unavailable service should fail this review, even if it reveals no records.',
    },
    {
      key: 'retention-settings-customer-question',
      issue: 'retention-settings',
      author: 'ben',
      day: -5,
      body: 'The onboarding explanation needs to say how far back managers can compare readings and what happens when older measurements leave that window. I will use it in the pilot briefing.',
    },
    {
      key: 'retention-settings-verify-first',
      issue: 'retention-settings',
      author: 'nora',
      day: -2,
      body: 'I will draft the retention note after Daniel confirms the configured period and deletion behavior. We should not promise a longer history than the beta actually keeps.',
    },
    {
      key: 'public-api-readonly-use-cases',
      issue: 'public-api',
      author: 'ben',
      day: -4,
      body: 'The first discovery questions will focus on reading room conditions into facilities reports. I will record the destination system and decision before we discuss any remote device controls.',
    },
    {
      key: 'beta-checklist-owner-review',
      issue: 'beta-checklist',
      author: 'nora',
      day: -7,
      body: 'Each release requirement now has a named owner and a place for evidence. Rollback readiness and the pilot communication check are part of the same checklist as the product tests.',
    },
    {
      key: 'beta-checklist-support-confirmation',
      issue: 'beta-checklist',
      author: 'ben',
      day: -4,
      body: 'The support handoff and office contact check are included. I have reviewed that section and can use this checklist to prepare the customer briefing.',
    },
    {
      key: 'accessibility-audit-focus-route',
      issue: 'accessibility-audit',
      author: 'atlas',
      day: -6,
      body: 'I am recording the keyboard route from room selection through the chart period controls. The notes include where focus lands after closing each menu.',
    },
    {
      key: 'accessibility-audit-human-review',
      issue: 'accessibility-audit',
      author: 'sofia',
      day: -4,
      body: 'Please flag confusing labels separately from missing keyboard access. I will review whether the text alternative explains the chart, even when every control can receive focus.',
    },
    {
      key: 'accessibility-audit-chart-summary',
      issue: 'accessibility-audit',
      author: 'daniel',
      day: -2,
      body: 'The chart summary should name the selected room, period, and units. I am checking those fields while the audit continues through the setup flow.',
    },
    {
      key: 'accessibility-audit-evidence-format',
      issue: 'accessibility-audit',
      author: 'atlas',
      day: -1,
      body: 'Each finding now includes the starting screen, exact key sequence, expected destination, and observed focus. That should make the remaining human review repeatable.',
    },
    {
      key: 'reconnect-tests-historical-placement',
      issue: 'reconnect-tests',
      author: 'daniel',
      day: -5,
      body: 'Use a captured session with older samples arriving after a newer reading. History should place them at their measurement times without moving the current value backward.',
    },
    {
      key: 'reconnect-tests-duplicate-replay',
      issue: 'reconnect-tests',
      author: 'atlas',
      day: -3,
      body: 'I will replay the disconnected segment twice and compare both the stored sample count and the dashboard history. The second pass should add no duplicate points.',
    },
    {
      key: 'reconnect-tests-release-evidence',
      issue: 'reconnect-tests',
      author: 'nora',
      day: -1,
      body: 'Keep the input session and before-and-after views with the result. The beta decision needs evidence that ingestion and the customer view agree after reconnection.',
    },
    {
      key: 'beta-runbook-current-config',
      issue: 'beta-runbook',
      author: 'atlas',
      day: -6,
      body: 'The draft follows the current deployment configuration and separates preflight checks from the post-release device and login checks. Daniel still needs to verify the operational steps.',
    },
    {
      key: 'beta-runbook-rollback-decision',
      issue: 'beta-runbook',
      author: 'daniel',
      day: -5,
      body: 'Please place the rollback decision before the customer announcement. We need a clear pause if login or ingestion fails the post-release check.',
    },
    {
      key: 'beta-runbook-support-handoff',
      issue: 'beta-runbook',
      author: 'ben',
      day: -3,
      body: 'Add a handoff note with the deployed version and any known limitations. Support should have that information before the pilot contacts are told the beta is ready.',
    },
    {
      key: 'beta-runbook-verification-order',
      issue: 'beta-runbook',
      author: 'atlas',
      day: -2,
      body: 'The verification order now covers login, one device reading, and a test notification before the announcement step. The draft leaves the approval decision with Daniel.',
    },
    {
      key: 'beta-runbook-review-pending',
      issue: 'beta-runbook',
      author: 'nora',
      day: -1,
      body: 'I will check the communication and support handoff after Daniel reviews release and rollback. Keep the runbook in progress until both parts have been walked through.',
    },
    {
      key: 'load-test-realistic-burst',
      issue: 'load-test',
      author: 'daniel',
      day: -4,
      body: 'Model all pilot devices reconnecting together after a network outage, in addition to their normal periodic samples. Please keep those two traffic phases separate in the results.',
    },
    {
      key: 'load-test-recovery-window',
      issue: 'load-test',
      author: 'atlas',
      day: -2,
      body: 'The test plan will continue measuring after the reconnect burst stops. I will report how quickly latency and rejected requests return to their normal range.',
    },
    {
      key: 'beta-release-evidence-gates',
      issue: 'beta-release',
      author: 'nora',
      day: -6,
      body: 'The release review needs the reconnect result and a complete notification example. Reserve time for the review itself after those tasks finish.',
    },
    {
      key: 'beta-release-office-readiness',
      issue: 'beta-release',
      author: 'ben',
      day: -5,
      body: 'I will prepare the three office briefings while verification is pending. The customer announcement can wait until the reviewed build and support notes are confirmed.',
    },
    {
      key: 'beta-release-verification-package',
      issue: 'beta-release',
      author: 'atlas',
      day: -3,
      body: 'I will gather the reconnect and notification evidence with the runbook checks so Daniel can review one release package. Failed checks will stay visible alongside successful ones.',
    },
    {
      key: 'beta-release-version-record',
      issue: 'beta-release',
      author: 'daniel',
      day: -2,
      body: 'At release, I will record the deployed version with the approval and run the login, live-reading, and test-notification checks from the runbook.',
    },
    {
      key: 'beta-release-notes-capability-list',
      issue: 'beta-release-notes',
      author: 'ben',
      day: -5,
      body: 'I will structure the notes around room comparison, setup, and alerts, then list known limitations separately. Each capability needs to be checked against the reviewed beta build.',
    },
    {
      key: 'beta-release-notes-plain-language',
      issue: 'beta-release-notes',
      author: 'sofia',
      day: -3,
      body: 'For missing historical data, explain what the manager will see and what to do next. The notes should use the same state names as the dashboard.',
    },
    {
      key: 'beta-release-notes-feedback-route',
      issue: 'beta-release-notes',
      author: 'nora',
      day: -1,
      body: 'Include the pilot support route and the planned check-in rhythm beside the limitations. Managers should know which problems to report immediately and what we will discuss at the next session.',
    },
    {
      key: 'localization-content-priorities',
      issue: 'localization',
      author: 'ben',
      day: -4,
      body: 'I will ask pilot contacts about interface, alert, and setup-guide language separately. A translated onboarding sheet may be the smallest useful first step for the next cohort.',
    },
    {
      key: 'pilot-sites-discussion-1',
      issue: 'pilot-sites',
      author: 'ben',
      day: -8,
      body: 'Birch Studio, Cedar Works and Fjord House now have a named office contact and a recorded placement constraint.',
    },
    {
      key: 'pilot-sites-discussion-2',
      issue: 'pilot-sites',
      author: 'nora',
      day: -7,
      body: 'The learning goals are agreed: compare occupied rooms, understand ventilation patterns and identify confusing setup steps. These are pilot questions, not promised results.',
    },
    {
      key: 'installation-checklist-discussion-1',
      issue: 'installation-checklist',
      author: 'ben',
      day: -6,
      body: 'The checklist now starts with power, Wi-Fi access and the room name. Device registration comes after those checks so an office contact can prepare before opening the kit.',
    },
    {
      key: 'installation-checklist-discussion-2',
      issue: 'installation-checklist',
      author: 'daniel',
      day: -5,
      body: 'Please include the network requirements before the registration step. A network with a captive portal should be raised with us before installation day.',
    },
    {
      key: 'installation-checklist-discussion-3',
      issue: 'installation-checklist',
      author: 'sofia',
      day: -4,
      body: 'The placement sketch needs a clear example away from a window or air vent. I can use the same illustration in the onboarding guide.',
    },
    {
      key: 'installation-checklist-discussion-4',
      issue: 'installation-checklist',
      author: 'ben',
      day: -3,
      body: 'Both points are in the review draft. The remaining acceptance check is to follow it with an unopened kit and record any assistance needed.',
    },
    {
      key: 'pilot-installations-discussion-1',
      issue: 'pilot-installations',
      author: 'ben',
      day: -6,
      body: 'The three visits are reserved for the week after the pilot batch and Cloud beta are ready. I will confirm travel once both release gates have signed evidence.',
    },
    {
      key: 'pilot-installations-discussion-2',
      issue: 'pilot-installations',
      author: 'daniel',
      day: -5,
      body: 'Allow time during each handover to verify the room name and one fresh reading. A successful device registration alone does not demonstrate the full data path.',
    },
    {
      key: 'pilot-installations-discussion-3',
      issue: 'pilot-installations',
      author: 'nora',
      day: -4,
      body: 'Keep each office handover in its installation subtask. This parent can close when both subtasks include a contact, device allocation and support route.',
    },
    {
      key: 'birch-installation-discussion-1',
      issue: 'birch-installation',
      author: 'ben',
      day: -6,
      body: 'Birch Studio will be our first installation walkthrough. I will time the setup from opening the kit to the first visible room reading.',
    },
    {
      key: 'birch-installation-discussion-2',
      issue: 'birch-installation',
      author: 'sofia',
      day: -5,
      body: 'Please note where the office contact hesitates, even if they recover without help. Those observations will be more useful than a single total setup time.',
    },
    {
      key: 'remaining-installations-discussion-1',
      issue: 'remaining-installations',
      author: 'ben',
      day: -6,
      body: 'Cedar Works needs wall placement; Fjord House prefers a desk location. I will prepare separate allocation sheets so the kits remain easy to identify.',
    },
    {
      key: 'remaining-installations-discussion-2',
      issue: 'remaining-installations',
      author: 'daniel',
      day: -5,
      body: 'Check that each office sees only its own rooms before handing over the dashboard. Include the room labels in the handover record.',
    },
    {
      key: 'remaining-installations-discussion-3',
      issue: 'remaining-installations',
      author: 'ben',
      day: -4,
      body: 'I will keep the appointments independent of Birch while sharing useful observations during the week. Neither site needs to wait for the other installation to finish.',
    },
    {
      key: 'pilot-feedback-discussion-1',
      issue: 'pilot-feedback',
      author: 'nora',
      day: -6,
      body: 'I will collect observations as installations happen. Each note should describe what the office contact tried, what happened and the effect on their work.',
    },
    {
      key: 'pilot-feedback-discussion-2',
      issue: 'pilot-feedback',
      author: 'ben',
      day: -5,
      body: 'The handover form can capture setup problems separately from feature requests. I will also note whether the customer needed help to recover.',
    },
    {
      key: 'pilot-feedback-discussion-3',
      issue: 'pilot-feedback',
      author: 'sofia',
      day: -4,
      body: 'For usability problems, a short account of the confusing step will help us distinguish wording changes from changes to the setup flow.',
    },
    {
      key: 'pilot-feedback-discussion-4',
      issue: 'pilot-feedback',
      author: 'nora',
      day: -3,
      body: 'We will rank the first three improvements by customer impact and assign an owner. The launch review should receive evidence and open questions, not just a list of requests.',
    },
    {
      key: 'positioning-discussion-1',
      issue: 'positioning',
      author: 'ben',
      day: -8,
      body: 'The agreed message is about understanding indoor conditions and choosing a practical next step. I removed the draft claim about measured productivity gains.',
    },
    {
      key: 'positioning-discussion-2',
      issue: 'positioning',
      author: 'sofia',
      day: -7,
      body: 'The product vocabulary is consistent across the sensor, room view and launch outline. The pilot remains clearly described as an opportunity to learn.',
    },
    {
      key: 'photo-shot-list-discussion-1',
      issue: 'photo-shot-list',
      author: 'sofia',
      day: -6,
      body: 'I will list a desk scene, wall placement, the full kit and a sensor beside the room dashboard. Each shot needs both a wide composition and a narrow crop.',
    },
    {
      key: 'photo-shot-list-discussion-2',
      issue: 'photo-shot-list',
      author: 'ben',
      day: -5,
      body: 'Please reserve space for a short headline in the hero crop. The kit image should make the included mounting pieces easy to count.',
    },
    {
      key: 'photo-shot-list-discussion-3',
      issue: 'photo-shot-list',
      author: 'sofia',
      day: -4,
      body: 'Added those crop notes. Final close-ups will use the approved enclosure finish; props and framing can be prepared while that review is still open.',
    },
    {
      key: 'landing-copy-discussion-1',
      issue: 'landing-copy',
      author: 'ben',
      day: -6,
      body: 'The first draft separates what the sensor measures, what the web app shows and what an office agrees to during the pilot. I am checking each claim against the reviewed feature list.',
    },
    {
      key: 'landing-copy-discussion-2',
      issue: 'landing-copy',
      author: 'daniel',
      day: -5,
      body: 'Please describe alerts as sustained changes rather than immediate warnings. The delivery and recovery behavior still needs the beta verification recorded on its tasks.',
    },
    {
      key: 'landing-copy-discussion-3',
      issue: 'landing-copy',
      author: 'ben',
      day: -4,
      body: 'I have softened that section and left a review note for the final alert behavior. The invitation now explains the expected feedback cadence.',
    },
    {
      key: 'landing-copy-discussion-4',
      issue: 'landing-copy',
      author: 'nora',
      day: -4,
      body: 'Make the next step a conversation about pilot fit. Avoid suggesting that joining guarantees a particular workplace outcome.',
    },
    {
      key: 'landing-copy-discussion-5',
      issue: 'landing-copy',
      author: 'ben',
      day: -4,
      body: 'The call to action now asks about the office and its goals. I still need the hardware and Cloud reviewers to approve their respective paragraphs before this leaves drafting.',
    },
    {
      key: 'demo-video-discussion-1',
      issue: 'demo-video',
      author: 'sofia',
      day: -6,
      body: 'The storyboard will follow one room from sensor placement through registration, comparison and an example alert. Captions should carry the story when audio is muted.',
    },
    {
      key: 'demo-video-discussion-2',
      issue: 'demo-video',
      author: 'daniel',
      day: -5,
      body: 'Use an explicit recorded example for the alert sequence. We should not imply that normal room conditions change instantly when a sensor is installed.',
    },
    {
      key: 'demo-video-discussion-3',
      issue: 'demo-video',
      author: 'ben',
      day: -4,
      body: 'I will prepare the voiceover after the shot order is agreed. Please leave the closing frame long enough to read the pilot invitation.',
    },
    {
      key: 'case-study-outline-discussion-1',
      issue: 'case-study-outline',
      author: 'ben',
      day: -6,
      body: 'This stays in the backlog until we have pilot evidence and permission. The interview prompts will ask about the previous process, observed changes and what the customer would still improve.',
    },
    {
      key: 'support-topics-discussion-1',
      issue: 'support-topics',
      author: 'ben',
      day: -8,
      body: 'The support map now separates setup, normal use and recovery. Placement questions route to hardware; room access and alert delivery route to Cloud.',
    },
    {
      key: 'support-topics-discussion-2',
      issue: 'support-topics',
      author: 'daniel',
      day: -7,
      body: 'The escalation owners are recorded, and the intake questions avoid passwords or Wi-Fi credentials. This is ready to inform the support playbook.',
    },
    {
      key: 'onboarding-guide-discussion-1',
      issue: 'onboarding-guide',
      author: 'nora',
      day: -6,
      body: 'Please write the guide for an office contact opening the kit for the first time. Any step that cannot yet be confirmed on a physical device should stay clearly marked for Ben to review.',
    },
    {
      key: 'support-playbook-discussion-1',
      issue: 'support-playbook',
      author: 'ben',
      day: -6,
      body: 'I am starting with a missing-reading decision tree: check the last received timestamp, device power and the room selected in the dashboard before escalating.',
    },
    {
      key: 'support-playbook-discussion-2',
      issue: 'support-playbook',
      author: 'daniel',
      day: -5,
      body: 'Distinguish a device that never registered from one that stopped reporting. Their useful diagnostic details are different, even if both screens show no recent reading.',
    },
    {
      key: 'support-playbook-discussion-3',
      issue: 'support-playbook',
      author: 'atlas',
      day: -4,
      body: 'I can align the checklist with the documented reconnect cases. I will leave expected indicator behavior marked for human verification until the physical walkthrough is complete.',
    },
    {
      key: 'support-playbook-discussion-4',
      issue: 'support-playbook',
      author: 'ben',
      day: -3,
      body: 'The draft now has separate paths for initial setup and lost connectivity. Each escalation asks for a device identifier, approximate time and observed indicator state, without requesting credentials.',
    },
    {
      key: 'support-playbook-discussion-5',
      issue: 'support-playbook',
      author: 'nora',
      day: -2,
      body: 'Please add who approves a replacement kit and how we confirm the old allocation is retired. That handoff needs to be explicit before customer support uses this.',
    },
    {
      key: 'onboarding-rehearsal-discussion-1',
      issue: 'onboarding-rehearsal',
      author: 'ben',
      day: -6,
      body: 'For the rehearsal, Nora will follow only the customer guide with an unopened kit. I will record interventions instead of quietly fixing confusing steps.',
    },
    {
      key: 'onboarding-rehearsal-discussion-2',
      issue: 'onboarding-rehearsal',
      author: 'nora',
      day: -5,
      body: 'Please include a failed Wi-Fi attempt as well as the normal path. I want to check whether the recovery instructions tell me clearly what to do next.',
    },
    {
      key: 'onboarding-rehearsal-discussion-3',
      issue: 'onboarding-rehearsal',
      author: 'sofia',
      day: -4,
      body: 'Capture the wording or illustration at each hesitation. We can then turn the observations into specific guide changes before installation week.',
    },
    {
      key: 'launch-webinar-discussion-1',
      issue: 'launch-webinar',
      author: 'ben',
      day: -6,
      body: 'The session plan will leave time for pilot learning, one room comparison and audience questions. A recorded walkthrough will be ready if the live connection fails.',
    },
    {
      key: 'launch-webinar-discussion-2',
      issue: 'launch-webinar',
      author: 'nora',
      day: -5,
      body: 'Keep the opening claims tied to evidence approved at the launch review. If a pilot finding remains uncertain, present it as an open question rather than a result.',
    },
    {
      key: 'launch-review-discussion-1',
      issue: 'launch-review',
      author: 'nora',
      day: -6,
      body: 'The decision will cover product readiness, support capacity and the highest-impact pilot findings. Please bring open risks with an owner and a proposed next step.',
    },
    {
      key: 'launch-review-discussion-2',
      issue: 'launch-review',
      author: 'daniel',
      day: -5,
      body: 'I will summarize the beta verification and any unresolved reliability concerns. An available build is not sufficient evidence for widening the cohort.',
    },
    {
      key: 'launch-review-discussion-3',
      issue: 'launch-review',
      author: 'ben',
      day: -4,
      body: 'I will bring the installation observations and support effort by topic. That should show where the next cohort would need more help.',
    },
    {
      key: 'launch-review-discussion-4',
      issue: 'launch-review',
      author: 'nora',
      day: -3,
      body: 'The outcome may be approval with conditions or a smaller follow-up pilot. We will record the rationale and which conditions must be met before new invitations.',
    },
  ],
  demo: {
    capacity: {
      person: 'sofia',
      week: 0,
      hours: 24,
      followupIssue: 'landing-page-art',
      followupWeek: 3,
      followupHours: 18,
    },
    overload: {
      person: 'daniel',
      week: 0,
      hours: 37,
    },
    walkthrough: [
      'portfolio',
      'sensor-board',
      'sofia-capacity',
      'room-dashboard-design',
      'onboarding-guide',
    ],
  },
}

/** Anchor is the Monday displayed as "this week" during a new recording. */
export function assertMarketingAnchor(anchor: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(anchor)) {
    throw new Error('Marketing demo anchor must be a real Monday in YYYY-MM-DD format')
  }
  const date = new Date(`${anchor}T00:00:00.000Z`)
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== anchor ||
    date.getUTCDay() !== 1
  ) {
    throw new Error('Marketing demo anchor must be a real Monday in YYYY-MM-DD format')
  }
}

export function marketingDate(anchor: string, dayOffset: number): string {
  assertMarketingAnchor(anchor)
  if (!Number.isSafeInteger(dayOffset))
    throw new Error('Marketing demo date offsets must be safe integers')
  const date = new Date(`${anchor}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + dayOffset)
  if (!Number.isFinite(date.getTime()))
    throw new Error('Marketing demo date is outside the supported range')
  return date.toISOString().slice(0, 10)
}

/* The seeded times of day (UTC). A person's last Team sync is at
 * DEMO_SYNC_TIME; a hand-off to review or a backdated last write is at
 * DEMO_EVENT_TIME, after that day's sample comments (14:00 plus a minute per
 * same-day reply) and the seeded completions (DEMO_DONE_TIME on
 * DEMO_DONE_DAY). */
export const DEMO_SYNC_TIME = '09:10:00.000Z'
export const DEMO_EVENT_TIME = '16:00:00.000Z'
export const DEMO_DONE_DAY = -3
export const DEMO_DONE_TIME = '15:00:00.000Z'

/** The instant `dayOffset` days from the anchor at `time` (UTC). */
export function marketingInstant(anchor: string, dayOffset: number, time: string): string {
  return `${marketingDate(anchor, dayOffset)}T${time}`
}

/** A seeded task's instants (ISO): created, last written, Done, handed to
 * review and status last set. `now` is the seed's own instant. The status
 * was last set at the task's last status change in `history`, else when it
 * reached Done or was handed to review, else at its import. The last write
 * is never before the status was last set. */
export function northstarTaskTimes(
  anchor: string,
  now: string,
  issue: DemoIssue,
  changes: readonly DemoChange[] = history,
) {
  const created = marketingInstant(anchor, -21, '09:00:00.000Z')
  const done =
    issue.status === 'done' ? marketingInstant(anchor, DEMO_DONE_DAY, DEMO_DONE_TIME) : undefined
  const review =
    issue.reviewDay === undefined
      ? undefined
      : marketingInstant(anchor, issue.reviewDay, DEMO_EVENT_TIME)
  const lastMove = changes.filter((c) => c.issue === issue.key && c.kind === 'status').at(-1)
  const status =
    (lastMove && marketingInstant(anchor, lastMove.day, lastMove.time)) ?? done ?? review ?? created
  const touched =
    issue.touchedDay === undefined
      ? now
      : marketingInstant(anchor, issue.touchedDay, DEMO_EVENT_TIME)
  // biome-ignore lint/complexity/useMathMinMax: the instants are ISO strings, which Math.max turns into NaN
  return { created, updated: touched > status ? touched : status, done, review, status }
}

export function marketingWeek(anchor: string, weekOffset: number): string {
  if (!Number.isSafeInteger(weekOffset))
    throw new Error('Marketing demo week offsets must be safe integers')
  return marketingDate(anchor, weekOffset * 7)
}

/** Application UUID v8 derived from a SHA-256 namespace/key pair. The anchor
 * and dataset version deliberately do not participate: refreshes retain IDs. */
export async function marketingId(namespace: string, key: string): Promise<string> {
  if (!namespace.trim() || !key.trim())
    throw new Error('Marketing demo identifiers require a namespace and key')
  const hash = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(JSON.stringify(['qivo-marketing-demo', namespace, key])),
    ),
  )
  hash[6] = (hash[6] & 0x0f) | 0x80
  hash[8] = (hash[8] & 0x3f) | 0x80
  const hex = Array.from(hash.slice(0, 16), (value) => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
