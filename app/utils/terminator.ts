// app/utils/terminator.ts
// 太阳位置与晨昏线计算，公式与 zoom.earth 前端（ty 图层 / Fh 太阳类）保持一致

const KH = 2451545
const EH = 280.46061837

const deg2rad = (d: number) => d * Math.PI / 180
const rad2deg = (r: number) => r * 180 / Math.PI
const mod360 = (d: number) => ((d % 360) + 360) % 360
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const atan2Deg = (y: number, x: number) => rad2deg(Math.atan2(y, x))

function gmstDeg(julianDay: number): number {
  const s = (julianDay - KH) / 36525
  return EH + 360.98564736629 * (julianDay - KH) + 387933e-9 * s * s - s * s * s / 3871e4
}

function obliquityRad(julianDay: number): number {
  const s = (julianDay - KH) / 36525
  return deg2rad(23.4392911111 + ((0.001813 * s - 59e-5) * s - 46.815) * s / 3600)
}

export interface SunPosition {
  julianDay: number
  ra: number
  dec: number
  gmst: number
}

export function computeSunPosition(date: Date): SunPosition {
  const julianDay = date.getTime() / 86400000 + 2440587.5
  const s = julianDay - 2451543.5
  const i = 282.9404 + 4.70935e-5 * s
  const e = 0.016709 - 1.151e-9 * s
  const h = deg2rad(mod360(356.047 + 0.9856002585 * s))
  const n = h + e * Math.sin(h) * (1 + e * Math.cos(h))
  const r = Math.cos(n) - e
  const o = Math.sqrt(1 - e * e) * Math.sin(n)
  const aDeg = atan2Deg(o, r)
  const c = deg2rad(mod360(aDeg + i))
  const l = aDeg * Math.cos(c)
  const u = aDeg * Math.sin(c)
  const d = obliquityRad(julianDay)
  const f = u * Math.cos(d)
  const m = u * Math.sin(d)
  const ra = mod360(atan2Deg(f, l))
  const dec = atan2Deg(m, Math.sqrt(l * l + f * f))
  const gmst = gmstDeg(julianDay)
  return { julianDay, ra, dec, gmst }
}

/**
 * 计算卫星云图层使用的晨昏线（几何晨昏线，与 zoom.earth 卫星层一致）
 * 返回 [[lon, lat], ...] 坐标数组，经度从 -180 到 180
 */
export function computeTerminatorLine(date: Date): [number, number][] {
  const sun = computeSunPosition(date)
  const { julianDay, ra, dec } = sun

  // 章动修正后的恒星时与太阳赤经之差
  const s = julianDay - KH
  const i = EH + 0.98564736629 * s
  const e = 125.04452 - 0.052954 * s
  const n = mod360(
    gmstDeg(julianDay)
    + Math.cos(obliquityRad(julianDay))
    * (-0.004785 * Math.sin(deg2rad(e)) - 36e-5 * Math.sin(deg2rad(2 * i))),
  ) - ra

  const r = deg2rad(dec)
  const o = Math.tan(r)
  const stepDivisor = Math.abs(o) < 0.01 ? 2 : 1
  const points: [number, number][] = []
  const total = 360 * stepDivisor
  for (let t = 0; t <= total; t++) {
    const lon = t / stepDivisor - 180
    const cosH = Math.cos(deg2rad(n + lon))
    const lat = clamp(rad2deg(Math.atan(-cosH / o)), -90, 90)
    points.push([lon, lat])
  }
  return points
}

export function buildTerminatorGeoJSON(date: Date) {
  return {
    type: 'Feature' as const,
    properties: {},
    geometry: {
      type: 'LineString' as const,
      coordinates: computeTerminatorLine(date),
    },
  }
}
