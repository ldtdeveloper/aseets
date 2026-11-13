import { useEffect, type ReactNode } from 'react';
import { Circle, CircleMarker, MapContainer, Polygon, Popup, TileLayer, Tooltip, useMap, useMapEvents } from 'react-leaflet';
import type { LatLngBoundsExpression, LatLngExpression } from 'leaflet';
import 'leaflet/dist/leaflet.css';

/** Status of a tracked asset → colour and label, used on the map and in lists. */
export const FLEET_STATUS: Record<string, { label: string; color: string }> = {
  moving: { label: 'Moving', color: '#00999B' },
  idle: { label: 'Idling', color: '#D49B00' },
  stopped: { label: 'Stopped', color: '#4356B8' },
  offline: { label: 'Offline', color: '#8c8c8c' },
};

/** OpenStreetMap base map. `children` are markers, shapes, lines. */
export function BaseMap({ children, height = 520, center = [20.6, 78.9], zoom = 5 }: { children?: ReactNode; height?: number | string; center?: LatLngExpression; zoom?: number }) {
  return (
    <MapContainer center={center} zoom={zoom} style={{ height, width: '100%', borderRadius: 8 }} scrollWheelZoom>
      <TileLayer url="https://tile.openstreetmap.org/{z}/{x}/{y}.png" maxZoom={19}
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' />
      {children}
    </MapContainer>
  );
}

/** Zoom to show every point given, once they are known (and again when `key` changes). */
export function FitTo({ points, maxZoom = 15 }: { points: [number, number][]; maxZoom?: number }) {
  const map = useMap();
  const key = points.length ? `${points.length}:${points[0].join(',')}:${points.at(-1)!.join(',')}` : '';
  useEffect(() => {
    if (!points.length) return;
    if (points.length === 1) map.setView(points[0], Math.min(maxZoom, 14));
    else map.fitBounds(points as LatLngBoundsExpression, { padding: [30, 30], maxZoom });
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export function ClickHandler({ onClick }: { onClick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onClick(e.latlng.lat, e.latlng.lng) });
  return null;
}

export function GeofenceShape({ g, children }: { g: any; children?: ReactNode }) {
  const style = { color: g.color ?? '#4356B8', weight: 2, fillOpacity: 0.08, dashArray: g.active === false ? '4 4' : undefined };
  return g.shape === 'circle'
    ? <Circle center={[Number(g.center_lat), Number(g.center_lng)]} radius={Number(g.radius_m)} pathOptions={style}><Tooltip>{g.name}</Tooltip>{children}</Circle>
    : <Polygon positions={g.polygon} pathOptions={style}><Tooltip>{g.name}</Tooltip>{children}</Polygon>;
}

/** A tracked asset: a dot in its status colour, with a label and a popup. */
export function AssetDot({ a, popup, selected, onClick }: { a: any; popup?: ReactNode; selected?: boolean; onClick?: () => void }) {
  const s = FLEET_STATUS[a.status] ?? FLEET_STATUS.offline;
  return (
    <CircleMarker center={[a.lat, a.lng]} radius={selected ? 11 : 8} eventHandlers={onClick ? { click: onClick } : undefined}
      pathOptions={{ color: '#fff', weight: 2, fillColor: s.color, fillOpacity: 1 }}>
      <Tooltip direction="top" offset={[0, -8]}>{a.asset_no} · {s.label}{a.status === 'moving' ? ` · ${Math.round(a.speed_kmh)} km/h` : ''}</Tooltip>
      {popup && <Popup>{popup}</Popup>}
    </CircleMarker>
  );
}

export function StatusLegend({ counts }: { counts?: Record<string, number> }) {
  return (
    <div className="chart-legend" style={{ justifyContent: 'flex-start' }}>
      {Object.entries(FLEET_STATUS).map(([k, s]) => (
        <span key={k}><span className="dot" style={{ background: s.color }} />{s.label}{counts ? <b> {counts[k] ?? 0}</b> : null}</span>
      ))}
    </div>
  );
}
