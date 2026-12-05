import {selectActivities, dateInfo, displayActivityName} from './lib.mjs';

const element = (tag, value, className) => {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
};

const beijingCalendar = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});

function beijingDay(now) {
  // dateInfo encodes the printed calendar day at UTC midnight for comparison.
  const parts = Object.fromEntries(beijingCalendar.formatToParts(now).map(({type, value}) => [type, value]));
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day));
}

export function recentConfirmedActivities(rows, now = new Date()) {
  const today = beijingDay(now);
  return selectActivities(rows.filter(row => {
    const date = dateInfo(row.date);
    return row.status === '存在成行证据' && date.complete && date.sort <= today;
  }));
}

export function upcomingPlans(rows, now = new Date()) {
  const today = beijingDay(now);
  return rows.filter(row => {
    const date = dateInfo(row.date);
    return row.status === '仅有计划证据' && date.complete && date.endSort >= today;
  }).sort((a, b) => dateInfo(a.date).sort - dateInfo(b.date).sort || a.name.localeCompare(b.name, 'zh-CN'));
}

const pagesRoot = new URL('https://42-0p6180339887.github.io/shanye-footprints/');

export async function isPagesMirror(url, request = fetch) {
  if (url.protocol !== 'https:') return false;
  if (url.host === pagesRoot.host) {
    return url.pathname === pagesRoot.pathname.slice(0, -1) || url.pathname.startsWith(pagesRoot.pathname);
  }
  if (/\.(github\.io|feishuapp\.com|feishu\.link)$/.test(url.hostname) || !url.hostname.includes('.') || url.hostname.endsWith('.localhost')
      || /^\d+(\.\d+){3}$/.test(url.hostname)) return false;
  // A GitHub Pages project with a custom domain serves its CNAME file alongside the page.
  try {
    const response = await request(new URL('CNAME', url), {credentials: 'omit', redirect: 'error'});
    return response.ok && (await response.text()).trim().toLowerCase() === url.hostname;
  } catch {
    return false;
  }
}

async function showMirrorNotice() {
  const notice = document.getElementById('pages-mirror');
  // The Feishu generator inlines these stylesheets on every host used by the main app.
  if (!notice || document.querySelector('style[data-showcase-style="portal.css"]')) return;
  if (!await isPagesMirror(new URL(location.href))) return;
  notice.hidden = false;
  const date = document.getElementById('catalog-updated-on');
  try {
    const response = await fetch(new URL('data/catalog-snapshot.json', import.meta.url));
    if (!response.ok) throw new Error('Missing catalog date');
    const {updatedOn} = await response.json();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(updatedOn)
        || new Date(updatedOn).toISOString().slice(0, 10) !== updatedOn) throw new Error('Invalid catalog date');
    date.dateTime = updatedOn;
    date.textContent = updatedOn;
  } catch {
    date.parentElement.textContent = '活动目录更新日期暂不可用';
  }
}

export function initializePortal() {
  showMirrorNotice();
  loadExpeditionArchive();
  const entry = document.getElementById('training-entry');
  const dialog = document.getElementById('training-entry-dialog');
  if (!entry || !dialog) return;
  entry.addEventListener('click', () => dialog.showModal());
  document.getElementById('close-training-entry')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => entry.focus({preventScroll: true}));
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });
}

function sourceLink(url, label, className) {
  const link = element('a', label, className);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function expeditionYear(entry, expanded) {
  const year = document.createElement('details');
  year.className = 'expedition-year';
  year.name = 'expedition-years';
  year.id = `expedition-${entry.year}`;
  year.open = expanded;
  const summary = document.createElement('summary');
  summary.append(element('span', String(entry.year), 'expedition-date'), element('span', entry.activity));
  year.append(summary);
  const body = element('div', '', 'expedition-content');
  const articles = element('ul', '', 'expedition-articles');
  for (const doc of entry.documents) {
    const row = document.createElement('li');
    const link = sourceLink(doc.url, doc.title, 'expedition-title');
    row.append(element('small', doc.kind), link, element('span', doc.format, 'expedition-format'));
    articles.append(row);
  }
  body.append(articles);
  const photos = element('div', '', 'expedition-photos');
  for (const photo of entry.photos) {
    const link = photo.url ? sourceLink(photo.url, '', 'expedition-photo') : element('button', '', 'expedition-photo');
    if (!photo.url) {
      link.type = 'button';
      link.addEventListener('click', () => {
        document.getElementById('expedition-photo-caption').textContent = `${entry.year} · ${photo.title}`;
        document.getElementById('expedition-photo-full').src = photo.image;
        document.getElementById('expedition-photo-viewer').showModal();
      });
    }
    const image = document.createElement('img');
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.src = photo.image;
    link.append(image, element('span', photo.title));
    photos.append(link);
  }
  body.append(photos);
  year.append(body);
  return year;
}

async function loadExpeditionArchive() {
  const container = document.getElementById('expedition-years');
  if (!container) return;
  try {
    const response = await fetch(new URL('data/expeditions.json', import.meta.url));
    if (!response.ok) throw new Error('Archive unavailable');
    const years = await response.json();
    const linked = years.find(entry => location.hash === `#expedition-${entry.year}`);
    container.replaceChildren(...years.map((entry, index) => expeditionYear(entry, linked ? entry === linked : index === 0)));
    document.getElementById('expedition-span').textContent = `${years.at(-1).year} — ${years[0].year}`;
    if (linked) document.getElementById(`expedition-${linked.year}`).scrollIntoView();
  } catch {
    container.textContent = '资料暂时无法载入，请刷新后再试。';
  }
}

function renderJourneyGroup(container, rows, openActivity, emptyText) {
  const fragment = document.createDocumentFragment();
  for (const row of rows.slice(0, 2)) {
    const date = dateInfo(row.date);
    const link = element('a', '', 'portal-journey');
    link.href = `#activity=${encodeURIComponent(row.id)}`;
    const dateLabel = element('span', '', 'portal-journey-date');
    dateLabel.append(element('strong', date.day), element('small', `${date.year} · ${date.month}`));
    const copy = element('span', '', 'portal-journey-copy');
    const type = row.type === '未分类' ? '山野活动' : row.type;
    copy.append(element('strong', displayActivityName(row)), element('small', date.range ? `${type} · ${date.raw}` : type));
    link.append(dateLabel, copy);
    link.addEventListener('click', event => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openActivity(row);
    });
    fragment.append(link);
  }
  if (!rows.length) fragment.append(element('p', emptyText, 'portal-journey-empty'));
  container.replaceChildren(fragment);
}

export function renderRecentActivities(rows, openActivity, now = new Date()) {
  const plans = document.getElementById('upcoming-plans');
  const confirmed = document.getElementById('recent-confirmed');
  if (plans) renderJourneyGroup(plans, upcomingPlans(rows, now), openActivity, '暂无近期活动计划。');
  if (confirmed) renderJourneyGroup(confirmed, recentConfirmedActivities(rows, now), openActivity, '暂无日期明确的成行记录。');
}

export function showRecentError() {
  for (const id of ['upcoming-plans', 'recent-confirmed']) {
    const group = document.getElementById(id);
    if (group) group.replaceChildren(element('p', '暂时无法加载，请刷新后再试。', 'portal-journey-empty'));
  }
}
