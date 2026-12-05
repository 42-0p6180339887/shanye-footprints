import {validMapPoint} from './map-projection.mjs';

const dataBase = new URL('./data/', import.meta.url);
let manifestRequest;

async function readJson(path) {
  const response = await fetch(new URL(path, dataBase), {signal: AbortSignal.timeout(12000)});
  if (!response.ok) throw new Error('路线参考资料暂时无法打开');
  return response.json();
}

function readManifest() {
  if (!manifestRequest) {
    manifestRequest = readJson('semester-route-references.json').then(index => {
      if (!index || typeof index !== 'object' || Array.isArray(index) ||
          Object.entries(index).some(([id, entry]) => !validatedEntry(id, entry))) {
        throw new Error('路线参考资料索引格式异常');
      }
      return index;
    }).catch(error => {
      manifestRequest = null;
      throw error;
    });
  }
  return manifestRequest;
}

function validatedEntry(activityId, entry) {
  if (!/^act-[a-f0-9]{16}$/.test(activityId)) return null;
  if (!entry || !['track', 'map-image'].includes(entry.kind)) return null;
  if (entry.path !== `semester-route-references/${activityId}.json` ||
      typeof entry.title !== 'string' || typeof entry.sourceLabel !== 'string') return null;
  return entry;
}

export async function getRouteReference(activityId) {
  if (!/^act-[a-f0-9]{16}$/.test(activityId)) return null;
  return validatedEntry(activityId, (await readManifest())[activityId]);
}

export async function getReferenceKinds() {
  const index = await readManifest();
  return new Map(Object.entries(index).map(([id, entry]) => [id, entry.kind]));
}

export function mergeJourneyLocations(existingLocations, references) {
  const locations = {...existingLocations};
  for (const [id, entry] of Object.entries(references || {})) {
    if (validMapPoint(locations[id]) || validatedEntry(id, entry)?.kind !== 'track') continue;
    if (validMapPoint(entry.representativePoint)) {
      const {lat, lon} = entry.representativePoint;
      locations[id] = {lat, lon, source: 'reference-route'};
    }
  }
  return locations;
}

export async function getJourneyLocations(existingLocations = {}) {
  const references = await readManifest().catch(() => null);
  return mergeJourneyLocations(existingLocations, references);
}

export async function loadReferenceTrack(entry, activityId) {
  const track = await readJson(entry.path);
  if (track.activityId !== activityId || track.kind !== 'route' || !track.preview ||
      !Array.isArray(track.segments) || !track.segments.length) throw new Error('参考轨迹格式异常');
  return track;
}

export async function loadReferenceImage(entry) {
  const image = await readJson(entry.path);
  if (image.mime !== 'image/webp' || typeof image.data !== 'string' ||
      image.data.length > 8000000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) {
    throw new Error('路线计划图格式异常');
  }
  const header = atob(image.data.slice(0, 16));
  if (!header.startsWith('RIFF') || header.slice(8) !== 'WEBP') throw new Error('路线计划图格式异常');
  return 'data:image/webp;base64,' + image.data;
}
