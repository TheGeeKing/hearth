// Showing and opening a place.
import type { GeoPoint } from "./api";

/** `48.8566, 2.3522 (±20 m)`. */
export function formatPoint(p: GeoPoint): string {
  const coords = `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}`;
  return p.accuracy ? `${coords} (±${Math.round(p.accuracy)} m)` : coords;
}

/** OpenStreetMap, which doesn't track visitors: the place on a map in the browser. */
export const mapUrl = (p: GeoPoint) =>
  `https://www.openstreetmap.org/?mlat=${p.lat}&mlon=${p.lon}#map=16/${p.lat}/${p.lon}`;
