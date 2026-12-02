import { useEffect } from 'react';
import L from 'leaflet';
import { useMap, useMapEvents } from 'react-leaflet';
import { HeatLayer } from 'leaflet.heat';
import { MarkerClusterGroup } from 'leaflet.markercluster';

export interface HeatPointInput {
  lat: number;
  lng: number;
  weight: number;
}

export interface ClusterMarkerItem<T> {
  id: string | number;
  lat: number;
  lng: number;
  color: string;
  size: number;
  glyph?: string;
  weight?: number;
  isCritical?: boolean;
  title: string;
  popupTitle: string;
  popupSubtitle: string;
  popupMeta: string;
  popupAddress: string;
  popupFooter: string;
  payload: T;
}

function escapeHtml(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ============================================================================
// 1. Leaflet.heat Heatmap Layer
// ============================================================================

export function LeafletHeatLayer({
  points,
  radius,
  intensity,
  enabled,
}: {
  points: HeatPointInput[];
  radius: number;
  intensity: number;
  enabled: boolean;
}) {
  const map = useMap();

  useEffect(() => {
    if (!enabled || points.length === 0) return;

    const heatData: L.LatLngTuple[] = points.map((pt) => [
      pt.lat,
      pt.lng,
      Math.max(0.2, pt.weight * intensity),
    ]);

    const layer = new HeatLayer(heatData, {
      radius,
      blur: Math.max(15, Math.round(radius * 0.65)),
      maxZoom: 16,
      max: 5,
      minOpacity: 0.32,
      gradient: {
        0.15: '#2563EB',
        0.38: '#0EA5E9',
        0.6: '#FACC15',
        0.8: '#F97316',
        1.0: '#DC2626',
      },
    }) as unknown as L.Layer;

    layer.addTo(map);
    return () => {
      map.removeLayer(layer);
    };
  }, [map, points, radius, intensity, enabled]);

  return null;
}

// ============================================================================
// 2. Leaflet.markercluster Layer (with optional unclustered direct pins)
// ============================================================================

export function LeafletMarkerClusterLayer<T>({
  items,
  enabled,
  clustered = true,
  onActionClick,
  actionLabel = 'Abrir ocorrência completa',
}: {
  items: ClusterMarkerItem<T>[];
  enabled: boolean;
  clustered?: boolean;
  onActionClick?: (payload: T) => void;
  actionLabel?: string;
}) {
  const map = useMap();

  useEffect(() => {
    if (!enabled || items.length === 0) return;

    const clusterGroup = clustered
      ? new MarkerClusterGroup({
          chunkedLoading: true,
          maxClusterRadius: 46,
          spiderfyOnMaxZoom: true,
          showCoverageOnHover: false,
          zoomToBoundsOnClick: true,
          iconCreateFunction: (cluster) => {
            const count = cluster.getChildCount();
            const children = cluster.getAllChildMarkers();
            const hasCritical = children.some(
              (m) => (m.options as { ciospCritical?: boolean }).ciospCritical
            );
            const size = count >= 25 ? 42 : count >= 10 ? 36 : 30;
            const bg = hasCritical
              ? '#DC2626'
              : count >= 15
                ? '#D97706'
                : '#1D4ED8';
            const ring = hasCritical
              ? 'rgba(220,38,38,0.28)'
              : count >= 15
                ? 'rgba(217,119,6,0.28)'
                : 'rgba(29,78,216,0.28)';

            return L.divIcon({
              className: 'ciosp-cluster-icon',
              iconSize: [size, size],
              html: `<div style="
                width:${size}px;
                height:${size}px;
                border-radius:9999px;
                background:${bg};
                color:#ffffff;
                display:flex;
                align-items:center;
                justify-content:center;
                font-family:'JetBrains Mono',monospace;
                font-size:12px;
                font-weight:700;
                border:2.5px solid #ffffff;
                box-shadow:0 0 0 4px ${ring}, 0 2px 6px rgba(15,23,42,0.3);
              ">${count}</div>`,
            });
          },
        })
      : null;

    const group: L.LayerGroup = clusterGroup
      ? (clusterGroup as unknown as L.LayerGroup)
      : L.layerGroup();

    const markers: L.Marker[] = items.map((item) => {
      const icon = L.divIcon({
        className: 'ciosp-pin-icon',
        iconSize: [item.size, item.size],
        iconAnchor: [item.size / 2, item.size / 2],
        html: `<div style="
          width:${item.size}px;
          height:${item.size}px;
          border-radius:9999px;
          background:${escapeHtml(item.color)};
          color:#ffffff;
          display:flex;
          align-items:center;
          justify-content:center;
          font-size:${item.glyph ? Math.max(9, Math.round(item.size * 0.48)) : 10}px;
          font-weight:700;
          border:2px solid #ffffff;
          box-shadow:0 1px 4px rgba(15,23,42,0.45);
          cursor:pointer;
        ">${item.glyph ? escapeHtml(item.glyph) : ''}</div>`,
      });

      const markerOptions: L.MarkerOptions & { ciospCritical?: boolean } = {
        icon,
        title: item.title,
        ciospCritical: Boolean(item.isCritical),
      };

      const marker = L.marker([item.lat, item.lng], markerOptions);

      // Build popup DOM safely via DOM APIs (no unsafe innerHTML with untrusted data)
      const container = document.createElement('div');
      container.style.minWidth = '210px';
      container.style.maxWidth = '270px';

      const subtitleEl = document.createElement('p');
      subtitleEl.textContent = item.popupSubtitle;
      subtitleEl.style.cssText =
        'margin:0 0 3px;font-family:"JetBrains Mono",monospace;font-size:11px;font-weight:600;color:#1D4ED8;';
      container.appendChild(subtitleEl);

      const titleEl = document.createElement('p');
      titleEl.textContent = item.popupTitle;
      titleEl.style.cssText =
        'margin:0 0 4px;font-size:12px;font-weight:700;color:#0F172A;line-height:1.35;';
      container.appendChild(titleEl);

      const metaEl = document.createElement('p');
      metaEl.textContent = item.popupMeta;
      metaEl.style.cssText =
        'margin:0 0 4px;font-size:11px;color:#475569;line-height:1.35;';
      container.appendChild(metaEl);

      const addrEl = document.createElement('p');
      addrEl.textContent = item.popupAddress;
      addrEl.style.cssText =
        'margin:0 0 4px;font-size:11px;color:#64748B;line-height:1.35;';
      container.appendChild(addrEl);

      const footerEl = document.createElement('p');
      footerEl.textContent = item.popupFooter;
      footerEl.style.cssText =
        'margin:0;font-family:"JetBrains Mono",monospace;font-size:10px;color:#64748B;';
      container.appendChild(footerEl);

      if (onActionClick) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = `${actionLabel} ->`;
        btn.style.cssText =
          'margin-top:8px;padding:0;border:0;background:transparent;color:#1D4ED8;font-size:11px;font-weight:700;cursor:pointer;';
        btn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          onActionClick(item.payload);
        });
        container.appendChild(btn);
      }

      marker.bindPopup(container, { maxWidth: 290 });
      return marker;
    });

    if (clusterGroup) {
      clusterGroup.addLayers(markers);
    } else {
      markers.forEach((m) => group.addLayer(m));
    }

    group.addTo(map);
    return () => {
      map.removeLayer(group);
    };
  }, [map, items, enabled, clustered, onActionClick, actionLabel]);

  return null;
}

// ============================================================================
// 3. Camera, Bounds, Click, & PostGIS Radius Helpers
// ============================================================================

export function LeafletCameraController({
  target,
}: {
  target: { lat: number; lng: number; zoom: number; nonce: number } | null;
}) {
  const map = useMap();

  useEffect(() => {
    if (!target) return;
    map.setView([target.lat, target.lng], target.zoom, { animate: true });
  }, [map, target]);

  return null;
}

export function LeafletBoundsFitter({
  points,
}: {
  points: Array<{ lat: number; lng: number }>;
}) {
  const map = useMap();

  useEffect(() => {
    if (points.length === 0) return;
    if (points.length === 1) {
      map.setView([points[0].lat, points[0].lng], 14, { animate: false });
      return;
    }
    const bounds = L.latLngBounds(points.map((p) => [p.lat, p.lng] as L.LatLngTuple));
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
  }, [map, points]);

  return null;
}

export function LeafletMapClickHandler({
  enabled,
  onMapClick,
}: {
  enabled: boolean;
  onMapClick: (lat: number, lng: number) => void;
}) {
  useMapEvents({
    click(e) {
      if (!enabled) return;
      onMapClick(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
    },
  });
  return null;
}
