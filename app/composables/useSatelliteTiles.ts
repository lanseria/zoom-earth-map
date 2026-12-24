// app/composables/useSatelliteTiles.ts
import type { Map as MapLibreMap } from 'maplibre-gl'
import type { SatelliteConfig } from '~/constants/map'
import { SATELLITES } from '~/constants/map'
import {
  buildSatelliteTileTemplate,
  configureSatelliteTileProtocol,
  prefetchSatelliteTile,
} from '~/utils/satelliteTile'

type MapGetter = () => MapLibreMap
type TileVariant = 'main' | 'wrap'

interface LayerGroup {
  satId: string
  variant: TileVariant
  sourceId: string
  layerId: string
  bounds: [number, number, number, number]
}

interface SatelliteFrame {
  satId: string
  timestamp: number
  layers: LayerGroup[]
}

const FADE_MS = 240
const REVEAL_TIMEOUT_MS = 700
const PREFETCH_CONCURRENCY = 8
const MAX_PREFETCH_JOBS = 2400

function lngToTile(lng: number, z: number): number {
  return Math.floor((lng + 180) / 360 * 2 ** z)
}

function latToTile(lat: number, z: number): number {
  const rad = lat * Math.PI / 180
  return Math.floor((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2 * 2 ** z)
}

/** 卫星云图 raster 图层：每颗卫星使用各自最近时间戳，重叠带羽化，切换时淡入淡出 */
export function useSatelliteTiles(
  getMap: MapGetter,
  ctx: {
    serverUrl: string
  },
) {
  const timelineStore = useTimelineStore()
  const { serverUrl } = ctx

  configureSatelliteTileProtocol(serverUrl)

  /** 每颗卫星当前目标帧 */
  const currentFrames = new Map<string, SatelliteFrame>()
  /** 所有存活帧（包含正在淡出的旧帧） */
  const allFrames = new Set<SatelliteFrame>()
  const layerOpacity = new Map<string, number>()
  const frameRaf = new Map<SatelliteFrame, number>()
  const retiringFrames = new Set<SatelliteFrame>()
  let disposed = false

  function getSatMaxZoom(sat: SatelliteConfig): number {
    const detected = timelineStore.satelliteMaxZoom[sat.id]
    const maxZoom = typeof detected === 'number' && detected > 0 ? detected : sat.maxZoom
    return Math.max(3, Math.min(sat.maxZoom, maxZoom))
  }

  function isSatelliteVisible(satId: string): boolean {
    return timelineStore.showSatelliteCloud && timelineStore.satelliteVisibility[satId] !== false
  }

  function getVariants(sat: SatelliteConfig): { variant: TileVariant, bounds: [number, number, number, number] }[] {
    const list: { variant: TileVariant, bounds: [number, number, number, number] }[] = [
      { variant: 'main', bounds: sat.bounds },
    ]
    if (sat.wrapBounds)
      list.push({ variant: 'wrap', bounds: sat.wrapBounds })
    return list
  }

  function getInsertBeforeId(): string | undefined {
    const map = getMap()
    if (map.getLayer('terminator-layer'))
      return 'terminator-layer'
    if (map.getLayer('raster-overlay-anchor'))
      return 'raster-overlay-anchor'
    return undefined
  }

  function addFrame(sat: SatelliteConfig, timestamp: number): SatelliteFrame {
    const map = getMap()
    // 回退/循环播放时可能复用到仍在淡出的同时间戳帧，先清理避免 source id 冲突
    for (const existing of [...allFrames]) {
      if (existing.satId === sat.id && existing.timestamp === timestamp)
        removeFrame(existing)
    }
    const layers: LayerGroup[] = []
    const visible = isSatelliteVisible(sat.id)
    const maxZoom = getSatMaxZoom(sat)

    for (const { variant, bounds } of getVariants(sat)) {
      const sourceId = `sat-source-${sat.id}-${variant}-${timestamp}`
      const layerId = `sat-layer-${sat.id}-${variant}-${timestamp}`
      const url = buildSatelliteTileTemplate(sat.id, variant, timestamp)

      map.addSource(sourceId, {
        type: 'raster',
        tiles: [url],
        tileSize: 256,
        minzoom: 0,
        maxzoom: maxZoom,
        bounds,
      })
      map.addLayer({
        id: layerId,
        type: 'raster',
        source: sourceId,
        layout: {
          visibility: visible ? 'visible' : 'none',
        },
        paint: {
          'raster-opacity': 0,
          'raster-fade-duration': 0,
        },
      }, getInsertBeforeId())

      layerOpacity.set(layerId, 0)
      layers.push({ satId: sat.id, variant, sourceId, layerId, bounds })
    }

    const frame: SatelliteFrame = { satId: sat.id, timestamp, layers }
    allFrames.add(frame)
    return frame
  }

  function cancelFrameAnimation(frame: SatelliteFrame) {
    const raf = frameRaf.get(frame)
    if (raf !== undefined) {
      cancelAnimationFrame(raf)
      frameRaf.delete(frame)
    }
  }

  function removeFrame(frame: SatelliteFrame) {
    cancelFrameAnimation(frame)
    const map = getMap()
    for (const layer of frame.layers) {
      layerOpacity.delete(layer.layerId)
      try {
        if (map.getLayer(layer.layerId))
          map.removeLayer(layer.layerId)
        if (map.getSource(layer.sourceId))
          map.removeSource(layer.sourceId)
      }
      catch {
        // 地图可能已销毁
      }
    }
    allFrames.delete(frame)
    retiringFrames.delete(frame)
    if (currentFrames.get(frame.satId) === frame)
      currentFrames.delete(frame.satId)
  }

  function animateFrameOpacity(
    frame: SatelliteFrame,
    target: number,
    duration: number,
    onDone?: () => void,
  ) {
    const map = getMap()
    cancelFrameAnimation(frame)
    const from = frame.layers.map(layer => layerOpacity.get(layer.layerId) ?? 0)
    const start = performance.now()

    const tick = (now: number) => {
      if (disposed) {
        frameRaf.delete(frame)
        return
      }
      const t = duration <= 0 ? 1 : Math.max(0, Math.min(1, (now - start) / duration))
      frame.layers.forEach((layer, idx) => {
        if (!map.getLayer(layer.layerId))
          return
        const value = from[idx]! + (target - from[idx]!) * t
        layerOpacity.set(layer.layerId, value)
        map.setPaintProperty(layer.layerId, 'raster-opacity', value)
      })
      if (t < 1) {
        frameRaf.set(frame, requestAnimationFrame(tick))
      }
      else {
        frameRaf.delete(frame)
        onDone?.()
      }
    }
    frameRaf.set(frame, requestAnimationFrame(tick))
  }

  function retireFrame(frame: SatelliteFrame) {
    if (!allFrames.has(frame) || retiringFrames.has(frame))
      return
    retiringFrames.add(frame)
    if (currentFrames.get(frame.satId) === frame)
      currentFrames.delete(frame.satId)
    animateFrameOpacity(frame, 0, FADE_MS, () => removeFrame(frame))
  }

  function waitForSourceLoaded(sourceId: string, timeoutMs: number): Promise<void> {
    const map = getMap()
    return new Promise((resolve) => {
      let done = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let onSourceData: ((e: any) => void) | undefined
      const finish = () => {
        if (done)
          return
        done = true
        if (timer)
          clearTimeout(timer)
        if (onSourceData)
          map.off('sourcedata', onSourceData)
        resolve()
      }
      onSourceData = (e: any) => {
        // 首个瓦片到达或源全部加载完成即可开始淡入，避免等待慢瓦片
        if (e.sourceId === sourceId && (e.isSourceLoaded || e.tile))
          finish()
      }
      timer = setTimeout(finish, timeoutMs)
      map.on('sourcedata', onSourceData)
    })
  }

  function restackSatelliteLayers() {
    const map = getMap()
    if (!map || disposed)
      return
    const beforeId = getInsertBeforeId()
    const stackOrder = new Map(SATELLITES.map(sat => [sat.id, sat.stack]))
    const variantOrder: Record<TileVariant, number> = { main: 0, wrap: 1 }

    const entries: { layerId: string, stack: number, variant: number, timestamp: number }[] = []
    for (const frame of allFrames) {
      for (const layer of frame.layers) {
        if (!map.getLayer(layer.layerId))
          continue
        entries.push({
          layerId: layer.layerId,
          stack: stackOrder.get(frame.satId) ?? 0,
          variant: variantOrder[layer.variant],
          timestamp: frame.timestamp,
        })
      }
    }
    entries.sort((a, b) => a.stack - b.stack || a.variant - b.variant || a.timestamp - b.timestamp)
    // 从底到顶依次移到锚点图层之前，保证层叠顺序严格为 msg-iodc → mtg → himawari → goes-east → goes-west
    for (const entry of entries) {
      try {
        map.moveLayer(entry.layerId, beforeId)
      }
      catch {
        // 忽略移动失败
      }
    }
  }

  function switchSatelliteFrame(sat: SatelliteConfig, resolvedTs: number): Promise<void> {
    const map = getMap()
    if (!map || disposed)
      return Promise.resolve()
    const current = currentFrames.get(sat.id)
    if (current && current.timestamp === resolvedTs)
      return Promise.resolve()

    const frame = addFrame(sat, resolvedTs)
    currentFrames.set(sat.id, frame)
    restackSatelliteLayers()

    return new Promise<void>((resolve) => {
      let settled = false
      const reveal = () => {
        if (settled)
          return
        settled = true
        if (disposed || currentFrames.get(sat.id) !== frame) {
          removeFrame(frame)
          resolve()
          return
        }
        animateFrameOpacity(frame, 1, FADE_MS)
        // 让同一卫星的其他存活帧淡出并移除
        for (const other of [...allFrames]) {
          if (other.satId === sat.id && other !== frame)
            retireFrame(other)
        }
        resolve()
      }
      const firstSourceId = frame.layers[0]?.sourceId
      if (firstSourceId)
        waitForSourceLoaded(firstSourceId, REVEAL_TIMEOUT_MS).then(reveal)
      else
        reveal()
    })
  }

  function hideSatellite(satId: string) {
    const map = getMap()
    if (!map)
      return
    for (const frame of allFrames) {
      if (frame.satId !== satId)
        continue
      for (const layer of frame.layers) {
        if (map.getLayer(layer.layerId))
          map.setLayoutProperty(layer.layerId, 'visibility', 'none')
      }
    }
  }

  /** 更新卫星图层到指定时间戳（每颗卫星自动匹配各自最近帧） */
  function updateSatelliteLayer(timestamp: number): Promise<void> {
    const map = getMap()
    if (!map || !timestamp || disposed)
      return Promise.resolve()

    const tasks: Promise<void>[] = []
    for (const sat of SATELLITES) {
      if (!isSatelliteVisible(sat.id))
        continue
      const resolvedTs = timelineStore.getSatelliteTimestampAt(sat.id, timestamp)
      if (resolvedTs == null) {
        // 该卫星在此时间无可用数据（超出 4 小时容差或没有本地数据）
        const current = currentFrames.get(sat.id)
        if (current)
          retireFrame(current)
        continue
      }
      tasks.push(switchSatelliteFrame(sat, resolvedTs))
    }

    // 若某颗卫星被关闭了可见性但仍有图层，保持隐藏
    for (const sat of SATELLITES) {
      if (!isSatelliteVisible(sat.id))
        hideSatellite(sat.id)
    }

    return Promise.all(tasks).then(() => undefined)
  }

  function updateSatelliteVisibility() {
    const map = getMap()
    if (!map || disposed)
      return
    let needsSync = false
    for (const sat of SATELLITES) {
      const visible = isSatelliteVisible(sat.id)
      for (const frame of allFrames) {
        if (frame.satId !== sat.id)
          continue
        for (const layer of frame.layers) {
          if (map.getLayer(layer.layerId))
            map.setLayoutProperty(layer.layerId, 'visibility', visible ? 'visible' : 'none')
        }
      }
      if (visible && timelineStore.selectedTimestamp)
        needsSync = true
    }
    if (needsSync && timelineStore.selectedTimestamp)
      updateSatelliteLayer(timelineStore.selectedTimestamp)
  }

  /**
   * 平滑播放预加载：按当前视口与各卫星解析出的时间戳预取瓦片到内存缓存
   */
  async function preloadSatelliteFrames(
    timestampList: number[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<void> {
    const map = getMap()
    if (!map || !timestampList.length || disposed)
      return

    const bounds = map.getBounds()
    const viewWest = Math.max(-180, bounds.getWest())
    const viewEast = Math.min(180, bounds.getEast())
    const viewNorth = Math.min(66.51326044311186, bounds.getNorth())
    const viewSouth = Math.max(-66.51326044311186, bounds.getSouth())
    if (viewEast <= viewWest || viewNorth <= viewSouth)
      return

    const mapZoom = map.getZoom()
    // MapLibre 使用 512px 世界坐标（zoom 0），256px 栅格瓦片的瓦片 z = zoom + 1
    const targetZoom = Math.max(0, Math.round(mapZoom + 1))
    const jobs = new Map<string, { satId: string, variant: TileVariant, ts: number, z: number, row: number, col: number }>()

    for (const ts of timestampList) {
      for (const sat of SATELLITES) {
        if (!isSatelliteVisible(sat.id))
          continue
        const resolvedTs = timelineStore.getSatelliteTimestampAt(sat.id, ts)
        if (resolvedTs == null)
          continue
        const z = Math.max(0, Math.min(getSatMaxZoom(sat), targetZoom))
        const n = 2 ** z
        for (const { variant, bounds: satBounds } of getVariants(sat)) {
          const lon0 = Math.max(satBounds[0], viewWest)
          const lon1 = Math.min(Math.min(180, satBounds[2]), viewEast)
          if (lon1 <= lon0)
            continue
          const lat0 = Math.max(satBounds[1], viewSouth)
          const lat1 = Math.min(satBounds[3], viewNorth)
          if (lat1 <= lat0)
            continue
          const colStart = Math.max(0, Math.min(n - 1, lngToTile(lon0, z)))
          const colEnd = Math.max(0, Math.min(n - 1, lngToTile(lon1 - 1e-9, z)))
          const rowStart = Math.max(0, Math.min(n - 1, latToTile(lat1, z)))
          const rowEnd = Math.max(0, Math.min(n - 1, latToTile(lat0 + 1e-9, z)))
          for (let row = rowStart; row <= rowEnd; row++) {
            for (let col = colStart; col <= colEnd; col++) {
              const key = `${sat.id}/${variant}/${resolvedTs}/${z}/${row}/${col}`
              if (!jobs.has(key) && jobs.size < MAX_PREFETCH_JOBS)
                jobs.set(key, { satId: sat.id, variant, ts: resolvedTs, z, row, col })
            }
          }
        }
      }
    }

    const list = [...jobs.values()]
    let done = 0
    let index = 0
    onProgress?.(0, list.length)
    const worker = async () => {
      while (index < list.length) {
        if (disposed || !timelineStore.isPlaying)
          return
        const job = list[index++]!
        await prefetchSatelliteTile(job.satId, job.variant, job.ts, job.z, job.row, job.col)
        done++
        if (done % 8 === 0 || done === list.length)
          onProgress?.(done, list.length)
      }
    }
    await Promise.all(Array.from({ length: Math.min(PREFETCH_CONCURRENCY, list.length) }, () => worker()))
  }

  // 监听时间戳变化（手动拖动/点击/播放）
  watch(() => timelineStore.selectedTimestamp, (newTimestamp) => {
    if (newTimestamp && getMap())
      updateSatelliteLayer(newTimestamp)
  })

  // 监听卫星云图可见性变化
  watch(
    () => [timelineStore.showSatelliteCloud, timelineStore.satelliteVisibility] as const,
    () => updateSatelliteVisibility(),
    { deep: true },
  )

  onScopeDispose(() => {
    disposed = true
    for (const frame of [...allFrames])
      removeFrame(frame)
    allFrames.clear()
    currentFrames.clear()
    layerOpacity.clear()
  })

  return { updateSatelliteLayer, preloadSatelliteFrames }
}
