<script setup lang="ts">
import { useTimelineStore } from '~/composables/timeline'
import { SATELLITES } from '~/constants/map'

const timelineStore = useTimelineStore()
const isPanelOpen = ref(false)

function formatTime(ts: number | null) {
  if (!ts)
    return '--:--'
  return new Date(ts * 1000).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(timelineStore.timeZoneMode === 'utc' ? { timeZone: 'UTC' } : {}),
  })
}

const satelliteRows = computed(() => {
  const selected = timelineStore.selectedTimestamp
  return SATELLITES.map((sat) => {
    const list = timelineStore.satelliteTimestamps[sat.id] || []
    const latest = timelineStore.getSatelliteLatestTimestamp(sat.id)
    const matched = selected ? timelineStore.getSatelliteTimestampAt(sat.id, selected) : null
    let statusText = '暂无数据'
    if (list.length > 0) {
      statusText = matched
        ? `当前帧 ${formatTime(matched)}`
        : `当前时刻无数据 · 最新 ${formatTime(latest)}`
    }
    return {
      sat,
      hasData: list.length > 0,
      matched,
      statusText,
    }
  })
})
</script>

<template>
  <div class="pointer-events-auto right-4 top-16 absolute">
    <!-- 卫星云图触发按钮 -->
    <button
      class="icon-btn rounded-full bg-dark-800/70 flex h-10 w-10 items-center justify-center backdrop-blur-sm !text-2xl"
      title="卫星云图"
      @click="isPanelOpen = !isPanelOpen"
    >
      <div :class="isPanelOpen ? 'i-carbon-close' : 'i-carbon-satellite'" />
    </button>

    <!-- 卫星云图面板 -->
    <Transition
      enter-from-class="opacity-0 translate-x-4"
      enter-to-class="opacity-100 translate-x-0"
      leave-active-class="transition-all duration-200 ease-in"
      leave-from-class="opacity-100 translate-x-0"
      leave-to-class="opacity-0 translate-x-4"
      enter-active-class="transition-all duration-200 ease-out"
    >
      <div
        v-if="isPanelOpen"
        class="text-white p-4 rounded-lg bg-dark-800/80 w-72 shadow-lg right-12 top-0 absolute backdrop-blur-sm"
      >
        <div class="space-y-4">
          <div>
            <h3 class="text-lg font-semibold mb-2 pb-1 border-b border-gray-500/50">
              卫星云图
            </h3>
            <!-- 总开关 -->
            <div class="flex items-center justify-between">
              <label class="text-sm">显示卫星云图</label>
              <button
                class="p-1 rounded-full h-6 w-12 transition-colors duration-300"
                :class="timelineStore.showSatelliteCloud ? 'bg-sky-600' : 'bg-gray-600'"
                @click="timelineStore.showSatelliteCloud = !timelineStore.showSatelliteCloud"
              >
                <span
                  class="rounded-full bg-white h-4 w-4 block shadow transform transition-transform duration-300"
                  :class="{ 'translate-x-6': timelineStore.showSatelliteCloud }"
                />
              </button>
            </div>
            <!-- 各卫星开关与当前可用帧信息 -->
            <div
              v-for="row in satelliteRows"
              :key="row.sat.id"
              class="mt-3 flex flex-col gap-1"
              :class="{ 'opacity-60': !row.hasData }"
            >
              <div class="flex items-center justify-between">
                <label class="text-sm">{{ row.sat.name }}</label>
                <button
                  class="p-1 rounded-full h-6 w-12 transition-colors duration-300"
                  :class="timelineStore.satelliteVisibility[row.sat.id] ? 'bg-sky-600' : 'bg-gray-600'"
                  @click="timelineStore.satelliteVisibility[row.sat.id] = !timelineStore.satelliteVisibility[row.sat.id]"
                >
                  <span
                    class="rounded-full bg-white h-4 w-4 block shadow transform transition-transform duration-300"
                    :class="{ 'translate-x-6': timelineStore.satelliteVisibility[row.sat.id] }"
                  />
                </button>
              </div>
              <div class="text-[11px] text-gray-400 leading-tight flex gap-1 items-center">
                <span>{{ row.statusText }}</span>
                <span class="text-gray-500">· {{ row.sat.attribution }}</span>
              </div>
            </div>
            <p class="text-[11px] text-gray-400 leading-snug mt-4">
              与 zoom.earth 一致：各卫星按自身时间戳就近匹配（容差 4 小时），相邻卫星重叠带交叉羽化。
            </p>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>
