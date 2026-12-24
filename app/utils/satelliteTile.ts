// app/utils/satelliteTile.ts
// 卫星瓦片自定义协议：复刻 zoom.earth 的瓦片处理逻辑
//  - 按卫星精确经度范围裁剪（边界瓦片中的黑色无数据区域透明化）
//  - 在相邻卫星 5.625° 重叠带应用 alpha 羽化，实现无缝交叉过渡
//  - 支持跨日界线回卷瓦片的裁剪
import * as maplibregl from 'maplibre-gl'
import { SATELLITE_BY_ID } from '~/constants/map'

const TILE_SIZE = 256
const MAX_CACHE_ENTRIES = 4096
const PROTOCOL_NAME = 'zesat'

type TileVariant = 'main' | 'wrap'

const tileCache = new Map<string, ArrayBuffer>()
const inFlight = new Map<string, Promise<ArrayBuffer>>()

let serverBaseUrl = ''
let protocolRegistered = false

// 1x1 透明 PNG（缺失瓦片时返回，避免 MapLibre 控制台刷错误）
const TRANSPARENT_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
let transparentPngBuffer: ArrayBuffer | null = null
function getTransparentPng(): ArrayBuffer {
  if (!transparentPngBuffer) {
    const binary = atob(TRANSPARENT_PNG_BASE64)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++)
      bytes[i] = binary.charCodeAt(i)
    transparentPngBuffer = bytes.buffer
  }
  return transparentPngBuffer
}

function cacheGet(key: string): ArrayBuffer | undefined {
  const value = tileCache.get(key)
  if (value) {
    // 刷新 LRU 顺序
    tileCache.delete(key)
    tileCache.set(key, value)
  }
  return value
}

function cacheSet(key: string, value: ArrayBuffer) {
  if (tileCache.has(key))
    tileCache.delete(key)
  tileCache.set(key, value)
  while (tileCache.size > MAX_CACHE_ENTRIES) {
    const oldest = tileCache.keys().next().value
    if (oldest === undefined)
      break
    tileCache.delete(oldest)
  }
}

/** 生成 MapLibre raster source 使用的瓦片 URL 模板 */
export function buildSatelliteTileTemplate(satId: string, variant: TileVariant, timestamp: number): string {
  return `${PROTOCOL_NAME}://tiles/${satId}/${variant}/${timestamp}/{z}/{y}/{x}`
}

function rawTileUrl(satId: string, timestamp: number, z: number, row: number, col: number): string {
  return `${serverBaseUrl}/zoom-earth-tiles/${satId}/${z}/${row}/${col}/${timestamp}.jpg`
}

/** 计算瓦片在某经度处的最终 alpha（裁剪 + 重叠带羽化） */
function tileAlphaAtLon(satId: string, variant: TileVariant, lon: number): number {
  const sat = SATELLITE_BY_ID[satId]
  if (!sat)
    return 0
  const bounds = variant === 'wrap' && sat.wrapBounds ? sat.wrapBounds : sat.bounds
  const lonMin = bounds[0]
  const lonMax = Math.min(180, bounds[2])
  if (lon < lonMin || lon > lonMax)
    return 0
  let alpha = 1
  for (const band of sat.fades) {
    if (lon > band.lonStart && lon < band.lonEnd) {
      const ratio = (lon - band.lonStart) / (band.lonEnd - band.lonStart)
      alpha *= band.alphaStart + (band.alphaEnd - band.alphaStart) * ratio
    }
  }
  return alpha
}

function tileNeedsProcessing(satId: string, variant: TileVariant, z: number, col: number): boolean {
  const sat = SATELLITE_BY_ID[satId]
  if (!sat)
    return true
  const n = 2 ** z
  const tileLon0 = (col / n) * 360 - 180
  const tileLon1 = ((col + 1) / n) * 360 - 180
  const bounds = variant === 'wrap' && sat.wrapBounds ? sat.wrapBounds : sat.bounds
  const lonMin = bounds[0]
  const lonMax = Math.min(180, bounds[2])
  const eps = 1e-9
  // 瓦片超出卫星覆盖范围 → 需要裁剪
  if (tileLon0 < lonMin - eps || tileLon1 > lonMax + eps)
    return true
  // 瓦片与任意羽化带相交 → 需要羽化
  for (const band of sat.fades) {
    if (tileLon1 > band.lonStart && tileLon0 < band.lonEnd)
      return true
  }
  return false
}

async function processTile(
  buffer: ArrayBuffer,
  satId: string,
  variant: TileVariant,
  z: number,
  col: number,
): Promise<ArrayBuffer> {
  const n = 2 ** z
  const tileLon0 = (col / n) * 360 - 180
  const tileLon1 = ((col + 1) / n) * 360 - 180
  const lonPerPixel = (tileLon1 - tileLon0) / TILE_SIZE

  const blob = new Blob([buffer], { type: 'image/jpeg' })
  let source: CanvasImageSource
  let release: (() => void) | undefined

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob)
    source = bitmap
    release = () => bitmap.close()
  }
  else {
    const url = URL.createObjectURL(blob)
    const img = new Image()
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('image decode failed'))
      img.src = url
    })
    source = img
    release = () => URL.revokeObjectURL(url)
  }

  try {
    const canvas = document.createElement('canvas')
    canvas.width = TILE_SIZE
    canvas.height = TILE_SIZE
    const ctx = canvas.getContext('2d')
    if (!ctx)
      return buffer
    ctx.drawImage(source, 0, 0, TILE_SIZE, TILE_SIZE)
    const imageData = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE)
    const data = imageData.data

    for (let x = 0; x < TILE_SIZE; x++) {
      const lon = tileLon0 + (x + 0.5) * lonPerPixel
      const factor = tileAlphaAtLon(satId, variant, lon)
      if (factor >= 0.9999)
        continue
      if (factor <= 0.0001) {
        for (let y = 0; y < TILE_SIZE; y++)
          data[(y * TILE_SIZE + x) * 4 + 3] = 0
      }
      else {
        const a = Math.round(factor * 255)
        for (let y = 0; y < TILE_SIZE; y++)
          data[(y * TILE_SIZE + x) * 4 + 3] = a
      }
    }
    ctx.putImageData(imageData, 0, 0)

    const outBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(b => resolve(b), 'image/webp', 0.9)
    })
    if (!outBlob) {
      // 浏览器不支持 webp 编码时退回 png
      const pngBlob = await new Promise<Blob | null>(resolve => canvas.toBlob(b => resolve(b), 'image/png'))
      return pngBlob ? await pngBlob.arrayBuffer() : buffer
    }
    return await outBlob.arrayBuffer()
  }
  finally {
    release?.()
  }
}

async function loadTileBytes(
  satId: string,
  variant: TileVariant,
  timestamp: number,
  z: number,
  row: number,
  col: number,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const cacheKey = `${satId}/${variant}/${timestamp}/${z}/${row}/${col}`
  const cached = cacheGet(cacheKey)
  if (cached)
    return cached

  const pending = inFlight.get(cacheKey)
  if (pending)
    return pending

  const task = (async (): Promise<ArrayBuffer> => {
    if (!serverBaseUrl)
      return getTransparentPng()
    try {
      const response = await fetch(rawTileUrl(satId, timestamp, z, row, col), { signal })
      if (!response.ok)
        return getTransparentPng()
      const buffer = await response.arrayBuffer()
      if (buffer.byteLength <= 200)
        return getTransparentPng()
      const result = tileNeedsProcessing(satId, variant, z, col)
        ? await processTile(buffer, satId, variant, z, col)
        : buffer
      cacheSet(cacheKey, result)
      return result
    }
    catch {
      return getTransparentPng()
    }
  })()

  inFlight.set(cacheKey, task)
  try {
    return await task
  }
  finally {
    inFlight.delete(cacheKey)
  }
}

/** 配置卫星瓦片协议（只注册一次；通过 URL 中的 sat/timestamp 获取对应瓦片） */
export function configureSatelliteTileProtocol(serverUrl: string) {
  serverBaseUrl = (serverUrl || '').replace(/\/+$/, '')
  if (protocolRegistered)
    return
  protocolRegistered = true

  maplibregl.addProtocol(PROTOCOL_NAME, async (params: any, abortController: AbortController) => {
    const url: string = params.url
    const match = /^zesat:\/\/tiles\/([^/]+)\/(main|wrap)\/(\d+)\/(\d+)\/(\d+)\/(\d+)(?:\?.*)?$/.exec(url)
    if (!match)
      return { data: getTransparentPng() }
    const [, satId, variant, tsStr, zStr, rowStr, colStr] = match
    const data = await loadTileBytes(
      satId!,
      variant as TileVariant,
      Number(tsStr),
      Number(zStr),
      Number(rowStr),
      Number(colStr),
      abortController.signal,
    )
    return { data } as any
  })
}

/** 预取单块瓦片到内存缓存（用于平滑播放预加载） */
export async function prefetchSatelliteTile(
  satId: string,
  variant: TileVariant,
  timestamp: number,
  z: number,
  row: number,
  col: number,
): Promise<void> {
  await loadTileBytes(satId, variant, timestamp, z, row, col)
}
