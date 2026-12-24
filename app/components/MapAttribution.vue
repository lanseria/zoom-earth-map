<script setup lang="ts">
import { SATELLITES } from '~/constants/map'

const timelineStore = useTimelineStore()

/** 当前启用且有数据的卫星数据来源，与 zoom.earth 底部归属文案一致 */
const attributionText = computed(() => {
  const sources = SATELLITES
    .filter(sat => timelineStore.showSatelliteCloud
      && timelineStore.satelliteVisibility[sat.id] !== false
      && (timelineStore.satelliteTimestamps[sat.id]?.length ?? 0) > 0)
    .map(sat => sat.attribution)
  return [...new Set(sources)].join(', ')
})
</script>

<template>
  <div class="text-[11px] text-white/65 px-2 py-1 rounded bg-dark-900/45 pointer-events-auto bottom-4 left-4 absolute backdrop-blur-sm">
    <span>© Zoom Earth</span>
    <span v-if="attributionText">, {{ attributionText }}</span>
  </div>
</template>
