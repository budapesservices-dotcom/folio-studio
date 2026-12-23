/** Shared SVG identifier normalization for canvas and thumbnail renderers. */
export function sanitizeMaskIdSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}
