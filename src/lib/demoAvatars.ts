import type { Doc } from '../../convex/_generated/dataModel'
import { SAMPLE_AGENT_PORTRAIT } from '../../convex/lib/agentPortraits'
import aisha from '../../scripts/demo/assets/aisha.jpg'
import ben from '../../scripts/demo/assets/ben.jpg'
import daniel from '../../scripts/demo/assets/daniel.jpg'
import emil from '../../scripts/demo/assets/emil.jpg'
import ingrid from '../../scripts/demo/assets/ingrid.jpg'
import leo from '../../scripts/demo/assets/leo.jpg'
import nora from '../../scripts/demo/assets/nora.jpg'
import sofia from '../../scripts/demo/assets/sofia.jpg'
import { portraitUrl } from './agentPortraits'

type SampleAvatar = NonNullable<Doc<'profiles'>['sample_avatar']>
const portraits: Record<SampleAvatar, string> = {
  aisha,
  atlas: portraitUrl(SAMPLE_AGENT_PORTRAIT),
  ben,
  daniel,
  emil,
  ingrid,
  leo,
  nora,
  sofia,
}

// Bundled fictional assets are public application files, never shared private
// storage IDs. Replacing one profile's upload cannot delete another portrait.
export function sampleAvatarUrl(key: SampleAvatar | undefined): string | null {
  return key && Object.hasOwn(portraits, key) ? portraits[key] : null
}
