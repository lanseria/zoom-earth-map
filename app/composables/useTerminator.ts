// app/composables/useTerminator.ts
import type { GeoJSONSource, Map } from 'maplibre-gl'
import { buildTerminatorGeoJSON } from '~/utils/terminator'

type MapGetter = () => Map

const SOURCE_ID = 'terminator-source'
const LAYER_ID = 'terminator-layer'

/** 晨昏线图层：白色细线（低透明度），与 zoom.earth 卫星图层的晨昏线样式一致 */
export function useTerminator(getMap: MapGetter) {
  const timelineStore = useTimelineStore()

  function updateTerminator() {
    const map = getMap()
    if (!map || !map.getSource(SOURCE_ID))
      return
    const ts = timelineStore.selectedTimestamp
    if (!ts)
      return
    const geojson = buildTerminatorGeoJSON(new Date(ts * 1000))
    ;(map.getSource(SOURCE_ID) as GeoJSONSource).setData(geojson)
  }

  function updateVisibility() {
    const map = getMap()
    if (!map || !map.getLayer(LAYER_ID))
      return
    map.setLayoutProperty(LAYER_ID, 'visibility', timelineStore.showTerminator ? 'visible' : 'none')
  }

  /** 在边界图层之后调用：添加晨昏线 source + layer（位于卫星图层之上、国界/城市之下） */
  function addTerminator() {
    const map = getMap()
    if (!map || !map.getSource(SOURCE_ID)) {
      map.addSource(SOURCE_ID, {
        type: 'geojson',
        data: buildTerminatorGeoJSON(new Date((timelineStore.selectedTimestamp || Math.floor(Date.now() / 1000)) * 1000)),
      })
    }
    if (!map.getLayer(LAYER_ID)) {
      const beforeId = map.getLayer('raster-overlay-anchor') ? 'raster-overlay-anchor' : undefined
      map.addLayer({
        id: LAYER_ID,
        type: 'line',
        source: SOURCE_ID,
        layout: {
          'visibility': timelineStore.showTerminator ? 'visible' : 'none',
          'line-cap': 'round',
          'line-join': 'round',
        },
        paint: {
          'line-color': '#ffffff',
          'line-width': 2.5,
          'line-opacity': 0.2,
        },
      }, beforeId)
    }
    updateTerminator()
  }

  watch(() => timelineStore.selectedTimestamp, () => updateTerminator())
  watch(() => timelineStore.showTerminator, () => updateVisibility())

  onScopeDispose(() => {
    const map = getMap()
    if (map?.getLayer(LAYER_ID))
      map.removeLayer(LAYER_ID)
    if (map?.getSource(SOURCE_ID))
      map.removeSource(SOURCE_ID)
  })

  return { addTerminator, updateTerminator }
}
