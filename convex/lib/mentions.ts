/* The mentions in a task description or comment, for the server's
 * notifications (model/messages.ts), its mention limit and the app's
 * save-time check. They are the mention nodes of the app's own parse
 * (lib/md.ts), so a text notifies exactly the people the app shows as
 * mentioned. A separate reading, such as a regular expression, disagrees
 * with the parser on code spans, fences and escapes. lib/md.ts imports
 * only lib/limits.ts, so the app can import this module too. */

import { LIMITS } from './limits'
import { type MdInline, parseMd } from './md'

/** The distinct uuids `text` mentions, lowercase, in order, at most `max`
 * of them. */
export function mentionIds(text: string, max = Infinity): string[] {
  const seen = new Set<string>()
  const walk = (nodes: readonly MdInline[]) => {
    for (const node of nodes) {
      if (seen.size >= max) return
      if (node.t === 'mention') seen.add(node.id)
      else if ('children' in node) walk(node.children)
    }
  }
  for (const block of parseMd(text)) {
    if ('children' in block) walk(block.children)
    else if ('items' in block) for (const item of block.items) walk(item)
  }
  return [...seen]
}

/** Whether `text` mentions more distinct people than LIMITS.mentions
 * allows. A text that does is refused with LIMITS.mentions.refusal, so a
 * comment or description reads at most that many profiles to resolve its
 * mentions. */
export const tooManyMentions = (text: string): boolean =>
  mentionIds(text, LIMITS.mentions.max + 1).length > LIMITS.mentions.max
