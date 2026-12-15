import { computed } from '@preact/signals'

import { cachedRoomId, localGlobalRules, localRoomRules, remoteKeywords, remoteRulesEnabled } from './store'

/** Active replacement map; priority: remote global < remote room < local global < local room. */
const replacementMap = computed(() => {
  const map = new Map<string, string>()
  const rid = cachedRoomId.value
  const remote = remoteRulesEnabled.value ? remoteKeywords.value : null
  if (remote) {
    const remoteRoom = rid !== null ? remote.rooms?.find(r => String(r.room) === String(rid)) : undefined
    for (const keywords of [remote.global?.keywords, remoteRoom?.keywords]) {
      for (const [from, to] of Object.entries(keywords ?? {})) {
        if (from) map.set(from, to)
      }
    }
  }
  const localRules = [...localGlobalRules.value, ...(rid !== null ? (localRoomRules.value[String(rid)] ?? []) : [])]
  for (const { from, to } of localRules) {
    if (from) map.set(from, to ?? '')
  }
  return map
})

/** Apply all active replacement rules to `text` (pure and safe for Preact render). */
export function applyReplacements(text: string): string {
  let result = text
  for (const [from, to] of replacementMap.value) result = result.split(from).join(to)
  return result
}
