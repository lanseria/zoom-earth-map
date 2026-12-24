// app/composables/timeline.ts

import type MapViewer from '~/components/MapViewer.vue'
import type { BaseMapType } from '~/constants/map'
import { acceptHMRUpdate, defineStore } from 'pinia'
import { MAP_STYLE_OPTIONS, SATELLITE_MAX_TIME_DIFF_SEC, SATELLITES } from '~/constants/map'
import { isImportedSource } from '~/utils/stormImport'

// --- 类型定义 ---
// --- 地图投影类型 ---
export type MapProjection = 'mercator' | 'globe'

export type AnimationSpeed = 'slow' | 'medium' | 'fast'
export type AnimationDuration = 3 | 6 | 12 | 24
export type AnimationStyle = 'fast' | 'smooth'
export type TimelineControlStyle = 'classic' | 'ruler'
export type TimeZoneMode = 'local' | 'utc'

export interface ChromaticSkyResource { date: string, event: string }

// --- 大气图层类型 ---
// 温度/湿度变量 token
export type TempVariable = 'temp' | 'rh'
// 云量类型 token：总/低/中/高 云量
export type CloudType = 'tcdc' | 'lcdc' | 'mcdc' | 'hcdc'
// 云量/能见度变量 token
export type CloudVariable = 'cloud' | 'vis'

// --- 台风相关类型 ---
export type StormCode = 'D' | 'S' | '1' | '2' | '3' | '4' | '5' | 'ST' | string

export interface StormActiveItem {
  id: string
  kind: 'storm' | 'disturbance'
  watched: boolean
  sources: string[]
  cma_tfid: string | null
}

export interface StormTrackPoint {
  date: string
  lng: number
  lat: number
  wind: number
  pressure: number
  code: StormCode
  description: string
  source?: string
  first_seen?: string
}

export interface StormForecastBatch {
  source: string
  issued_at: string
  points: StormTrackPoint[]
}

export interface StormTrack {
  id: string
  info: {
    name: string
    title: string
    type: string
    active: boolean
    season: string
    agencies: string
    cma_tfid: string | null
  }
  last_updated: string
  track_history: StormTrackPoint[]
  forecasts: StormForecastBatch[]
}

const WIND_LEVEL = '850hPa'
const TEMP_LEVEL = '850hPa'
const DEFAULT_TEMP_VARIABLE: TempVariable = 'temp'
const DEFAULT_CLOUD_TYPE: CloudType = 'tcdc'
const DEFAULT_CLOUD_VARIABLE: CloudVariable = 'cloud'

/**
 * 从升序时间戳数组中找出最接近 target 的那个。
 * 纯函数，无副作用，便于单独测试。
 */
export function findClosestTimestamp(timestamps: number[], target: number): number {
  if (timestamps.length === 0)
    return target
  let closest = timestamps[0]!
  let minDiff = Infinity
  for (const t of timestamps) {
    const diff = Math.abs(t - target)
    if (diff < minDiff) {
      minDiff = diff
      closest = t
    }
  }
  return closest
}

export const useTimelineStore = defineStore('timeline', () => {
  // --- STATE ---
  const timestamps = ref<number[]>([])
  /** 每颗卫星各自可用的时间戳列表（来自 GIS 服务器 timestamps.json） */
  const satelliteTimestamps = ref<Record<string, number[]>>({})
  /** 每颗卫星实际可用最大瓦片 zoom（优先读取 downloader 写入的 meta.json，否则探测） */
  const satelliteMaxZoom = ref<Record<string, number>>({})
  const currentTimestampIndex = ref(0)
  const isPlaying = ref(false)
  const animationSpeed = useLocalStorage<AnimationSpeed>('ze-animation-speed', 'medium') // 动画速度
  const animationDuration = useLocalStorage<AnimationDuration>('ze-animation-duration', 3) // 动画回溯时长 (小时)，默认 3h 与 zoom.earth 一致
  const loopPlayback = useLocalStorage<boolean>('ze-loop-playback', true) // 是否循环播放
  const animationStyle = useLocalStorage<AnimationStyle>('ze-animation-style', 'fast') // 动画风格
  const controlStyle = useLocalStorage<TimelineControlStyle>('ze-control-style', 'classic') // 时间轴控制样式
  const timeZoneMode = useLocalStorage<TimeZoneMode>('ze-time-zone', 'local') // 时间显示时区：本地 / UTC
  // --- 地图投影状态，默认为平面 ---
  const mapProjection = useLocalStorage<MapProjection>('ze-map-projection', 'mercator')
  const activeBaseMap = useLocalStorage<BaseMapType>('ze-active-base-map', MAP_STYLE_OPTIONS[0]!.id)
  const showBoundaries = useLocalStorage<boolean>('ze-show-boundaries', true)
  const showCities = useLocalStorage<boolean>('ze-show-cities', true)
  const showTileGrid = useLocalStorage<boolean>('ze-show-tile-grid', false)
  const showTerminator = useLocalStorage<boolean>('ze-show-terminator', true)
  // --- 卫星云图图层可见性 ---
  const showSatelliteCloud = useLocalStorage<boolean>('ze-show-satellite-cloud', true)
  const satelliteVisibility = useLocalStorage<Record<string, boolean>>('ze-satellite-visibility', () => {
    const map: Record<string, boolean> = {}
    for (const sat of SATELLITES)
      map[sat.id] = true
    return map
  })
  // --- 火烧云图层 ---
  const chromaticSkyManifest = ref<ChromaticSkyResource[]>([])
  const chromaticSkySelection = ref<ChromaticSkyResource | null>(null)
  const showChromaticSky = useLocalStorage<boolean>('ze-show-chromatic-sky', true)
  // --- 风力图层 ---
  const showWind = useLocalStorage<boolean>('ze-show-wind', false)
  const windTimestamps = ref<number[]>([])
  const selectedWindTimestamp = ref<number | null>(null)
  const windCurrentZoom = ref(5)
  const windOptions = useLocalStorage<{
    colorBySpeed: boolean
    zoomParams: Record<number, { velocityScale: number, fadeOpacity: number, particleCount: number }>
  }>('ze-wind-options', () => ({
    colorBySpeed: false,
    zoomParams: {},
  }))
  // --- 温度图层 ---
  const showTemp = useLocalStorage<boolean>('ze-show-temp', false)
  const tempTimestamps = ref<number[]>([])
  const selectedTempTimestamp = ref<number | null>(null)
  const tempVariable = useLocalStorage<TempVariable>('ze-temp-variable', DEFAULT_TEMP_VARIABLE)
  const tempOpacity = useLocalStorage<number>('ze-temp-opacity', 0.6)
  // --- 云量图层 ---
  const showCloud = useLocalStorage<boolean>('ze-show-cloud', false)
  const cloudTimestamps = ref<number[]>([])
  const selectedCloudTimestamp = ref<number | null>(null)
  const cloudType = useLocalStorage<CloudType>('ze-cloud-type', DEFAULT_CLOUD_TYPE)
  const cloudVariable = useLocalStorage<CloudVariable>('ze-cloud-variable', DEFAULT_CLOUD_VARIABLE)
  const cloudOpacity = useLocalStorage<number>('ze-cloud-opacity', 0.7)
  // --- 台风图层 ---
  const showTyphoon = useLocalStorage<boolean>('ze-show-typhoon', true)
  const activeStorms = ref<StormActiveItem[]>([])
  const stormTracks = ref<Record<string, StormTrack>>({})
  const stormTracksLoading = ref(false)
  const stormTracksFetchedAt = ref<number | null>(null)
  const stormVisibility = useLocalStorage<Record<string, boolean>>('ze-storm-visibility', {})
  // 预测机构开关，默认仅 zoom-earth 开启
  const stormForecastSources = useLocalStorage<Record<string, boolean>>(
    'ze-storm-forecast-sources',
    () => ({ 'zoom-earth': true }),
  )
  // 第三方导入的预测路径（按台风 id 分组），持久化到 localStorage
  const importedForecasts = useLocalStorage<Record<string, StormForecastBatch[]>>('ze-imported-storm-forecasts', {})

  const isPreloading = ref(false)
  const mapViewerInstance = ref<InstanceType<typeof MapViewer> | null>(null)
  const statusMessage = ref('正在加载时间戳...')

  let playRaf: number | null = null
  let playHoldTimeout: ReturnType<typeof setTimeout> | null = null
  let playStartMs = 0
  let playEndMs = 0
  let playTimeMs = 0
  let playLastFrameTs = 0

  // --- GETTERS (COMPUTED) ---
  const selectedTimestamp = computed(() => {
    if (timestamps.value.length > 0)
      return timestamps.value[currentTimestampIndex.value]
    return null
  })

  const timeZoneOption = computed<Intl.DateTimeFormatOptions>(() =>
    timeZoneMode.value === 'utc' ? { timeZone: 'UTC' } : {},
  )

  const formattedDate = computed(() => {
    if (!selectedTimestamp.value)
      return '----/--/--'
    return new Date(selectedTimestamp.value * 1000).toLocaleDateString('zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      ...timeZoneOption.value,
    })
  })

  const formattedTime = computed(() => {
    if (!selectedTimestamp.value)
      return '--:--'
    return new Date(selectedTimestamp.value * 1000).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      ...timeZoneOption.value,
    })
  })

  const timeZoneLabel = computed(() => timeZoneMode.value === 'utc' ? 'UTC' : '本地')

  const isFirstTimestamp = computed(() => currentTimestampIndex.value === 0)
  const isLastTimestamp = computed(() => currentTimestampIndex.value === timestamps.value.length - 1)

  /** 按当前时区模式计算某时间戳所在自然日的起点（秒） */
  function dayStartSeconds(ts: number): number {
    const d = new Date(ts * 1000)
    if (timeZoneMode.value === 'utc')
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000
    return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000)
  }

  function shiftDay(ts: number, deltaDays: number): number {
    const d = new Date(ts * 1000)
    if (timeZoneMode.value === 'utc')
      d.setUTCDate(d.getUTCDate() + deltaDays)
    else
      d.setDate(d.getDate() + deltaDays)
    return Math.floor(d.getTime() / 1000)
  }

  /** 检查是否存在比当前日期更晚的时间戳 */
  const hasNextDay = computed(() => {
    if (!selectedTimestamp.value || isLastTimestamp.value)
      return false
    const currentDay = dayStartSeconds(selectedTimestamp.value)
    return timestamps.value.some(ts => dayStartSeconds(ts) > currentDay)
  })

  /** 检查是否存在比当前日期更早的时间戳 */
  const hasPrevDay = computed(() => {
    if (!selectedTimestamp.value || isFirstTimestamp.value)
      return false
    const currentDay = dayStartSeconds(selectedTimestamp.value)
    return timestamps.value.some(ts => dayStartSeconds(ts) < currentDay)
  })

  // --- ACTIONS ---
  /** 探测某颗卫星在服务器上实际可用的最大瓦片 zoom（用于兼容旧数据/自定义下载配置） */
  async function detectAvailableMaxZoom(satMaxZoom: number, satId: string, bounds: [number, number, number, number], latestTs: number, baseUrl: string): Promise<number> {
    const minLon = Math.max(bounds[0], -180)
    const maxLon = Math.min(bounds[2], 180)
    const midLon = (minLon + maxLon) / 2
    const lat = 10
    const latRad = lat * Math.PI / 180
    for (let z = satMaxZoom; z >= 3; z--) {
      const n = 2 ** z
      const col = Math.min(n - 1, Math.max(0, Math.floor((midLon + 180) / 360 * n)))
      const row = Math.min(n - 1, Math.max(0, Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n)))
      try {
        const res = await fetch(`${baseUrl}/zoom-earth-tiles/${satId}/${z}/${row}/${col}/${latestTs}.jpg`, { method: 'HEAD' })
        const contentType = res.headers.get('content-type') || ''
        const contentLength = Number(res.headers.get('content-length') || 0)
        // 服务器对缺失瓦片也可能返回 200 + 小尺寸占位 PNG，需同时校验类型与大小
        if (res.ok && contentType.includes('jpeg') && contentLength > 400)
          return z
      }
      catch {
        // 继续尝试更低 zoom
      }
    }
    return 3
  }

  async function fetchTimestamps() {
    const runtimeConfig = useRuntimeConfig()
    const gisServerUrl = (runtimeConfig.public.gisServerUrl as string) || ''

    try {
      // 每颗卫星独立获取时间戳与 meta.json（互不影响）
      const entries = await Promise.all(SATELLITES.map(async (sat) => {
        const [tsResult, metaResult] = await Promise.allSettled([
          $fetch<number[]>(`${gisServerUrl}/zoom-earth-tiles/${sat.id}/timestamps.json`),
          $fetch<{ max_zoom?: number | null }>(`${gisServerUrl}/zoom-earth-tiles/${sat.id}/meta.json`),
        ])
        let list: number[] = []
        if (tsResult.status === 'fulfilled' && Array.isArray(tsResult.value))
          list = Array.from(new Set(tsResult.value.filter(v => Number.isFinite(v)))).sort((a, b) => a - b)
        let maxZoom = sat.maxZoom
        if (metaResult.status === 'fulfilled' && metaResult.value && typeof metaResult.value.max_zoom === 'number' && metaResult.value.max_zoom > 0) {
          maxZoom = Math.max(3, Math.min(sat.maxZoom, metaResult.value.max_zoom))
        }
        else if (list.length > 0) {
          maxZoom = await detectAvailableMaxZoom(sat.maxZoom, sat.id, sat.bounds, list[list.length - 1]!, gisServerUrl)
        }
        return { id: sat.id, list, maxZoom }
      }))

      const tsMap: Record<string, number[]> = {}
      const maxZoomMap: Record<string, number> = {}
      const union = new Set<number>()
      for (const entry of entries) {
        tsMap[entry.id] = entry.list
        maxZoomMap[entry.id] = entry.maxZoom
        for (const ts of entry.list)
          union.add(ts)
      }
      satelliteTimestamps.value = tsMap
      satelliteMaxZoom.value = maxZoomMap
      timestamps.value = Array.from(union).sort((a, b) => a - b)

      if (timestamps.value.length > 0) {
        currentTimestampIndex.value = timestamps.value.length - 1
        statusMessage.value = ''
      }
      else {
        statusMessage.value = '未找到任何有效的时间戳。'
      }
    }
    catch (error: any) {
      console.error(error)
      statusMessage.value = `加载失败：${error.message}。请确保 GIS 服务器正在运行并且允许跨域。`
    }
  }

  /** 某颗卫星在给定时间下应使用的最近时间戳；超出 4 小时容差或卫星无数据时返回 null */
  function getSatelliteTimestampAt(satId: string, targetTs: number): number | null {
    const list = satelliteTimestamps.value[satId]
    if (!list || list.length === 0)
      return null
    let lo = 0
    let hi = list.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (list[mid]! < targetTs)
        lo = mid + 1
      else
        hi = mid
    }
    let best = list[lo]!
    let minDiff = Math.abs(best - targetTs)
    if (lo > 0) {
      const prev = list[lo - 1]!
      const diff = Math.abs(prev - targetTs)
      if (diff < minDiff) {
        minDiff = diff
        best = prev
      }
    }
    return minDiff > SATELLITE_MAX_TIME_DIFF_SEC ? null : best
  }

  function getSatelliteLatestTimestamp(satId: string): number | null {
    const list = satelliteTimestamps.value[satId]
    return list && list.length > 0 ? list[list.length - 1]! : null
  }

  async function fetchChromaticSkyManifest() {
    const runtimeConfig = useRuntimeConfig()
    const baseUrl = runtimeConfig.public.gisServerUrl as string
    try {
      const response = await $fetch<{ resources: ChromaticSkyResource[] }>(`${baseUrl}/chroma-sky-tiles/tiles_manifest.json`)
      chromaticSkyManifest.value = response.resources ?? []
    }
    catch (e) {
      console.error('加载火烧云清单失败:', e)
    }
  }

  function setChromaticSkySelection(resource: ChromaticSkyResource | null) {
    chromaticSkySelection.value = resource
  }

  // --- manifest 清单拉取：风力 / 温度 / 云量 共用同一套逻辑 ---
  // 通用工厂：封装 inflight 去重、排序、对齐选中时间戳、错误处理，三者仅 URL 构造与目标 ref 不同。
  function createManifestFetcher(opts: {
    /** 相对于 gisServerUrl 的 manifest 路径（不含前缀），按需读取当前变量 */
    relativeUrl: () => string
    /** 存放拉取到的时间戳列表 */
    timestampsRef: Ref<number[]>
    /** 当前选中的时间戳 */
    selectedRef: Ref<number | null>
    /** 错误日志文案 */
    errorLabel: string
  }) {
    let inflight: Promise<void> | null = null

    async function fetch(baseUrl?: string) {
      if (inflight)
        return inflight
      inflight = (async () => {
        const url = (baseUrl ?? useRuntimeConfig().public.gisServerUrl as string) || ''
        try {
          const response = await $fetch<{ timestamps: number[] }>(`${url}/atmos-tiles/${opts.relativeUrl()}/tiles_manifest.json`)
          const ts = response.timestamps ?? []
          if (ts.length > 0) {
            const sorted = [...ts].sort((a, b) => a - b)
            opts.timestampsRef.value = sorted
            // 当前选中不在列表中时，对齐到最接近主时间轴的那一个
            if (!sorted.includes(opts.selectedRef.value ?? 0)) {
              const target = selectedTimestamp.value ?? sorted.at(-1)!
              opts.selectedRef.value = findClosestTimestamp(sorted, target)
            }
          }
        }
        catch (e) {
          console.error(`${opts.errorLabel}:`, e)
        }
        finally {
          inflight = null
        }
      })()
      return inflight
    }

    function reset() {
      opts.timestampsRef.value = []
      opts.selectedRef.value = null
      inflight = null
    }

    return { fetch, reset, _inflight: () => inflight }
  }

  // --- 风力图层 Actions ---
  const windManifest = createManifestFetcher({
    relativeUrl: () => `wind/${WIND_LEVEL}`,
    timestampsRef: windTimestamps,
    selectedRef: selectedWindTimestamp,
    errorLabel: '加载风力清单失败',
  })

  // --- 温度图层 Actions ---
  const tempManifest = createManifestFetcher({
    relativeUrl: () => `${tempVariable.value}/${TEMP_LEVEL}`,
    timestampsRef: tempTimestamps,
    selectedRef: selectedTempTimestamp,
    errorLabel: '加载温度清单失败',
  })

  // --- 云量图层 Actions ---
  const cloudManifest = createManifestFetcher({
    relativeUrl: () => cloudVariable.value === 'vis' ? 'vis/surface' : `${cloudType.value}/atmos`,
    timestampsRef: cloudTimestamps,
    selectedRef: selectedCloudTimestamp,
    errorLabel: '加载云量清单失败',
  })

  // --- 台风图层 Actions ---
  async function fetchActiveStorms() {
    const base = useRuntimeConfig().public.gisServerUrl as string
    if (!base)
      return
    stormTracksLoading.value = true
    try {
      const data = await $fetch<{ fetched_at: string, storms: StormActiveItem[] }>(`${base}/storm/storms_active.json`)
      activeStorms.value = data.storms ?? []
      // 默认对每个 storm 开启可见
      for (const s of activeStorms.value) {
        if (stormVisibility.value[s.id] === undefined)
          stormVisibility.value[s.id] = true
      }
      // 并发拉每个 track（只拉已关注的 storm，扰动不拉）
      await Promise.all(
        activeStorms.value
          .filter(s => s.kind === 'storm' && s.watched)
          .map(async (s) => {
            if (stormTracks.value[s.id])
              return
            try {
              const t = await $fetch<StormTrack>(`${base}/storm/tracks/${s.id}.json`)
              // 合并第三方导入的预测路径（持久化在 localStorage）
              const imported = importedForecasts.value[s.id]
              if (imported && imported.length > 0)
                t.forecasts = [...t.forecasts, ...imported]
              stormTracks.value[s.id] = t
            }
            catch (e) {
              console.error(`加载台风 ${s.id} 路径失败:`, e)
            }
          }),
      )
      stormTracksFetchedAt.value = Date.now()
    }
    finally {
      stormTracksLoading.value = false
    }
  }

  function refreshStormTracks() {
    stormTracks.value = {}
    stormTracksFetchedAt.value = null
    return fetchActiveStorms()
  }

  /**
   * 重建指定台风 track.forecasts 的导入部分，使其与 importedForecasts 完全一致。
   * 以 importedForecasts 为唯一数据源：剔除 track.forecasts 中所有「第三方导入」批次
   * （通过 IMPORT_SOURCE_PREFIX 前缀识别，避免残留被删除/替换的旧批次），
   * 再把最新的导入列表重新追加。
   */
  function syncImportedToTrack(stormId: string) {
    const track = stormTracks.value[stormId]
    if (!track)
      return
    // 剔除所有导入来源的批次（含已被删除但仍残留在 track.forecasts 的旧对象）
    const kept = track.forecasts.filter(f => !isImportedSource(f.source))
    track.forecasts = [...kept, ...(importedForecasts.value[stormId] ?? [])]
  }

  /**
   * 导入一条第三方预测批次到指定台风（附加模式）。
   * 不同模型（source）的批次全部累积共存，可在面板中逐条删除。
   */
  function importStormForecast(stormId: string, batch: StormForecastBatch) {
    const list = importedForecasts.value[stormId] ?? []
    importedForecasts.value[stormId] = [...list, batch]
    syncImportedToTrack(stormId)
  }

  /** 删除指定台风的第 index 条导入预测 */
  function removeImportedForecast(stormId: string, index: number) {
    const list = importedForecasts.value[stormId]
    if (!list || index < 0 || index >= list.length)
      return
    importedForecasts.value[stormId] = list.filter((_, i) => i !== index)
    syncImportedToTrack(stormId)
  }

  /** 清空指定台风的所有第三方导入预测 */
  function clearImportedForecasts(stormId: string) {
    importedForecasts.value[stormId] = []
    syncImportedToTrack(stormId)
  }

  /**
   * 在给定的时间戳数组中找到最接近目标时间戳的那个，并返回其在 timestamps 数组中的索引
   * @param targetTimestamp 目标时间戳
   * @param searchScope 要在哪个范围里搜索，默认为全部时间戳
   */
  function findClosestTimestampIndex(targetTimestamp: number, searchScope: number[] = timestamps.value): number {
    if (!searchScope.length)
      return -1

    const closestTs = searchScope.reduce((prev, curr) => {
      return (Math.abs(curr - targetTimestamp) < Math.abs(prev - targetTimestamp) ? curr : prev)
    })

    return timestamps.value.indexOf(closestTs)
  }

  function nextDay() {
    if (!selectedTimestamp.value)
      return

    const targetTimestamp = shiftDay(selectedTimestamp.value, 1)
    const targetDay = dayStartSeconds(targetTimestamp)
    const timestampsOnNextDay = timestamps.value.filter(ts => dayStartSeconds(ts) === targetDay)

    if (timestampsOnNextDay.length > 0) {
      const newIndex = findClosestTimestampIndex(targetTimestamp, timestampsOnNextDay)
      if (newIndex !== -1)
        currentTimestampIndex.value = newIndex
    }
    else {
      goToLatest()
    }
  }

  function prevDay() {
    if (!selectedTimestamp.value)
      return

    const targetTimestamp = shiftDay(selectedTimestamp.value, -1)
    const targetDay = dayStartSeconds(targetTimestamp)
    const timestampsOnPrevDay = timestamps.value.filter(ts => dayStartSeconds(ts) === targetDay)

    if (timestampsOnPrevDay.length > 0) {
      const newIndex = findClosestTimestampIndex(targetTimestamp, timestampsOnPrevDay)
      if (newIndex !== -1)
        currentTimestampIndex.value = newIndex
    }
  }

  function nextTimestamp() {
    if (!isLastTimestamp.value)
      currentTimestampIndex.value++
  }

  function prevTimestamp() {
    if (!isFirstTimestamp.value)
      currentTimestampIndex.value--
  }

  function goToLatest() {
    if (!isLastTimestamp.value)
      currentTimestampIndex.value = timestamps.value.length - 1
  }

  function clearPlaybackTimers() {
    if (playRaf !== null) {
      cancelAnimationFrame(playRaf)
      playRaf = null
    }
    if (playHoldTimeout !== null) {
      clearTimeout(playHoldTimeout)
      playHoldTimeout = null
    }
  }

  function setCurrentTimeMs(ms: number) {
    const idx = findClosestTimestampIndex(Math.round(ms / 1000))
    if (idx !== -1 && idx !== currentTimestampIndex.value)
      currentTimestampIndex.value = idx
  }

  function stopPlayback() {
    clearPlaybackTimers()
    isPlaying.value = false
    isPreloading.value = false
    statusMessage.value = ''
  }

  /** 播放帧推进：与 zoom.earth 时间动画一致，按帧率自适应推进播放时间 */
  function stepPlayback(now: number) {
    if (!isPlaying.value)
      return
    const elapsed = Math.max(1, now - playLastFrameTs)
    const fps = Math.min(120, Math.max(10, 1000 / elapsed))
    playLastFrameTs = now
    const speedFactor = animationSpeed.value === 'slow' ? 0.2 : animationSpeed.value === 'fast' ? 0.8 : 0.4
    playTimeMs += (3600000 / fps) * speedFactor

    if (playTimeMs < playEndMs) {
      setCurrentTimeMs(playTimeMs)
      playRaf = requestAnimationFrame(stepPlayback)
      return
    }

    // 到达最新帧
    playTimeMs = playEndMs
    setCurrentTimeMs(playEndMs)
    if (!loopPlayback.value) {
      stopPlayback()
      return
    }
    // 与 zoom.earth 一致：在最新帧停留 1 秒后回到起点，再等待 250ms 重新开始
    playHoldTimeout = setTimeout(() => {
      if (!isPlaying.value)
        return
      playTimeMs = playStartMs
      setCurrentTimeMs(playStartMs)
      playHoldTimeout = setTimeout(() => {
        if (!isPlaying.value)
          return
        playLastFrameTs = performance.now()
        playRaf = requestAnimationFrame(stepPlayback)
      }, 250)
    }, 1000)
  }

  async function startPlayback() {
    if (!timestamps.value.length)
      return
    const latestMs = timestamps.value[timestamps.value.length - 1]! * 1000
    const earliestMs = timestamps.value[0]! * 1000
    const durationMs = animationDuration.value * 3600 * 1000
    const currentMs = (selectedTimestamp.value ?? Math.floor(latestMs / 1000)) * 1000

    // 与 zoom.earth 一致：在最新帧时从「最新 - 动画时长」开始；在历史时刻时从当前时刻继续播放
    let startMs: number
    if (currentMs >= latestMs - 1000)
      startMs = Math.max(latestMs - durationMs, earliestMs)
    else
      startMs = Math.min(currentMs, latestMs)

    playStartMs = startMs
    playEndMs = latestMs
    playTimeMs = startMs
    playLastFrameTs = 0
    isPlaying.value = true
    setCurrentTimeMs(startMs)

    if (animationStyle.value === 'smooth') {
      isPreloading.value = true
      statusMessage.value = '正在预加载动画瓦片...'
      const startTs = Math.round(startMs / 1000)
      const endTs = Math.round(latestMs / 1000)
      const frames = timestamps.value.filter(ts => ts >= startTs && ts <= endTs)
      try {
        await mapViewerInstance.value?.preloadSatelliteFrames?.(frames, (done, total) => {
          statusMessage.value = `正在预加载动画瓦片 (${done}/${total})...`
        })
      }
      catch {
        // 预加载失败时仍可继续实时播放
      }
      if (!isPlaying.value) {
        isPreloading.value = false
        statusMessage.value = ''
        return
      }
      isPreloading.value = false
      statusMessage.value = ''
      playHoldTimeout = setTimeout(() => {
        if (!isPlaying.value)
          return
        playLastFrameTs = performance.now()
        playRaf = requestAnimationFrame(stepPlayback)
      }, 250)
    }
    else {
      playRaf = requestAnimationFrame(stepPlayback)
    }
  }

  async function togglePlay() {
    if (isPlaying.value) {
      stopPlayback()
      return
    }
    await startPlayback()
  }
  // --- 切换地图投影的 Action ---
  function setMapProjection(projection: MapProjection) {
    mapProjection.value = projection
  }
  // --- 切换底图的 Action ---
  function setActiveBaseMap(type: BaseMapType) {
    activeBaseMap.value = type
  }

  function cleanup() {
    clearPlaybackTimers()
    isPlaying.value = false
    isPreloading.value = false
  }

  function setMapViewerInstance(instance: InstanceType<typeof MapViewer> | null) {
    mapViewerInstance.value = instance
  }

  return {
    // State
    timestamps,
    satelliteTimestamps,
    satelliteMaxZoom,
    currentTimestampIndex,
    isPlaying,
    statusMessage,
    mapViewerInstance,
    animationSpeed,
    animationDuration,
    loopPlayback,
    animationStyle,
    controlStyle,
    timeZoneMode,
    isPreloading,
    mapProjection,
    activeBaseMap,
    showBoundaries,
    showCities,
    showTileGrid,
    showTerminator,
    showSatelliteCloud,
    satelliteVisibility,
    chromaticSkyManifest,
    chromaticSkySelection,
    showChromaticSky,
    showWind,
    windTimestamps,
    selectedWindTimestamp,
    windCurrentZoom,
    windOptions,
    showTemp,
    tempTimestamps,
    selectedTempTimestamp,
    tempVariable,
    tempOpacity,
    showCloud,
    cloudTimestamps,
    selectedCloudTimestamp,
    cloudType,
    cloudVariable,
    cloudOpacity,
    showTyphoon,
    activeStorms,
    stormTracks,
    stormTracksLoading,
    stormTracksFetchedAt,
    stormVisibility,
    stormForecastSources,
    importedForecasts,
    // Getters
    selectedTimestamp,
    formattedDate,
    formattedTime,
    timeZoneLabel,
    isFirstTimestamp,
    isLastTimestamp,
    hasNextDay,
    hasPrevDay,
    // Actions
    fetchTimestamps,
    nextTimestamp,
    prevTimestamp,
    nextDay,
    prevDay,
    goToLatest,
    togglePlay,
    stopPlayback,
    cleanup,
    setMapViewerInstance,
    setMapProjection,
    setActiveBaseMap,
    findClosestTimestampIndex,
    getSatelliteTimestampAt,
    getSatelliteLatestTimestamp,
    fetchChromaticSkyManifest,
    setChromaticSkySelection,
    fetchWindManifests: windManifest.fetch,
    fetchTempManifests: tempManifest.fetch,
    resetTempManifests: tempManifest.reset,
    fetchCloudManifests: cloudManifest.fetch,
    resetCloudManifests: cloudManifest.reset,
    fetchActiveStorms,
    refreshStormTracks,
    importStormForecast,
    removeImportedForecast,
    clearImportedForecasts,
  }
})

// HMR (热模块重载) 支持
if (import.meta.hot)
  import.meta.hot.accept(acceptHMRUpdate(useTimelineStore, import.meta.hot))
