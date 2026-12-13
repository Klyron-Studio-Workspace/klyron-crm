/** Where the lead finder looks for shops. Boxes are degrees. To add a city, add a line. */
export const AREAS = {
  karachi: { label: "Karachi", country: "PK", west: 66.9, south: 24.75, east: 67.25, north: 25.05 },
  london: { label: "London", country: "GB", west: -0.52, south: 51.28, east: 0.34, north: 51.7 },
  manchester: { label: "Manchester", country: "GB", west: -2.75, south: 53.33, east: -1.9, north: 53.7 },
  birmingham: { label: "Birmingham", country: "GB", west: -2.2, south: 52.35, east: -1.6, north: 52.65 },
  leeds: { label: "Leeds", country: "GB", west: -1.95, south: 53.6, east: -1.3, north: 53.95 },
  new_york: { label: "New York", country: "US", west: -74.26, south: 40.49, east: -73.7, north: 40.92 },
  los_angeles: { label: "Los Angeles", country: "US", west: -118.67, south: 33.7, east: -118, north: 34.34 },
  chicago: { label: "Chicago", country: "US", west: -87.94, south: 41.64, east: -87.5, north: 42.03 },
  houston: { label: "Houston", country: "US", west: -95.8, south: 29.5, east: -95, north: 30.1 },
} as const
export type AreaKey = keyof typeof AREAS
export const isArea = (value: unknown): value is AreaKey => typeof value === "string" && Object.hasOwn(AREAS, value)

export const COUNTRIES: Record<string, string> = { PK: "Pakistan", GB: "United Kingdom", US: "United States" }

/** "London, United Kingdom", for menus */
export const areaItems = Object.entries(AREAS).map(([value, a]) => ({ value, label: `${a.label}, ${COUNTRIES[a.country]}` }))
