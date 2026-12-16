import type { Doc } from '../_generated/dataModel'

type Profile = Doc<'profiles'>
type Actor = { name: string | null; owner: Pick<Profile, 'id' | 'name'> | null }

export function actorNames(orgId: string, read: (id: string) => Promise<Profile | null>) {
  const profiles = new Map<string, Promise<Profile | null>>()
  const profile = (id: string) => {
    let found = profiles.get(id)
    if (found === undefined) {
      found = read(id).then((row) => (row?.org_id === orgId ? row : null))
      profiles.set(id, found)
    }
    return found
  }
  return async (id: string | undefined): Promise<Actor> => {
    const actor = id === undefined ? null : await profile(id)
    const owner =
      actor?.kind === 'agent' && actor.personal_owner_id !== undefined
        ? await profile(actor.personal_owner_id)
        : null
    return {
      name: actor?.name ?? null,
      owner: owner?.kind === 'person' ? owner : null,
    }
  }
}

export function actorLabel({ name, owner }: Actor) {
  return owner && name !== null ? `${name} (${owner.name}’s agent)` : name
}

export function inboxSender(actor: Actor) {
  return {
    actor_name: actorLabel(actor),
    ...(actor.owner && { personal_agent: true as const }),
  }
}
