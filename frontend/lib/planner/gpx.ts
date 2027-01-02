import { savedSportOf, type Ride, type SavedSport } from '@/lib/planner/sports';

const TYPE: Record<SavedSport, string> = {
  road: 'cycling', gravel: 'gravel_cycling', mtb: 'mountain_biking', offroad: 'gravel_cycling', running: 'running',
};

const escapeXml = (text: string) => text
  // Characters XML 1.0 has no way to write: a file with one cannot be opened.
  // eslint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The drawing as a GPX track. `coords`: [lon, lat] or [lon, lat, altitude]. */
export function planToGpx(name: string, ride: Ride, coords: number[][]): string {
  const points = coords.map(([lon, lat, ele]) => (
    `      <trkpt lat="${lat}" lon="${lon}">${ele === undefined ? '' : `<ele>${ele}</ele>`}</trkpt>`));
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Chemins Communs" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${escapeXml(name)}</name></metadata>
  <trk>
    <name>${escapeXml(name)}</name>
    <type>${TYPE[savedSportOf(ride)]}</type>
    <trkseg>
${points.join('\n')}
    </trkseg>
  </trk>
</gpx>
`;
}

/** A file name every phone, watch and GPS accepts. */
export function gpxFileName(name: string): string {
  const plain = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${plain.slice(0, 60) || 'itineraire'}.gpx`;
}
