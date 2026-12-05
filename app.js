import {validateActivities, validateDocuments, displayActivityName as displayName, dateInfo, seasonForDate, ACTIVITY_SEASONS, selectActivities, activityResourceLabels, pointAtProgress} from './lib.mjs';
import {parseGPX, drawProfile} from './gpx.mjs';
import {Route3D} from './route-3d.mjs';
import {getTrackPreview, getPreviewActivityIds, trackRequest, prepareSavedTrack} from './track-client.mjs';
import {getRouteReference, getReferenceKinds, loadReferenceTrack, loadReferenceImage} from './route-references.mjs';
import {ROUTE_MANAGER_URL} from './site-config.mjs';
import {renderJourneyMap} from './journey-map.mjs';
import {initializePortal, recentConfirmedActivities, renderRecentActivities, showRecentError} from './portal.mjs';

initializePortal();

const $ = id => document.getElementById(id);
const text = (tag, value, cls) => { const el = document.createElement(tag); el.textContent = value; if (cls) el.className = cls; return el; };
let activities = [], activeActivity = null, visibleLimit = 30, selectedSeason = '';
const resources = {documents: null, previewIds: null, referenceKinds: null};
let resourcesLoading = false;
let routeState = null, currentTrack = null, routeView = '3d', scene = null;
let referenceEntry = null, referenceTrack = null, cloudTrack = null;
let preferReference = false, showingReference = false;
let map, trackLayer, movingMarker, generation = 0, busy = false, displayedTrackId = null, acceptedRevision = -1, leafletStyleRequest, leafletScriptRequest;
let animation = null, lastFrame = null, playbackPosition = 0;
let documentObserver = null;
let activityReturnHash = '';

function statusLabel(row) { return row.status === '仅有计划证据' ? '仅有活动计划' : row.status === '待核对' ? '是否成行不详' : ''; }
function formatDate(activity) { const d = dateInfo(activity.date); return d.complete && !d.range ? `${d.year}.${d.month}.${d.day}` : activity.date || '日期未注明'; }
function readFilterUrl() {
  const params = new URL(location.href).searchParams;
  $('has-route-filter').checked = params.get('route') === '1';
  $('has-document-filter').checked = params.get('doc') === '1';
  $('search-input').value = params.get('q') || '';
  for (const [param, id] of [['year','year-filter'], ['type','type-filter']]) {
    const value = params.get(param) || '';
    $(id).value = [...$(id).options].some(option => option.value === value) ? value : '';
  }
  const season = params.get('season');
  selectedSeason = Object.hasOwn(ACTIVITY_SEASONS, season) ? season : '';
}
function syncFilterUrl() {
  const url = new URL(location.href);
  for (const [key, value] of Object.entries({q:$('search-input').value, year:$('year-filter').value, type:$('type-filter').value, season:selectedSeason,
    route: $('has-route-filter').checked ? '1' : '', doc: $('has-document-filter').checked ? '1' : ''})) {
    if (value.trim()) url.searchParams.set(key, value); else url.searchParams.delete(key);
  }
  if (url.href !== location.href) history.replaceState(null, '', url.pathname + url.search + url.hash);
}
function updateFilters() { syncFilterUrl(); renderActivities(true); }

async function fetchDocuments() {
  const response = await fetch(new URL('data/activity-documents.json', import.meta.url), {signal: AbortSignal.timeout(10000)});
  if (!response.ok) throw new Error('原文索引暂时无法加载');
  return response.json();
}

async function loadResourceIndexes(retryDocuments = false) {
  if (resourcesLoading) return;
  resourcesLoading = true;
  renderActivities();
  const requests = [];
  if (retryDocuments && !resources.documents) {
    requests.push(fetchDocuments().then(data => { resources.documents = validateDocuments(data, activities); }));
  }
  if (!resources.previewIds) requests.push(getPreviewActivityIds().then(ids => { resources.previewIds = ids; }));
  if (!resources.referenceKinds) requests.push(getReferenceKinds().then(kinds => { resources.referenceKinds = kinds; }));
  await Promise.allSettled(requests);
  resourcesLoading = false;
  renderActivities();
}

function renderActivities(reset = false) {
  if (reset) visibleLimit = 30;
  const hasRoute = $('has-route-filter').checked, hasDocument = $('has-document-filter').checked;
  const filters = {query:$('search-input').value,year:$('year-filter').value,type:$('type-filter').value,hasRoute,hasDocument};
  const rows = selectActivities(activities, {...filters, season:selectedSeason}, resources);
  const unknown = selectActivities(activities, filters, resources).filter(row => !seasonForDate(row.date)).length;
  const incomplete = (hasRoute && !(resources.previewIds && resources.referenceKinds)) || (hasDocument && !resources.documents);
  const count = incomplete && !rows.length ? '符合条件的活动数待核实' : `${incomplete ? '已确认 ' : ''}${rows.length} 个活动`;
  $('result-count').textContent = count + (selectedSeason ? ` · ${ACTIVITY_SEASONS[selectedSeason]}` : '');
  const missing = [];
  if (!resources.documents) missing.push('活动原文');
  if (!resources.previewIds) missing.push('路线预览');
  if (!resources.referenceKinds) missing.push('参考路线和计划图');
  $('resource-index-notice').hidden = !missing.length || (resourcesLoading && !incomplete);
  $('resource-index-message').textContent = missing.length
    ? `${missing.join('、')}${resourcesLoading ? '正在加载。' : '索引暂时无法加载，当前仅展示已核实的资料。'}` : '';
  $('retry-resource-indexes').hidden = resourcesLoading || !missing.length;
  $('season-unknown').hidden = !unknown || incomplete;
  $('season-unknown').textContent = unknown ? `${selectedSeason ? '另有 ' : ''}${unknown} 个活动日期不详，${selectedSeason ? '未归入季节' : '保留在全部季节'}` : '';
  $('season-filter').value = selectedSeason;
  $('empty-state').hidden = rows.length > 0 || incomplete;
  $('load-more').hidden = rows.length <= visibleLimit;
  const fragment = document.createDocumentFragment();
  let lastYear, yearRows;
  for (const activity of rows.slice(0, visibleLimit)) {
    const date = dateInfo(activity.date), year = date.year || '年份未注明';
    if (year !== lastYear) {
      const group = text('section','', 'year-group');
      group.append(text('h3',year,'timeline-year')); yearRows = text('div','','year-rows'); group.append(yearRows); fragment.append(group); lastYear = year;
    }
    const button = text('button','','activity-row'); button.type = 'button'; button.dataset.status = activity.status;
    const labels = activityResourceLabels(activity.id, resources);
    button.setAttribute('aria-label', [`查看活动：${activity.name}`, ...labels].join('，'));
    const dateCell = text('span','','activity-date'); dateCell.append(text('strong',date.day || '—'),text('small',date.month ? `${date.month} 月` : '日期未注明'));
    const body = text('span','','activity-body'); body.append(text('span',displayName(activity),'activity-title'));
    const meta = text('span',[activity.location, !date.complete || date.range ? activity.date : ''].filter(Boolean).join(' · '),'activity-meta');
    if (statusLabel(activity)) meta.append(text('span',statusLabel(activity),'status-note'));
    body.append(meta);
    if (labels.length) body.append(text('span', labels.join(' · '), 'activity-resources'));
    button.append(dateCell,body,text('span',activity.type === '未分类' ? '山野活动' : activity.type,'activity-type'),text('span','↗','activity-arrow'));
    button.addEventListener('click',()=>openActivity(activity)); yearRows.append(button);
  }
  $('activity-list').replaceChildren(fragment);
}

async function openActivity(activity, updateHash = true, {preferPlanReference = false} = {}) {
  const token = ++generation; pausePlayback(); activeActivity = activity; routeState = null; acceptedRevision = -1;
  referenceEntry = referenceTrack = cloudTrack = null;
  preferReference = preferPlanReference;
  showingReference = false;
  $('route-sources').hidden = true;
  resetReferenceMap();
  documentObserver?.disconnect(); documentObserver = null;
  $('detail-year').textContent = dateInfo(activity.date).year || '往期活动';
  $('detail-kicker').textContent = activity.type === '未分类' ? '山野活动' : activity.type;
  $('detail-title').textContent = displayName(activity);
  $('detail-meta').textContent = [formatDate(activity),activity.location,statusLabel(activity)].filter(Boolean).join('　·　');
  $('route-activity-name').textContent = displayName(activity);
  const doc = resources.documents?.[activity.id];
  $('document-link').hidden = !doc;
  $('document-viewer').hidden = !doc; $('document-missing').hidden = Boolean(doc) || !resources.documents;
  $('document-heading').textContent = doc?.kind || '活动文档';
  $('document-frame').removeAttribute('src');
  const startDocument = ()=>{
    if(!doc || token!==generation || documentObserver || $('document-frame').hasAttribute('src'))return;
    if(!('IntersectionObserver' in window)){$('document-frame').src=doc.url;return;}
    documentObserver=new IntersectionObserver(entries=>{
      if(token!==generation)return;
      if(entries.some(entry=>entry.isIntersecting)){
        $('document-frame').src=doc.url;
        documentObserver.disconnect();documentObserver=null;
      }
    },{root:$('activity-dialog'),rootMargin:'0px 0px -25% 0px',threshold:0});
    documentObserver.observe($('document-viewer'));
  };
  if (doc) {
    $('document-link').href = doc.url; $('document-link').title = doc.title;
    $('document-frame').title = `${displayName(activity)} · 飞书${doc.kind}`;
  } else { $('document-link').removeAttribute('href'); $('document-frame').removeAttribute('src'); }
  $('document-note').textContent = doc ? '无法显示时，可在飞书打开。' : resources.documents ? '' : '原文索引暂未加载，可返回活动列表重试。';
  clearScene();
  if (!$('activity-dialog').open) {
    activityReturnHash = location.hash.startsWith('#activity=') ? '' : location.hash;
    $('activity-dialog').showModal();
  }
  $('activity-dialog').scrollTop = 0;
  if (updateHash) history.replaceState(null,'',`#activity=${encodeURIComponent(activity.id)}`);
  $('route-status').textContent = '正在加载路线…'; setBusy(true);
  const referenceRequest = loadActivityReference(activity.id, token);
  let cloudPhase = 'pending';
  const previewRequest=getTrackPreview(activity.id).then(preview=>{
    if(!preview || token!==generation || cloudPhase==='resolved' || acceptedRevision>=0) return;
    routeState=preview.state; cloudTrack=preview.track; displayRoute(); renderVersions(); setBusy(false);
    if(cloudPhase==='failed' && !showingReference) $('route-status').textContent += ' · 更新暂不可用';
  }).catch(()=>{});
  // Observe only after the local preview has established the layout. An off-screen
  // editor can take focus and scroll past the route if it is loaded prematurely.
  Promise.all([previewRequest, referenceRequest]).finally(()=>{
    if(currentTrack || cloudPhase!=='resolved' || !routeState?.currentId)startDocument();
  });
  try { const state = await trackRequest(activity.id); cloudPhase='resolved'; if (token === generation) await acceptState(state,token); }
  catch (error) { cloudPhase='failed'; if (token === generation && !showingReference && referenceEntry?.kind!=='map-image') $('route-status').textContent = currentTrack ? '当前为已保存路线，更新暂不可用。' : '路线暂时无法加载，请稍后重试。'; }
  finally { if (token === generation){setBusy(false);Promise.all([previewRequest, referenceRequest]).finally(startDocument);} }
}

async function loadActivityReference(id, token) {
  try {
    const entry = await getRouteReference(id);
    if (!entry || token !== generation) return;
    referenceEntry = entry;
    if (entry.kind === 'map-image') {
      $('reference-map').hidden = false;
      $('reference-map-info').textContent = [entry.title, entry.sourceLabel, entry.sourceId && '两步路 ' + entry.sourceId].filter(Boolean).join(' · ');
      $('reference-map-image').alt = entry.title + '路线计划原图';
      if (!currentTrack) $('route-status').textContent = '可展开查看路线计划原图。';
      if (preferReference) $('reference-map').open = true;
      return;
    }
    const saved = await loadReferenceTrack(entry, id);
    if (token !== generation) return;
    referenceTrack = saved;
    displayRoute();
  } catch {
    if (token === generation && referenceEntry?.kind === 'track' && !currentTrack) {
      $('route-status').textContent = '计划参考轨迹暂时无法加载，请稍后重试。';
    }
  }
}

function resetReferenceMap() {
  $('reference-map').hidden = true;
  $('reference-map').open = false;
  $('reference-map-image').removeAttribute('src');
  $('reference-map-image').hidden = true;
  $('reference-map-status').textContent = '';
  $('reference-map-viewport').classList.remove('is-zoomed');
  $('reference-map-zoom').hidden = true;
  $('reference-map-zoom').textContent = '放大原图';
  $('reference-map-zoom').setAttribute('aria-pressed','false');
}

$('reference-map').addEventListener('toggle', async () => {
  if (!$('reference-map').open || referenceEntry?.kind !== 'map-image' || $('reference-map-image').hasAttribute('src')) return;
  const token = generation, entry = referenceEntry, image = $('reference-map-image');
  $('reference-map-status').textContent = '正在加载原图…';
  try {
    const src = await loadReferenceImage(entry);
    if (token !== generation) return;
    image.src = src;
    await image.decode();
    if (token !== generation) return;
    image.hidden = $('reference-map-zoom').hidden = false;
    $('reference-map-status').textContent = '';
  } catch {
    if (token !== generation) return;
    image.removeAttribute('src');
    $('reference-map-status').textContent = '原图暂时无法加载，收起后重新展开可重试。';
  }
});
$('reference-map-zoom').addEventListener('click', () => {
  const zoomed = $('reference-map-viewport').classList.toggle('is-zoomed');
  $('reference-map-zoom').setAttribute('aria-pressed', String(zoomed));
  $('reference-map-zoom').textContent = zoomed ? '适应宽度' : '放大原图';
});
$('route-source-current').addEventListener('click', () => { preferReference = false; displayRoute(); });
$('route-source-reference').addEventListener('click', () => { preferReference = true; displayRoute(); });

function displayRoute() {
  const useReference = Boolean(referenceTrack && (preferReference || !cloudTrack));
  const saved = useReference ? referenceTrack : cloudTrack;
  $('route-sources').hidden = !(referenceTrack && cloudTrack);
  $('route-source-current').setAttribute('aria-pressed', String(!useReference));
  $('route-source-reference').setAttribute('aria-pressed', String(useReference));
  if (!saved) {
    showingReference = false;
    clearScene();
    if (referenceEntry?.kind === 'map-image') $('route-status').textContent = '可展开查看路线计划原图。';
    return;
  }
  if (!currentTrack || showingReference !== useReference || displayedTrackId !== saved.id) {
    showTrack(prepareSavedTrack(saved));
  }
  showingReference = useReference;
  displayedTrackId = saved.id;
  const referenceLabel = referenceEntry?.sourceLabel || '';
  $('route-status').textContent = useReference
    ? [referenceEntry.title, referenceLabel.includes('计划参考') ? referenceLabel : '计划参考 · ' + referenceLabel].join(' · ')
    : `${saved.name} · ${saved.kind === 'route' ? '计划路线' : 'GPX 轨迹'}`;
  $('upload-label').textContent = cloudTrack ? '补充 / 管理轨迹' : '上传轨迹';
  $('play-route').disabled = $('route-progress').disabled = false;
}

function setBusy(value) {
  busy = value; $('gpx-input').disabled = value;
  $('upload-track').disabled = value;
  $('play-route').disabled = value || !currentTrack;
  $('route-progress').disabled = value || !currentTrack;
  $('clear-route').disabled = value || !routeState?.canUndo;
  document.querySelectorAll('.restore-version').forEach(button=>button.disabled = value || button.dataset.version === routeState?.currentId);
}
function clearScene() {
  pausePlayback(); currentTrack = null; displayedTrackId = null; scene?.setTrack(null);
  delete $('route-three').dataset.previewPoints;
  if (trackLayer) map?.removeLayer(trackLayer); if (movingMarker) map?.removeLayer(movingMarker);
  trackLayer = movingMarker = null; $('route-three-wrap').hidden = $('route-map').hidden = true;
  $('activity-route').hidden = true; $('route-tabs').hidden = true; $('profile-section').hidden = true;
  $('route-distance').textContent = $('route-elevation').textContent = '—';
  $('route-progress').value = 0; $('route-progress').removeAttribute('aria-valuetext'); $('playback-position').textContent = '0.0 / 0.0 km';
  $('gpx-input').value = ''; $('upload-label').textContent = '上传轨迹';
  $('route-profile').replaceChildren(); $('route-status').textContent = '暂无轨迹';
  $('route-versions')?.replaceChildren();
}
async function acceptState(state, token = generation) {
  if (token !== generation || state.activityId !== activeActivity?.id || state.revision<acceptedRevision) return;
  acceptedRevision=state.revision;
  routeState = state; renderVersions();
  if (!state.currentId) { cloudTrack = null; displayRoute(); renderVersions(); return; }
  if (state.currentId === cloudTrack?.id) {
    displayRoute();
    return;
  }
  if (cloudTrack) { cloudTrack = null; displayRoute(); renderVersions(); }
  const saved = await trackRequest(state.activityId,`/${encodeURIComponent(state.currentId)}`);
  if (token !== generation || state.revision!==acceptedRevision || state.currentId!==routeState?.currentId) return;
  cloudTrack = saved;
  displayRoute();
  renderVersions();
}
function renderVersions() {
  const host = $('route-versions'); if (!host) return; host.replaceChildren();
  if (!routeState?.versions.length) return;
  const disclosure = document.createElement('details');
  disclosure.append(text('summary',`路线版本（${routeState.versions.length}）`));
  routeState.versions.forEach(version=>{
    const row = text('div','','version-row');
    const info = text('span','','version-info');
    info.append(text('strong',version.name),text('small',`${new Date(version.createdAt).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})}`));
    const button = text('button',version.id === routeState.currentId ? '展示中' : ROUTE_MANAGER_URL ? '切换 ↗' : '恢复','restore-version');
    button.type = 'button'; button.dataset.version = version.id; button.disabled = busy || version.id === routeState.currentId;
    button.addEventListener('click',()=>changeVersion('/restore',{versionId:version.id,expectedRevision:routeState.revision}));
    row.append(info,button); disclosure.append(row);
  }); host.append(disclosure);
  $('clear-route').disabled = busy || !routeState.canUndo;
}
function showTrack(track) {
  pausePlayback(); currentTrack = track;
  $('activity-route').hidden = false; $('route-tabs').hidden = false;
  if (!scene) scene = new Route3D($('route-three'));
  scene.setTrack(track); scene.reset(); setRouteView('3d');
  $('route-three').dataset.previewPoints=String(track.points.length);
  $('route-distance').textContent = `${(track.distance/1000).toFixed(2)} km`;
  $('route-elevation').textContent = track.minElevation === null ? '无海拔' : `${Math.round(track.minElevation)}–${Math.round(track.maxElevation)} m`;
  document.querySelector('.scene-help').textContent = track.points.some(point=>point.ele === null) ? '拖动旋转 · 虚线：无海拔记录' : '拖动旋转';
  $('profile-section').hidden = track.minElevation === null;
  drawProfile($('route-profile'),track);
  $('route-progress').value = 0; updatePosition();
  if (trackLayer) map?.removeLayer(trackLayer); if (movingMarker) map?.removeLayer(movingMarker); trackLayer = movingMarker = null;
}
function setRouteView(view) {
  routeView = view; $('route-three-wrap').hidden = !currentTrack || view !== '3d'; $('route-map').hidden = !currentTrack || view !== 'map';
  document.querySelectorAll('[data-route-view]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.routeView === view)));
  if (view === 'map' && currentTrack) {
    const token=generation;
    initializeMap(token).catch(()=>{if(token===generation && routeView==='map') $('route-status').textContent='地图暂时未加载，可切回 3D 查看路线。';});
  }
}
function ensureLeaflet() {
  if(!leafletStyleRequest) leafletStyleRequest=new Promise((resolve,reject)=>{
    const link=document.createElement('link');link.rel='stylesheet';link.href=new URL('./vendor/leaflet/leaflet.css',import.meta.url);
    link.onload=resolve;link.onerror=()=>{link.remove();reject(new Error('Map style unavailable'));};document.head.append(link);
  }).catch(error=>{leafletStyleRequest=null;throw error;});
  if(!leafletScriptRequest) leafletScriptRequest=window.L ? Promise.resolve() : new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src=new URL('./vendor/leaflet/leaflet.js',import.meta.url);
    script.onload=resolve;script.onerror=()=>{script.remove();reject(new Error('Map unavailable'));};document.head.append(script);
  }).catch(error=>{leafletScriptRequest=null;throw error;});
  return Promise.all([leafletStyleRequest,leafletScriptRequest]);
}
async function initializeMap(token=generation) {
  await ensureLeaflet();
  if(token!==generation || routeView!=='map' || !currentTrack) return;
  if (!map) {
    map = L.map('route-map',{scrollWheelZoom:false,preferCanvas:true}).setView([39.96,116.25],8);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a>'}).addTo(map);
  }
  requestAnimationFrame(()=>{
    if(token!==generation || routeView!=='map' || !currentTrack) return;
    map.invalidateSize();
    if (!trackLayer) {
      trackLayer = L.featureGroup(currentTrack.segments.map(segment=>{
        const stride = Math.max(1,Math.ceil(segment.length/10000));
        return L.polyline(segment.filter((_,i)=>i%stride===0||i===segment.length-1).map(p=>[p.lat,p.lon]),{color:'#785486',weight:4});
      })).addTo(map);
      const p = pointAtProgress(currentTrack,Number($('route-progress').value)/1000);
      movingMarker = L.circleMarker([p.lat,p.lon],{radius:6,color:'#fff',weight:2,fillColor:'#61496e',fillOpacity:1}).addTo(map);
      map.fitBounds(trackLayer.getBounds(),{padding:[30,30],maxZoom:16});
    }
  });
}
function updatePosition() {
  if (!currentTrack) return;
  const progress = Number($('route-progress').value)/1000, point = pointAtProgress(currentTrack,progress);
  scene?.setProgress(progress); movingMarker?.setLatLng([point.lat,point.lon]);
  $('route-progress').setAttribute('aria-valuetext',`${Math.round(progress*100)}%，${(currentTrack.distance*progress/1000).toFixed(1)} 公里`);
  $('playback-position').textContent = `${(currentTrack.distance*progress/1000).toFixed(1)} / ${(currentTrack.distance/1000).toFixed(1)} km`;
  const cursor = $('profile-cursor'); if (cursor) {cursor.setAttribute('x1',String(5+progress*990));cursor.setAttribute('x2',String(5+progress*990));}
}
function pausePlayback() { if (animation) cancelAnimationFrame(animation); animation = lastFrame = null; $('play-route').textContent = '沿路走一遍 ▷'; $('play-route').setAttribute('aria-pressed','false'); }
function animate(timestamp) { if (!currentTrack) return; if (lastFrame !== null) playbackPosition = Math.min(1000,playbackPosition+(timestamp-lastFrame)/25); lastFrame=timestamp; $('route-progress').value=playbackPosition; updatePosition(); if(playbackPosition>=1000) pausePlayback(); else animation=requestAnimationFrame(animate); }
async function uploadTrack(file) {
  if (!file || !activeActivity || busy) return;
  const token=generation,activityId=activeActivity.id; pausePlayback(); setBusy(true);
  try {
    if (file.size>12*1024*1024) throw new Error('文件超过 12 MB，请先精简轨迹点');
    const parsed=parseGPX(await file.text());
    if (token!==generation) return;
    const segments=parsed.segments.map(segment=>segment.map(({lat,lon,ele})=>({lat,lon,ele})));
    $('route-status').textContent='正在上传轨迹…';
    const state=await trackRequest(activityId,'',{name:file.name,kind:parsed.kind,segments,requestId:crypto.randomUUID()});
    if(token===generation) await acceptState(state,token);
  } catch(error) {
    if(token===generation) {
      try {const state=await trackRequest(activityId);if(token===generation) await acceptState(state,token);} catch {}
      if(token===generation) $('route-status').textContent=`${error.message}。请核对当前展示的路线。`;
    }
  } finally {if(token===generation){setBusy(false);$('gpx-input').value='';}}
}
async function changeVersion(suffix,body) {
  if(ROUTE_MANAGER_URL){openRouteManager();return;}
  if(busy||!activeActivity)return; const token=generation, id=activeActivity.id; setBusy(true);pausePlayback();
  try {const state=await trackRequest(id,suffix,body); if(token===generation)await acceptState(state,token);}
  catch(error){if(token===generation){try{const state=await trackRequest(id);if(token===generation)await acceptState(state,token);}catch{} if(token===generation)$('route-status').textContent=`${error.message}。`;}}
  finally{if(token===generation)setBusy(false);}
}

$('close-dialog').addEventListener('click',()=>$('activity-dialog').close());
$('activity-dialog').addEventListener('close',()=>{generation++; pausePlayback(); activeActivity=null; documentObserver?.disconnect();documentObserver=null; $('document-frame').removeAttribute('src'); if(location.hash.startsWith('#activity='))history.replaceState(null,'',location.pathname+location.search+activityReturnHash);});
$('activity-dialog').addEventListener('click',event=>{if(event.target===$('activity-dialog')){const r=$('activity-dialog').getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)$('activity-dialog').close();}});
$('gpx-input').addEventListener('change',event=>uploadTrack(event.target.files?.[0]));
$('clear-route').addEventListener('click',()=>changeVersion('/undo',{expectedRevision:routeState?.revision}));
$('play-route').addEventListener('click',()=>{if(animation){pausePlayback();return;}if(!currentTrack)return;if(Number($('route-progress').value)>=1000)$('route-progress').value=0;playbackPosition=Number($('route-progress').value);$('play-route').textContent='暂停 Ⅱ';$('play-route').setAttribute('aria-pressed','true');animation=requestAnimationFrame(animate);});
$('route-progress').addEventListener('input',()=>{pausePlayback();updatePosition();});
for(const id of ['search-input','year-filter','type-filter'])$(id).addEventListener('input',updateFilters);
for (const id of ['has-route-filter', 'has-document-filter']) $(id).addEventListener('change', updateFilters);
$('retry-resource-indexes').addEventListener('click', () => loadResourceIndexes(true));
$('season-filter').addEventListener('change', () => {selectedSeason = $('season-filter').value; updateFilters();});
document.querySelector('.filters').addEventListener('submit',event=>event.preventDefault());
$('reset-filters').addEventListener('click',()=>{
  $('search-input').value=$('year-filter').value=$('type-filter').value=selectedSeason='';
  $('has-route-filter').checked=$('has-document-filter').checked=false;
  updateFilters();
});
$('load-more').addEventListener('click',()=>{visibleLimit+=30;renderActivities();});
document.querySelectorAll('[data-route-view]').forEach(button=>button.addEventListener('click',()=>setRouteView(button.dataset.routeView)));
$('rotate-left').addEventListener('click',()=>scene?.rotate(-.22,0));$('rotate-right').addEventListener('click',()=>scene?.rotate(.22,0));
$('zoom-in').addEventListener('click',()=>scene?.zoom(1.2));$('zoom-out').addEventListener('click',()=>scene?.zoom(1/1.2));$('reset-camera').addEventListener('click',()=>scene?.reset());
function openRouteManager() {
  if(!activeActivity || busy) return;
  const url=new URL(ROUTE_MANAGER_URL);url.searchParams.set('activity',activeActivity.id);url.searchParams.set('title',displayName(activeActivity));
  window.open(url.href,'_blank','noopener,noreferrer');
  $('route-status').textContent='在飞书页面上传或恢复路线，完成后回到这里即可查看。';
}
$('upload-track').addEventListener('click',()=>{if(!busy){if(ROUTE_MANAGER_URL)openRouteManager();else $('gpx-input').click();}});
if(ROUTE_MANAGER_URL){$('gpx-input').hidden=true;$('clear-route').textContent='切换与恢复路线 ↗';}
let lastRefresh=0;
window.addEventListener('focus',async()=>{
  if(!ROUTE_MANAGER_URL||!activeActivity||busy||Date.now()-lastRefresh<1500)return;
  lastRefresh=Date.now();const token=generation;setBusy(true);
  try{const state=await trackRequest(activeActivity.id);if(token===generation&&(state.revision!==routeState?.revision||state.currentId!==(cloudTrack?.id??null)))await acceptState(state,token);}
  catch(error){if(token===generation&&!showingReference&&referenceEntry?.kind!=='map-image')$('route-status').textContent=error.message;}
  finally{if(token===generation)setBusy(false);}
});
document.addEventListener('visibilitychange',()=>{if(document.hidden)pausePlayback();});
window.addEventListener('hashchange',()=>{const id=new URLSearchParams(location.hash.slice(1)).get('activity');const row=activities.find(a=>a.id===id);if(row&&row.id!==activeActivity?.id)openActivity(row,false);});
window.addEventListener('popstate',()=>{readFilterUrl();renderActivities(true);});
try {
  const [a, documentIndex] = await Promise.all([fetch(new URL('data/activities.json',import.meta.url)), fetchDocuments().catch(() => null)]);
  if(!a.ok) throw new Error('活动页面暂时没有加载出来');
  activities = validateActivities(await a.json());
  try { resources.documents = validateDocuments(documentIndex, activities); }
  catch { resources.documents = null; }
  $('stat-count').textContent=activities.length;
  const years=[...new Set(activities.map(row=>dateInfo(row.date).year).filter(Boolean))].sort().reverse();
  $('stat-span').textContent=years.length?`${years.at(-1)} — ${years[0]}`:'';
  years.forEach(year=>$('year-filter').append(new Option(year,year)));
  if(activities.some(row=>!dateInfo(row.date).year))$('year-filter').append(new Option('年份未注明','unknown'));
  [...new Set(activities.map(row=>row.type))].sort((a,b)=>a.localeCompare(b,'zh-CN')).forEach(type=>$('type-filter').append(new Option(type==='未分类'?'其他活动':type,type)));
  readFilterUrl(); syncFilterUrl();
  const loadingIndexes = loadResourceIndexes();
  const now = new Date();
  renderRecentActivities(activities, openActivity, now);
  renderJourneyMap(selectActivities(activities).filter(row=>dateInfo(row.date).complete).slice(0,10),openActivity);
  const [latest] = recentConfirmedActivities(activities, now);
  if (latest) {
    const link = $('latest-activity');
    link.textContent = `最近成行 · ${displayName(latest)} ↗`;
    link.href = `#activity=${latest.id}`;
    link.addEventListener('click', event => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openActivity(latest);
    });
  }
  const id=new URLSearchParams(location.hash.slice(1)).get('activity'), selected=activities.find(row=>row.id===id);if(selected)openActivity(selected,false);
  await loadingIndexes;
}catch(error){showRecentError();$('load-error').hidden=false;$('load-error').textContent='活动暂时无法加载，请刷新后再试。';$('result-count').textContent='暂时无法打开活动';}
