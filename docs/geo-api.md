# Geo API (address search)

Backend proxy for address search. Clients (Nuxt app, Flutter app, CRM) call only these
endpoints; provider keys stay on the server.

Providers: **Geoapify** (primary, needs `GEOAPIFY_API_KEY`, free plan 3000 req/day) +
**Photon** (komoot, no key) + **Nominatim** (OSM, no key, max 1 req/s, fallback only:
search when the other two found nothing; reverse before Photon because it is
building-level). Geoapify and Photon are queried in parallel, results are merged,
deduplicated (40 m), filtered to the Almaty bbox, buildings first. Results are cached
in memory for 24 h. If no building is found, the house number is dropped and
street-level results are returned with `precise: false` — the client must then ask the
user to confirm the point on the map.

Both endpoints are public (no JWT). Responses are wrapped by the global interceptor:
`{ "data": ... }`.

## GET /api/v1/geo/search

| query | type | default |
|---|---|---|
| `q` | string, 2–200 chars | required |
| `lat`, `lng` | bias point | Almaty center |
| `limit` | 1–15 | 8 |
| `lang` | `ru` \| `kk` \| `en` | `ru` |

Response `data`: `GeoAddress[]`. 503 `geocoder_unavailable` if every provider failed.

## GET /api/v1/geo/reverse

`lat`, `lng` (required), `lang`. Response `data`: `GeoAddress | null`. The returned
`lat`/`lng` are the requested point (the pin), not the building centroid.

## GeoAddress

```json
{
  "lat": 43.2389,
  "lng": 76.8897,
  "displayName": "улица Абая 150, Бостандыкский район, Алматы",
  "street": "улица Абая",
  "houseNumber": "150",
  "district": "Бостандыкский район",
  "city": "Алматы",
  "precise": true,
  "source": "geoapify"
}
```

## Env

| var | default |
|---|---|
| `GEOAPIFY_API_KEY` | — (without it only Photon is used) |
| `PHOTON_BASE_URL` | `https://photon.komoot.io` |
| `NOMINATIM_BASE_URL` | `https://nominatim.openstreetmap.org` |
| `NOMINATIM_ENABLED` | `true` |
| `GEO_USER_AGENT` | `TapTamak/1.0 (address search)` |
| `GEO_TIMEOUT_MS` | `4000` |
| `GEO_CENTER_LAT` / `GEO_CENTER_LNG` | `43.238949` / `76.889709` |
| `GEO_BBOX` | `76.70,43.05,77.20,43.42` (minLng,minLat,maxLng,maxLat) |

Attribution: show "© OpenStreetMap contributors" (and "Powered by Geoapify" where the
results are displayed) — required by the providers' terms.
