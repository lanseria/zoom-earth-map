import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const assets = [
  {
    urls: [
      'https://ghfast.top/https://raw.githubusercontent.com/Supeset/China-GeoData/main/geojson/ne_50m_coastline_without_china.geojson',
      'https://raw.githubusercontent.com/Supeset/China-GeoData/main/geojson/ne_50m_coastline_without_china.geojson',
    ],
    dest: 'public/assets/ne_50m_coastline_without_china.geojson',
  },
]

async function downloadWithFetch(urls, dest) {
  if (existsSync(dest)) {
    console.log(`[skip] ${dest} already exists`)
    return
  }

  mkdirSync(dirname(dest), { recursive: true })

  let lastError
  for (const url of urls) {
    console.log(`[downloading] ${url} -> ${dest}`)
    try {
      const res = await fetch(url)
      if (!res.ok)
        throw new Error(`Failed to download ${url}: ${res.status} ${res.statusText}`)

      const buffer = Buffer.from(await res.arrayBuffer())
      writeFileSync(dest, buffer)
      console.log(`[done] ${dest} (${(buffer.length / 1024).toFixed(1)} KB)`)
      return
    }
    catch (error) {
      lastError = error
      console.warn(`[warn] 下载失败，尝试下一个源: ${error.cause?.code ?? error.message}`)
    }
  }

  throw lastError
}

await Promise.all(assets.map(a => downloadWithFetch(a.urls, a.dest)))
