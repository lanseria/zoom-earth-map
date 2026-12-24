// app/constants/map.ts

import type { StyleSpecification } from 'maplibre-gl'

const BASE_MAP_TYPES = {
  VEC: 'vec', // 矢量
  IMG: 'img', // 影像
  TER: 'ter', // 地形
  DARK: 'dark', // 增加一个代表原始深色背景的选项
} as const

export type BaseMapType = typeof BASE_MAP_TYPES[keyof typeof BASE_MAP_TYPES]

/** 与 zoom.earth 前端一致的卫星共同纬度范围（Web Mercator 高度 1/4 分界） */
export const SATELLITE_LAT_LIMIT = 66.51326044311186
/** 相邻卫星经度方向的重叠/羽化带宽（度），与 zoom.earth Jc 一致 */
export const SATELLITE_OVERLAP_DEG = 5.625
/** 卫星时间戳最大可匹配偏差（秒），超过则隐藏该卫星，与 zoom.earth 一致 */
export const SATELLITE_MAX_TIME_DIFF_SEC = 4 * 3600

export interface SatelliteFadeBand {
  lonStart: number
  lonEnd: number
  alphaStart: number
  alphaEnd: number
}

export interface SatelliteConfig {
  id: string
  name: string
  /** [west, south, east, north]，与 zoom.earth 前端 il.* 完全一致 */
  bounds: [number, number, number, number]
  /** 若卫星跨日界线，回卷到负经度一侧的补充范围 */
  wrapBounds?: [number, number, number, number]
  /** 图层堆叠顺序：数值越大越靠上（复刻 zoom.earth 图层顺序） */
  stack: number
  /** zoom.earth geocolor 瓦片源支持的最大 zoom */
  maxZoom: number
  /** 经度方向 alpha 羽化带，用于相邻卫星重叠区交叉淡入淡出 */
  fades: SatelliteFadeBand[]
  /** 数据归属 */
  attribution: string
}

// 卫星配置：完全对齐 zoom.earth geocolor 图层
// 图层顺序（底→顶）：msg-iodc → mtg-zero → himawari → goes-east → goes-west
// 相邻卫星在 5.625° 重叠带内通过 alpha 羽化交叉过渡，后者覆盖在前者之上
export const SATELLITES: SatelliteConfig[] = [
  {
    id: 'goes-west',
    name: 'GOES-West',
    bounds: [-180, -SATELLITE_LAT_LIMIT, -129.375, SATELLITE_LAT_LIMIT],
    stack: 40,
    maxZoom: 7,
    fades: [
      // 与 himawari 回卷带 [-180,-174.375] 交叉
      { lonStart: -180, lonEnd: -174.375, alphaStart: 0, alphaEnd: 1 },
      // 与 goes-east 在 [-135,-129.375] 交叉
      { lonStart: -135, lonEnd: -129.375, alphaStart: 1, alphaEnd: 0 },
    ],
    attribution: 'NOAA/NESDIS/STAR',
  },
  {
    id: 'goes-east',
    name: 'GOES-East',
    bounds: [-135, -SATELLITE_LAT_LIMIT, -22.5, SATELLITE_LAT_LIMIT],
    stack: 30,
    maxZoom: 7,
    fades: [
      // 与 mtg-zero 在 [-28.125,-22.5] 交叉
      { lonStart: -28.125, lonEnd: -22.5, alphaStart: 1, alphaEnd: 0 },
    ],
    attribution: 'NOAA/NESDIS/STAR',
  },
  {
    id: 'mtg-zero',
    name: 'MTG',
    bounds: [-28.125, -SATELLITE_LAT_LIMIT, 39.375, SATELLITE_LAT_LIMIT],
    stack: 10,
    maxZoom: 7,
    fades: [
      // 与 msg-iodc 在 [33.75,39.375] 交叉
      { lonStart: 33.75, lonEnd: 39.375, alphaStart: 1, alphaEnd: 0 },
    ],
    attribution: 'EUMETSAT',
  },
  {
    id: 'msg-iodc',
    name: 'MSG-IODC',
    bounds: [33.75, -SATELLITE_LAT_LIMIT, 90, SATELLITE_LAT_LIMIT],
    stack: 0,
    maxZoom: 6,
    fades: [],
    attribution: 'EUMETSAT',
  },
  {
    id: 'himawari',
    name: 'Himawari',
    // zoom.earth 原始范围为 84.375~185.625，跨日界线部分拆为回卷源
    bounds: [84.375, -SATELLITE_LAT_LIMIT, 180, SATELLITE_LAT_LIMIT],
    wrapBounds: [-180, -SATELLITE_LAT_LIMIT, -174.375, SATELLITE_LAT_LIMIT],
    stack: 20,
    maxZoom: 7,
    fades: [
      // 与 msg-iodc 在 [84.375,90] 交叉
      { lonStart: 84.375, lonEnd: 90, alphaStart: 0, alphaEnd: 1 },
    ],
    attribution: 'JMA/NOAA',
  },
]

export const SATELLITE_BY_ID: Record<string, SatelliteConfig> = Object.fromEntries(
  SATELLITES.map(sat => [sat.id, sat]),
)

export const MAP_STYLE_OPTIONS: { name: string, id: BaseMapType }[] = [
  { name: '天地图矢量', id: BASE_MAP_TYPES.VEC },
  { name: '天地图影像', id: BASE_MAP_TYPES.IMG },
  { name: '天地图地形', id: BASE_MAP_TYPES.TER },
  { name: '深色', id: BASE_MAP_TYPES.DARK }, // UI 选项
]

// 构建统一底图样式的工厂：API Key 通过运行时配置注入，避免硬编码入库
export function createMapStyle(opts: { mapTilerKey: string, tdtKey: string }): StyleSpecification {
  const { mapTilerKey, tdtKey } = opts
  return {
    version: 8,
    sprite: `https://api.maptiler.com/maps/streets-v2/sprite?key=${mapTilerKey}`,
    glyphs: `https://api.maptiler.com/fonts/{fontstack}/{range}.pbf?key=${mapTilerKey}`,
    sources: {
      'tdt-vec': { type: 'raster', tiles: [`https://t0.tianditu.gov.cn/vec_w/wmts?tk=${tdtKey}&SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=vec&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`], tileSize: 256 },
      'tdt-cva': { type: 'raster', tiles: [`https://t0.tianditu.gov.cn/cva_w/wmts?tk=${tdtKey}&SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=cva&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`], tileSize: 256 },
      'tdt-img': { type: 'raster', tiles: [`https://t0.tianditu.gov.cn/img_w/wmts?tk=${tdtKey}&SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=img&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`], tileSize: 256 },
      'tdt-cia': { type: 'raster', tiles: [`https://t0.tianditu.gov.cn/cia_w/wmts?tk=${tdtKey}&SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=cia&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`], tileSize: 256 },
      'tdt-ter': { type: 'raster', tiles: [`https://t0.tianditu.gov.cn/ter_w/wmts?tk=${tdtKey}&SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ter&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`], tileSize: 256 },
      'tdt-cta': { type: 'raster', tiles: [`https://t0.tianditu.gov.cn/cta_w/wmts?tk=${tdtKey}&SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=cta&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`], tileSize: 256 },
    },
    layers: [
    // --- 底图层 ---
      { id: 'background', type: 'background', paint: { 'background-color': '#333333' } }, // 保留一个背景色作为备用
      { id: 'tdt-vec-layer', type: 'raster', source: 'tdt-vec', layout: { visibility: 'none' } },
      { id: 'tdt-img-layer', type: 'raster', source: 'tdt-img', layout: { visibility: 'none' } },
      { id: 'tdt-ter-layer', type: 'raster', source: 'tdt-ter', layout: { visibility: 'none' } },
      // --- 注记层 (放在底图之上) ---
      { id: 'tdt-cva-layer', type: 'raster', source: 'tdt-cva', layout: { visibility: 'none' } }, // 矢量注记
      { id: 'tdt-cia-layer', type: 'raster', source: 'tdt-cia', layout: { visibility: 'none' } }, // 影像注记
      { id: 'tdt-cta-layer', type: 'raster', source: 'tdt-cta', layout: { visibility: 'none' } }, // 地形注记
    ],
  }
}
