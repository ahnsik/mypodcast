'use strict';

/* ===================== 유틸 ===================== */
const $ = (sel, el = document) => el.querySelector(sel);
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];
const audio = $('#audio');

const store = {
  get(k, d) {
    try { const v = localStorage.getItem('mp.' + k); return v == null ? d : JSON.parse(v); } catch { return d; }
  },
  set(k, v) {
    try { localStorage.setItem('mp.' + k, JSON.stringify(v)); } catch { /* 용량 초과 등 무시 */ }
  },
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : '');

function fmtTime(s) {
  if (!isFinite(s) || s < 0) return '0:00';
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return (h ? `${h}:${String(m).padStart(2, '0')}` : m) + ':' + String(sec).padStart(2, '0');
}
function fmtDuration(s) {
  if (!s) return '';
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? `${h}시간 ${m}분` : `${Math.max(1, m)}분`;
}
function fmtDate(d) {
  if (!d || isNaN(d)) return '';
  const startOfDay = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOfDay(new Date()) - startOfDay(d)) / 86400000);
  if (days <= 0) return '오늘';
  if (days === 1) return '어제';
  if (days < 7) return `${days}일 전`;
  return d.toLocaleDateString('ko-KR', { year: 'numeric', month: 'short', day: 'numeric' });
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
}

/* ===================== Android 앱(Capacitor) 지원 =====================
 * 앱에서는 Node 서버가 없으므로 /api/* 요청을 네이티브 HTTP로 직접 처리합니다.
 * (네이티브 HTTP는 브라우저 CORS 제한을 받지 않습니다.) */
const NATIVE = !!window.Capacitor?.isNativePlatform?.() && !!window.capacitorExports;
const Native = NATIVE ? {
  http: capacitorExports.CapacitorHttp,
  bg: capacitorExports.registerPlugin('PlaybackService'),
} : null;
if (NATIVE) document.documentElement.classList.add('native');

const RADIO_MIRRORS = ['https://de1.api.radio-browser.info', 'https://de2.api.radio-browser.info', 'https://fi1.api.radio-browser.info'];

async function upstream(url, accept = 'application/json') {
  const r = await Native.http.request({
    url, method: 'GET', responseType: 'text', connectTimeout: 15000, readTimeout: 25000,
    headers: { Accept: accept, 'User-Agent': 'MyPodcastPlayer/1.0' },
  });
  if (r.status < 200 || r.status >= 300) throw new Error(`원격 서버 응답 오류 (HTTP ${r.status})`);
  return typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
}
const upJson = async (url) => JSON.parse(await upstream(url));

async function itunesSearch(term, country) {
  const qs = new URLSearchParams({ media: 'podcast', entity: 'podcast', term, country, limit: '40' });
  const data = await upJson(`https://itunes.apple.com/search?${qs}`);
  return { results: (data.results || []).filter((p) => p.feedUrl) };
}
async function itunesTop(country) {
  try {
    const top = await upJson(`https://rss.applemarketingtools.com/api/v2/${country.toLowerCase()}/podcasts/top/40/podcasts.json`);
    const ids = (top.feed?.results || []).map((r) => r.id);
    const look = await upJson(`https://itunes.apple.com/lookup?id=${ids.join(',')}&entity=podcast&country=${country}`);
    const byId = new Map((look.results || []).map((p) => [String(p.collectionId), p]));
    const results = ids.map((id) => byId.get(String(id))).filter((p) => p && p.feedUrl);
    if (!results.length) throw new Error('empty');
    return { results };
  } catch {
    return itunesSearch(country === 'KR' ? '뉴스' : 'news', country);
  }
}

async function nativeApi(path) {
  const u = new URL(path, location.href);
  const p = u.searchParams;
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
  const country = /^[A-Z]{2}$/i.test(p.get('country') || '') ? p.get('country').toUpperCase() : 'KR';
  try {
    switch (u.pathname) {
      case '/api/radio/search': {
        let lastErr;
        for (const base of RADIO_MIRRORS) {
          try { return json(await upJson(`${base}/json/stations/search?${p}`)); } catch (e) { lastErr = e; }
        }
        throw lastErr;
      }
      case '/api/podcasts/search': return json(await itunesSearch(p.get('q') || '', country));
      case '/api/podcasts/top': return json(await itunesTop(country));
      case '/api/feed': {
        const target = p.get('url') || '';
        if (!/^https?:\/\//i.test(target)) return json({ error: 'http/https 주소만 지원합니다.' }, 400);
        const xml = await upstream(target, 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8');
        return new Response(xml, { headers: { 'Content-Type': 'application/xml' } });
      }
    }
    return json({ error: 'Not found' }, 404);
  } catch (err) {
    return json({ error: err.message || '원격 서버에 연결할 수 없습니다.' }, 502);
  }
}

async function api(path) {
  const r = NATIVE ? await nativeApi(path) : await fetch(path);
  if (!r.ok) {
    let msg;
    try { msg = (await r.json()).error; } catch { /* noop */ }
    throw new Error(msg || `HTTP ${r.status}`);
  }
  return r;
}

const svgPh = (emoji, c1, c2) =>
  'data:image/svg+xml,' + encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient></defs><rect width="100" height="100" fill="url(#g)"/><text x="50" y="64" font-size="42" text-anchor="middle">${emoji}</text></svg>`
  );
const PH_RADIO = svgPh('📻', '#3a2a5c', '#c0504d');
const PH_POD = svgPh('🎙️', '#1f4e5f', '#ff7a45');

// 깨진 이미지는 기본 이미지로 대체
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName === 'IMG' && !img.dataset.fallback) {
    img.dataset.fallback = '1';
    img.src = img.dataset.ph === 'radio' ? PH_RADIO : PH_POD;
  }
}, true);

const ICON = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l10.6-6.86a1 1 0 0 0 0-1.7L9.52 4.29A1 1 0 0 0 8 5.14z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="6" y="4.5" width="4" height="15" rx="1.2"/><rect x="14" y="4.5" width="4" height="15" rx="1.2"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M12 5V2L7 6l5 4V7a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/><text x="12" y="16.3" font-size="7" font-weight="700" text-anchor="middle" font-family="sans-serif">15</text></svg>',
  fwd: '<svg viewBox="0 0 24 24"><path d="M12 5V2l5 4-5 4V7a6 6 0 1 0 6 6h2a8 8 0 1 1-8-8z"/><text x="12" y="16.3" font-size="7" font-weight="700" text-anchor="middle" font-family="sans-serif">30</text></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M6 6.5v11a.8.8 0 0 0 1.25.66L15 12.66V17a1 1 0 0 0 2 0V7a1 1 0 0 0-2 0v4.34L7.25 5.84A.8.8 0 0 0 6 6.5z"/></svg>',
  vol: '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4zm12.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>',
  mute: '<svg viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4zm16.6 3 2.1-2.1-1.4-1.4-2.1 2.1-2.1-2.1-1.4 1.4 2.1 2.1-2.1 2.1 1.4 1.4 2.1-2.1 2.1 2.1 1.4-1.4z"/></svg>',
};
const EQ = '<span class="eq"><i></i><i></i><i></i></span>';

/* ===================== 상태 ===================== */
const state = {
  current: null,          // 재생 중인 항목
  queue: [],              // 다음 에피소드 자동 재생용
  queueIndex: -1,
  favs: store.get('favs', []),
  subs: store.get('subs', []),
  progress: store.get('progress', {}),
  rate: store.get('rate', 1),
  sleepEnd: 0,
  podcast: null,          // 상세 화면에 열린 팟캐스트
  epShown: 0,
};
const stationCache = new Map();
const podcastCache = new Map();

/* ===================== 탭 ===================== */
function showView(name) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === name));
  $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + name));
  if (name === 'library') renderLibrary();
}
$$('.tab').forEach((t) => t.addEventListener('click', () => {
  if (t.dataset.view === 'podcast' && t.classList.contains('active')) closePodcast();
  showView(t.dataset.view);
}));

/* ===================== 라디오 ===================== */
const TAGS = [
  ['kpop', 'K-POP'], ['news', '뉴스'], ['talk', '토크'], ['jazz', '재즈'], ['classical', '클래식'],
  ['pop', '팝'], ['rock', '록'], ['lofi', 'Lo-fi'], ['chillout', '칠아웃'], ['ballad', '발라드'], ['trot', '트로트'], ['80s', '80년대'],
];
const canHls = !!audio.canPlayType('application/vnd.apple.mpegurl');

$('#radio-tags').innerHTML = TAGS.map(([t, label]) => `<button class="chip" data-tag="${t}">#${label}</button>`).join('');
$('#radio-tags').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  $$('.chip').forEach((c) => c.classList.toggle('active', c === chip));
  $('#radio-q').value = '';
  loadStations({ tag: chip.dataset.tag }, `#${chip.textContent.slice(1)} 방송국`);
});
$('#radio-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#radio-q').value.trim();
  $$('.chip').forEach((c) => c.classList.remove('active'));
  loadStations(q ? { name: q } : {}, q ? `"${q}" 검색 결과` : '인기 방송국');
});
$('#radio-country').addEventListener('change', () => $('#radio-form').requestSubmit());

let radioReq = 0;
async function loadStations(params, heading) {
  const list = $('#radio-list');
  const id = ++radioReq;
  $('#radio-heading').textContent = heading;
  list.innerHTML = '<div class="loading">방송국을 불러오는 중…</div>';
  const country = $('#radio-country').value;
  const qs = new URLSearchParams({ limit: '80', order: 'clickcount', reverse: 'true', hidebroken: 'true', ...params });
  if (country) qs.set('countrycode', country);
  try {
    const data = await (await api('/api/radio/search?' + qs)).json();
    if (id !== radioReq) return;
    const seen = new Set();
    const stations = data.filter((s) => {
      const url = s.url_resolved || s.url;
      if (!safeUrl(url)) return false;
      const k = s.name.trim().toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    renderStations(list, stations, country
      ? '검색 결과가 없습니다. 국가를 "전 세계"로 바꿔 보세요.'
      : '검색 결과가 없습니다.');
  } catch (err) {
    if (id === radioReq) list.innerHTML = `<div class="error">방송국 목록을 불러오지 못했습니다: ${esc(err.message)}</div>`;
  }
}

function renderStations(container, stations, emptyMsg) {
  stations.forEach((s) => stationCache.set(s.stationuuid, s));
  container.innerHTML = stations.length
    ? stations.map(stationCard).join('')
    : `<div class="empty">${esc(emptyMsg)}</div>`;
  markPlaying();
}

function stationCard(s) {
  const fav = state.favs.some((f) => f.stationuuid === s.stationuuid);
  const tags = (s.tags || '').split(',').filter(Boolean).slice(0, 3).join(', ');
  const tech = [s.codec, s.bitrate ? s.bitrate + 'kbps' : ''].filter(Boolean).join(' ');
  const sub = [s.countrycode || s.country, tags, tech].filter(Boolean).join(' · ');
  return `<div class="station" data-uuid="${esc(s.stationuuid)}" data-key="st:${esc(s.stationuuid)}">
    <button class="station-main" data-action="play" title="재생">
      <img src="${esc(safeUrl(s.favicon) || PH_RADIO)}" data-ph="radio" alt="" loading="lazy" referrerpolicy="no-referrer">
      <div class="meta"><div class="name">${esc(s.name.trim())}${EQ}</div><div class="sub">${esc(sub)}</div></div>
    </button>
    <button class="icon-btn ${fav ? 'on' : ''}" data-action="fav" title="${fav ? '즐겨찾기 해제' : '즐겨찾기'}">${fav ? '★' : '☆'}</button>
  </div>`;
}

function onStationClick(e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const s = stationCache.get(btn.closest('[data-uuid]').dataset.uuid);
  if (!s) return;
  if (btn.dataset.action === 'play') {
    if (state.current?.key === 'st:' + s.stationuuid) togglePlay();
    else playStation(s);
  } else toggleFav(s, btn);
}
$('#radio-list').addEventListener('click', onStationClick);
$('#fav-stations').addEventListener('click', onStationClick);

function playStation(s) {
  state.queue = [];
  state.queueIndex = -1;
  const tags = (s.tags || '').split(',').filter(Boolean).slice(0, 2).join(', ');
  play({
    kind: 'radio',
    key: 'st:' + s.stationuuid,
    title: s.name.trim(),
    sub: [s.country, tags].filter(Boolean).join(' · ') || '인터넷 라디오',
    art: safeUrl(s.favicon),
    src: s.url_resolved || s.url,
    hls: !!s.hls,
    live: true,
  });
}

function toggleFav(s, btn) {
  const i = state.favs.findIndex((f) => f.stationuuid === s.stationuuid);
  if (i >= 0) state.favs.splice(i, 1);
  else {
    const { stationuuid, name, url, url_resolved, favicon, tags, country, countrycode, codec, bitrate, hls } = s;
    state.favs.unshift({ stationuuid, name, url, url_resolved, favicon, tags, country, countrycode, codec, bitrate, hls });
  }
  store.set('favs', state.favs);
  toast(i >= 0 ? '즐겨찾기에서 삭제했습니다' : '즐겨찾기에 추가했습니다 ★');
  // 화면의 모든 해당 카드 갱신
  $$(`[data-uuid="${CSS.escape(s.stationuuid)}"] [data-action="fav"]`).forEach((b) => {
    b.classList.toggle('on', i < 0);
    b.textContent = i < 0 ? '★' : '☆';
  });
  if ($('#view-library').classList.contains('active')) renderLibrary();
}

/* ===================== 팟캐스트: 탐색 ===================== */
$('#podcast-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = $('#podcast-q').value.trim();
  if (!q) return loadTopPodcasts();
  if (/^https?:\/\//i.test(q)) return openPodcast(q);
  searchPodcasts(q);
});

async function loadTopPodcasts() {
  closePodcast();
  $('#podcast-heading').textContent = '인기 팟캐스트';
  await loadCovers('/api/podcasts/top?country=KR');
}
async function searchPodcasts(q) {
  closePodcast();
  $('#podcast-heading').textContent = `"${q}" 검색 결과`;
  await loadCovers('/api/podcasts/search?country=KR&q=' + encodeURIComponent(q));
}
async function loadCovers(path) {
  const list = $('#podcast-list');
  list.innerHTML = '<div class="loading">팟캐스트를 불러오는 중…</div>';
  try {
    const { results } = await (await api(path)).json();
    const pods = results.map((p) => ({
      feedUrl: p.feedUrl,
      title: p.collectionName || p.trackName,
      author: p.artistName,
      art: p.artworkUrl600 || p.artworkUrl100,
    }));
    renderCovers(list, pods, '검색 결과가 없습니다.');
  } catch (err) {
    list.innerHTML = `<div class="error">팟캐스트를 불러오지 못했습니다: ${esc(err.message)}</div>`;
  }
}

function renderCovers(container, pods, emptyMsg) {
  pods.forEach((p) => podcastCache.set(p.feedUrl, p));
  container.innerHTML = pods.length
    ? pods.map((p) => `<button class="cover" data-feed="${esc(p.feedUrl)}">
        <img src="${esc(safeUrl(p.art) || PH_POD)}" data-ph="pod" alt="" loading="lazy" referrerpolicy="no-referrer">
        <div class="t">${esc(p.title)}</div><div class="a">${esc(p.author || '')}</div>
      </button>`).join('')
    : `<div class="empty">${esc(emptyMsg)}</div>`;
}
function onCoverClick(e) {
  const c = e.target.closest('.cover');
  if (c) openPodcast(c.dataset.feed);
}
$('#podcast-list').addEventListener('click', onCoverClick);
$('#subs-list').addEventListener('click', onCoverClick);

/* ===================== 팟캐스트: RSS 파싱 ===================== */
const NS_ITUNES = 'http://www.itunes.com/dtds/podcast-1.0.dtd';
const NS_CONTENT = 'http://purl.org/rss/1.0/modules/content/';

function kid(el, local, ns = null) {
  if (!el) return null;
  let loose = null;
  for (const c of el.children) {
    if (c.localName !== local) continue;
    if (c.namespaceURI === ns) return c;
    if (ns === null && !loose && !c.prefix) loose = c;
  }
  return loose;
}
const txt = (el, local, ns) => kid(el, local, ns)?.textContent.trim() || '';
const stripHtml = (html) => {
  const doc = new DOMParser().parseFromString(html || '', 'text/html');
  return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
};
function parseDuration(v) {
  if (!v) return 0;
  if (/^\d+(\.\d+)?$/.test(v)) return Math.round(+v);
  return v.split(':').reduce((acc, p) => acc * 60 + (parseFloat(p) || 0), 0);
}

function parseFeed(xml, feedUrl) {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  const ch = doc.querySelector('rss > channel, channel');
  if (doc.querySelector('parsererror') || !ch) throw new Error('RSS 피드를 해석할 수 없습니다.');

  const art = kid(ch, 'image', NS_ITUNES)?.getAttribute('href') || txt(kid(ch, 'image'), 'url');
  const pod = {
    feedUrl,
    title: txt(ch, 'title') || '제목 없음',
    author: txt(ch, 'author', NS_ITUNES) || txt(ch, 'managingEditor'),
    art: safeUrl(art),
    desc: stripHtml(txt(ch, 'summary', NS_ITUNES) || txt(ch, 'description')),
    link: safeUrl(txt(ch, 'link')),
    episodes: [],
  };

  for (const it of ch.children) {
    if (it.localName !== 'item') continue;
    const enc = kid(it, 'enclosure');
    const src = safeUrl(enc?.getAttribute('url'));
    if (!src) continue;
    const guid = txt(it, 'guid') || src;
    const date = new Date(txt(it, 'pubDate'));
    pod.episodes.push({
      key: 'ep:' + feedUrl + '|' + guid,
      title: txt(it, 'title') || '제목 없음',
      src,
      date: isNaN(date) ? null : date,
      duration: parseDuration(txt(it, 'duration', NS_ITUNES)),
      art: safeUrl(kid(it, 'image', NS_ITUNES)?.getAttribute('href')) || pod.art,
      desc: stripHtml(txt(it, 'summary', NS_ITUNES) || txt(it, 'description') || txt(it, 'encoded', NS_CONTENT)).slice(0, 400),
    });
  }
  return pod;
}

/* ===================== 팟캐스트: 상세 ===================== */
function closePodcast() {
  $('#podcast-detail').hidden = true;
  $('#podcast-browse').hidden = false;
  state.podcast = null;
}

let podReq = 0;
async function openPodcast(feedUrl) {
  const id = ++podReq;
  showView('podcast');
  const detail = $('#podcast-detail');
  $('#podcast-browse').hidden = true;
  detail.hidden = false;
  detail.innerHTML = '<button class="btn back" data-action="back">← 목록으로</button><div class="loading">에피소드를 불러오는 중…</div>';
  window.scrollTo({ top: 0 });
  try {
    const xml = await (await api('/api/feed?url=' + encodeURIComponent(feedUrl))).text();
    if (id !== podReq) return;
    const pod = parseFeed(xml, feedUrl);
    const meta = podcastCache.get(feedUrl) || state.subs.find((s) => s.feedUrl === feedUrl);
    if (meta) {
      pod.art ||= safeUrl(meta.art);
      pod.author ||= meta.author;
      pod.episodes.forEach((ep) => (ep.art ||= pod.art));
    }
    // 구독 정보 최신화
    const sub = state.subs.find((s) => s.feedUrl === feedUrl);
    if (sub) {
      Object.assign(sub, { title: pod.title, author: pod.author, art: pod.art });
      store.set('subs', state.subs);
    }
    state.podcast = pod;
    state.epShown = 0;
    renderPodcast();
  } catch (err) {
    if (id === podReq) {
      detail.innerHTML = `<button class="btn back" data-action="back">← 목록으로</button>
        <div class="error">피드를 불러오지 못했습니다: ${esc(err.message)}</div>`;
    }
  }
}

function renderPodcast() {
  const pod = state.podcast;
  const subbed = state.subs.some((s) => s.feedUrl === pod.feedUrl);
  $('#podcast-detail').innerHTML = `
    <button class="btn back" data-action="back">← 목록으로</button>
    <div class="pod-head">
      <img src="${esc(pod.art || PH_POD)}" data-ph="pod" alt="" referrerpolicy="no-referrer">
      <div>
        <h1>${esc(pod.title)}</h1>
        <div class="author">${esc(pod.author || '')}</div>
        <p class="desc">${esc(pod.desc)}</p>
        <div class="pod-actions">
          <button class="btn primary" data-action="play-latest">▶ 최신 에피소드 재생</button>
          <button class="btn ${subbed ? 'on' : ''}" data-action="subscribe">${subbed ? '✓ 구독 중' : '+ 구독'}</button>
        </div>
      </div>
    </div>
    <h2 class="section-title">에피소드 ${pod.episodes.length}개</h2>
    <ul class="episodes" id="episode-list"></ul>
    <button class="btn more" data-action="more" hidden>더 보기</button>`;
  appendEpisodes();
}

const PAGE = 40;
function appendEpisodes() {
  const pod = state.podcast;
  const list = $('#episode-list');
  const end = Math.min(pod.episodes.length, state.epShown + PAGE);
  if (!pod.episodes.length) list.innerHTML = '<li class="empty">재생 가능한 에피소드가 없습니다.</li>';
  list.insertAdjacentHTML('beforeend', pod.episodes.slice(state.epShown, end).map((ep, i) => episodeRow(ep, state.epShown + i)).join(''));
  state.epShown = end;
  $('#podcast-detail [data-action="more"]').hidden = end >= pod.episodes.length;
  markPlaying();
}

function episodeRow(ep, idx, { showArt = false, sub = '' } = {}) {
  const p = state.progress[ep.key];
  const dur = p?.d || ep.duration;
  const pct = p && dur ? Math.min(100, (p.t / dur) * 100) : 0;
  const done = !!p?.done;
  let status = '';
  if (done) status = '<span class="badge">✓ 들음</span>';
  else if (p?.t > 5 && dur) status = `<span class="badge">${fmtDuration(dur - p.t)} 남음</span>`;
  const meta = [sub, ep.date ? fmtDate(new Date(ep.date)) : '', fmtDuration(dur)].filter(Boolean).map(esc);
  if (status) meta.push(status);
  return `<li class="episode ${done ? 'done' : ''}" data-key="${esc(ep.key)}" data-idx="${idx}">
    <button class="ep-play" data-action="play-ep" title="재생">${ICON.play}</button>
    ${showArt ? `<img class="ep-art" src="${esc(ep.art || PH_POD)}" data-ph="pod" alt="" loading="lazy" referrerpolicy="no-referrer">` : ''}
    <div class="ep-body">
      <div class="ep-title">${esc(ep.title)}</div>
      <div class="ep-meta">${meta.join(' · ')}</div>
      ${ep.desc ? `<div class="ep-desc">${esc(ep.desc)}</div>` : ''}
      ${pct > 0 && !done ? `<div class="ep-progress"><span style="width:${pct.toFixed(1)}%"></span></div>` : ''}
    </div>
    ${showArt ? '' : `<button class="icon-btn ${done ? 'on' : ''}" data-action="toggle-done" title="들음 표시">✓</button>`}
  </li>`;
}

$('#podcast-detail').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const pod = state.podcast;
  const action = btn.dataset.action;
  if (action === 'back') { closePodcast(); if (!$('#podcast-list').children.length) loadTopPodcasts(); return; }
  if (!pod) return;
  if (action === 'more') return appendEpisodes();
  if (action === 'subscribe') return toggleSub(pod, btn);
  if (action === 'play-latest') return pod.episodes.length && playEpisode(pod, 0);
  const row = btn.closest('.episode');
  if (!row) return;
  const idx = +row.dataset.idx;
  const ep = pod.episodes[idx];
  if (action === 'play-ep') {
    if (state.current?.key === ep.key) togglePlay();
    else playEpisode(pod, idx);
  } else if (action === 'toggle-done') {
    const p = state.progress[ep.key] || {};
    p.done = !p.done;
    p.t = 0;
    state.progress[ep.key] = { ...p, updated: Date.now() };
    store.set('progress', state.progress);
    row.outerHTML = episodeRow(ep, idx);
    markPlaying();
  }
});

function toggleSub(pod, btn) {
  const i = state.subs.findIndex((s) => s.feedUrl === pod.feedUrl);
  if (i >= 0) state.subs.splice(i, 1);
  else state.subs.unshift({ feedUrl: pod.feedUrl, title: pod.title, author: pod.author, art: pod.art });
  store.set('subs', state.subs);
  btn.classList.toggle('on', i < 0);
  btn.textContent = i < 0 ? '✓ 구독 중' : '+ 구독';
  toast(i < 0 ? '구독했습니다. 내 보관함에서 볼 수 있어요' : '구독을 취소했습니다');
}

function playEpisode(pod, idx) {
  const ep = pod.episodes[idx];
  state.queue = pod.episodes.map((e) => episodeItem(pod, e));
  state.queueIndex = idx;
  play(episodeItem(pod, ep));
}
function episodeItem(pod, ep) {
  return {
    kind: 'episode', key: ep.key, title: ep.title, sub: pod.title, art: ep.art || pod.art,
    src: ep.src, live: false, feedUrl: pod.feedUrl, duration: ep.duration, date: ep.date,
  };
}

/* ===================== 보관함 ===================== */
function renderLibrary() {
  // 이어 듣기
  const items = Object.entries(state.progress)
    .filter(([, p]) => !p.done && p.t > 5 && p.item)
    .sort((a, b) => b[1].updated - a[1].updated)
    .slice(0, 10);
  $('#continue-list').innerHTML = items.length
    ? items.map(([key, p], i) => episodeRow({ ...p.item, key }, i, { showArt: true, sub: p.item.sub })).join('')
    : '<li class="empty">듣다 만 에피소드가 여기에 표시됩니다.</li>';
  $('#continue-list').dataset.keys = JSON.stringify(items.map(([k]) => k));

  // 즐겨찾는 방송국
  renderStations($('#fav-stations'), state.favs, '방송국의 ☆ 버튼을 눌러 즐겨찾기에 추가하세요.');
  // 구독
  renderCovers($('#subs-list'), state.subs, '팟캐스트를 구독하면 여기에 표시됩니다.');
  markPlaying();
}

$('#continue-list').addEventListener('click', (e) => {
  const row = e.target.closest('.episode');
  if (!row || !e.target.closest('[data-action="play-ep"]')) return;
  const p = state.progress[row.dataset.key];
  if (!p?.item) return;
  if (state.current?.key === row.dataset.key) return togglePlay();
  state.queue = [];
  state.queueIndex = -1;
  play({ ...p.item, key: row.dataset.key });
});

/* ===================== 플레이어 ===================== */
const player = $('#player');
const seek = $('#seek');
$('#btn-back').innerHTML = ICON.back;
$('#btn-fwd').innerHTML = ICON.fwd;
$('#btn-next').innerHTML = ICON.next;

/* HLS(.m3u8) 스트림: 브라우저가 기본 지원하지 않으면 hls.js를 필요할 때만 불러옵니다. */
let hls = null;
let hlsLib = null;
let playToken = 0;
const isHls = (item) => item.hls || /\.m3u8(\?|$)/i.test(item.src);
function loadHlsLib() {
  return (hlsLib ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/hls.min.js';
    s.onload = () => resolve(window.Hls);
    s.onerror = () => { hlsLib = null; reject(new Error('hls.js를 불러오지 못했습니다')); };
    document.head.append(s);
  }));
}
function detachSource() {
  if (hls) { hls.destroy(); hls = null; }
  if (audio.getAttribute('src')) { audio.removeAttribute('src'); audio.load(); }
}
async function attachSource(item, token) {
  detachSource();
  if (isHls(item) && !canHls) {
    const Hls = await loadHlsLib();
    if (token !== playToken) return;
    if (!Hls.isSupported()) throw new Error('이 브라우저는 HLS 스트림을 지원하지 않습니다');
    const h = (hls = new Hls({ enableWorker: true }));
    await new Promise((resolve, reject) => {
      h.on(Hls.Events.MANIFEST_PARSED, () => resolve());
      h.on(Hls.Events.ERROR, (_, data) => {
        if (!data.fatal) return;
        reject(new Error('stream'));
        if (hls === h) {
          detachSource();
          toast('이 방송국의 스트림에 연결할 수 없습니다. 다른 방송국을 선택해 보세요.');
          updatePlayIcons();
        }
      });
      h.loadSource(item.src);
      h.attachMedia(audio);
    });
  } else {
    audio.src = item.src;
  }
  const rate = item.live ? 1 : state.rate;
  audio.defaultPlaybackRate = rate;
  audio.playbackRate = rate;
  if (!item.live) {
    const p = state.progress[item.key];
    const start = p && !p.done && p.t > 5 ? p.t : 0;
    if (start) audio.addEventListener('loadedmetadata', () => { audio.currentTime = start; }, { once: true });
  }
}

function play(item, { autoplay = true } = {}) {
  saveProgress(true);
  playToken++;
  detachSource();
  state.current = item;
  state.loaded = false;
  updateNowPlaying();
  markPlaying();
  store.set('last', item);
  if (autoplay) startPlayback();
}

async function startPlayback() {
  const item = state.current;
  const token = ++playToken;
  try {
    // 라이브 방송은 매번 다시 연결해서 실시간으로 이어 듣기
    if (!state.loaded || item.live) {
      $('#np-sub').textContent = '연결 중…';
      await attachSource(item, token);
      if (token !== playToken) return;
      state.loaded = true;
    }
    await audio.play();
  } catch (err) {
    if (token !== playToken || err.name === 'AbortError') return;
    if (err.message !== 'stream') toast('재생할 수 없습니다: ' + (err.message || '알 수 없는 오류'));
    $('#np-sub').textContent = item.sub;
    updatePlayIcons();
  }
}

function togglePlay() {
  if (!state.current) return toast('먼저 방송국이나 에피소드를 선택하세요');
  if (audio.paused) startPlayback();
  else audio.pause();
}

function skip(sec) {
  if (!state.current || state.current.live) return;
  const d = audio.duration;
  audio.currentTime = Math.max(0, Math.min(isFinite(d) ? d - 1 : Infinity, audio.currentTime + sec));
}

function playNext() {
  if (state.queueIndex >= 0 && state.queueIndex + 1 < state.queue.length) {
    state.queueIndex++;
    play(state.queue[state.queueIndex]);
    return true;
  }
  return false;
}

function updateNowPlaying() {
  const it = state.current;
  $('#np-title').textContent = it ? it.title : '재생 중인 항목 없음';
  $('#np-sub').textContent = it ? it.sub : '방송국이나 에피소드를 선택하세요';
  const img = $('#np-art');
  img.dataset.ph = it?.kind === 'radio' ? 'radio' : 'pod';
  delete img.dataset.fallback;
  img.referrerPolicy = 'no-referrer';
  img.src = it?.art || (it?.kind === 'radio' ? PH_RADIO : PH_POD);
  player.classList.toggle('live', !!it?.live);
  $('#btn-next').disabled = !(state.queueIndex >= 0 && state.queueIndex + 1 < state.queue.length);
  document.title = it ? `${it.title} · MyPodcast` : 'MyPodcast · 라디오 & 팟캐스트';
  updateTimes();

  if ('mediaSession' in navigator) {
    navigator.mediaSession.metadata = it ? new MediaMetadata({
      title: it.title,
      artist: it.sub,
      album: it.live ? '인터넷 라디오' : '팟캐스트',
      artwork: it.art ? [{ src: it.art, sizes: '512x512' }] : [],
    }) : null;
  }
}

function updatePlayIcons() {
  const playing = !audio.paused && !audio.ended;
  document.body.classList.toggle('is-playing', playing);
  $('#btn-play').innerHTML = playing ? ICON.pause : ICON.play;
  $$('.episode .ep-play').forEach((b) => {
    const isCur = b.closest('.episode').dataset.key === state.current?.key;
    b.innerHTML = isCur && playing ? ICON.pause : ICON.play;
  });
}

function markPlaying() {
  const key = state.current?.key;
  $$('[data-key]').forEach((el) => el.classList.toggle('playing', el.dataset.key === key));
  updatePlayIcons();
}

let seeking = false;
function updateTimes() {
  const d = audio.duration;
  const t = audio.currentTime;
  const dur = isFinite(d) ? d : state.current?.duration || 0;
  $('#t-cur').textContent = fmtTime(t);
  $('#t-dur').textContent = fmtTime(dur);
  if (!seeking) seek.value = dur ? Math.round((t / dur) * 1000) : 0;
  seek.style.setProperty('--pct', seek.value / 10 + '%');
}

/* 진행 상황 저장 */
let lastSave = 0;
function saveProgress(force = false) {
  const it = state.current;
  if (!it || it.live || !audio.src) return;
  if (!force && Date.now() - lastSave < 5000) return;
  const t = audio.currentTime;
  if (!t) return;
  lastSave = Date.now();
  const d = isFinite(audio.duration) ? audio.duration : it.duration || 0;
  const done = d > 0 && t > d - 20;
  const { kind, title, sub, art, src, feedUrl, duration, date } = it;
  state.progress[it.key] = {
    t: done ? 0 : t, d, done, updated: Date.now(),
    item: { kind, title, sub, art, src, feedUrl, duration, date, live: false },
  };
  // 오래된 기록 정리 (최대 500개)
  const keys = Object.keys(state.progress);
  if (keys.length > 500) {
    keys.sort((a, b) => state.progress[a].updated - state.progress[b].updated)
      .slice(0, keys.length - 500).forEach((k) => delete state.progress[k]);
  }
  store.set('progress', state.progress);
}

audio.addEventListener('timeupdate', () => { updateTimes(); saveProgress(); });
audio.addEventListener('durationchange', updateTimes);
audio.addEventListener('play', () => { updatePlayIcons(); syncNative(); });
audio.addEventListener('pause', () => { updatePlayIcons(); saveProgress(true); syncNative(); });
audio.addEventListener('playing', () => { state.bgActive = true; syncNative(); });

/* 안드로이드: 알림/잠금 화면/이어폰 버튼과 재생 상태 동기화 */
function syncNative() {
  if (!Native || !state.current || !state.bgActive) return;
  const it = state.current;
  Native.bg.update({
    title: it.title,
    text: it.sub,
    playing: !audio.paused && !audio.ended,
    live: !!it.live,
    hasNext: state.queueIndex >= 0 && state.queueIndex + 1 < state.queue.length,
  }).catch(() => { /* 무시 */ });
}
if (Native) {
  Native.bg.addListener('control', ({ action }) => {
    if (action === 'play') { if (audio.paused) startPlayback(); }
    else if (action === 'pause') audio.pause();
    else if (action === 'stop') { state.bgActive = false; audio.pause(); }
    else if (action === 'next') playNext();
    else if (action === 'forward') skip(30);
    else if (action === 'rewind') skip(-15);
  });
}

/* 안드로이드 뒤로 가기: 처리했으면 true (MainActivity에서 호출) */
window.mpHandleBack = () => {
  if (!$('#podcast-detail').hidden && $('#view-podcast').classList.contains('active')) {
    closePodcast();
    if (!$('#podcast-list').children.length) loadTopPodcasts();
    return true;
  }
  if (!$('#view-radio').classList.contains('active')) { showView('radio'); return true; }
  return false;
};
audio.addEventListener('ended', () => {
  const it = state.current;
  if (it && !it.live) {
    state.progress[it.key] = { ...(state.progress[it.key] || {}), t: 0, done: true, updated: Date.now() };
    store.set('progress', state.progress);
    const row = $(`#episode-list [data-key="${CSS.escape(it.key)}"]`);
    if (row && state.podcast) row.outerHTML = episodeRow(state.podcast.episodes[+row.dataset.idx], +row.dataset.idx);
  }
  if (!playNext()) { updatePlayIcons(); syncNative(); }
});
audio.addEventListener('error', () => {
  if (!state.current || !audio.getAttribute('src') || hls) return; // HLS 오류는 hls.js 쪽에서 처리
  toast(state.current.live
    ? '이 방송국의 스트림에 연결할 수 없습니다. 다른 방송국을 선택해 보세요.'
    : '오디오 파일을 불러올 수 없습니다.');
  updatePlayIcons();
});
audio.addEventListener('waiting', () => $('#np-sub').textContent = '버퍼링 중…');
audio.addEventListener('playing', () => { if (state.current) $('#np-sub').textContent = state.current.sub; });

/* 컨트롤 */
$('#btn-play').addEventListener('click', togglePlay);
$('#btn-back').addEventListener('click', () => skip(-15));
$('#btn-fwd').addEventListener('click', () => skip(30));
$('#btn-next').addEventListener('click', () => playNext());

seek.addEventListener('input', () => {
  seeking = true;
  const d = isFinite(audio.duration) ? audio.duration : 0;
  $('#t-cur').textContent = fmtTime((seek.value / 1000) * d);
});
seek.addEventListener('change', () => {
  const d = audio.duration;
  if (isFinite(d)) audio.currentTime = (seek.value / 1000) * d;
  seeking = false;
});

/* 속도 */
const RATES = [0.8, 1, 1.2, 1.5, 1.75, 2];
const rateBtn = $('#btn-rate');
function applyRate() {
  rateBtn.textContent = (Number.isInteger(state.rate) ? state.rate.toFixed(1) : String(state.rate)) + '×';
  rateBtn.classList.toggle('on', state.rate !== 1);
  if (state.current && !state.current.live) {
    audio.defaultPlaybackRate = state.rate;
    audio.playbackRate = state.rate;
  }
}
rateBtn.addEventListener('click', () => {
  state.rate = RATES[(RATES.indexOf(state.rate) + 1) % RATES.length] || 1;
  store.set('rate', state.rate);
  applyRate();
});

/* 볼륨 */
const vol = $('#volume');
const muteBtn = $('#btn-mute');
audio.volume = store.get('volume', 0.8);
vol.value = audio.volume;
function updateVolIcon() { muteBtn.innerHTML = audio.muted || audio.volume === 0 ? ICON.mute : ICON.vol; }
vol.addEventListener('input', () => {
  audio.volume = +vol.value;
  audio.muted = false;
  store.set('volume', audio.volume);
  updateVolIcon();
});
muteBtn.addEventListener('click', () => { audio.muted = !audio.muted; updateVolIcon(); });

/* 취침 타이머 */
const SLEEP_STEPS = [0, 15, 30, 45, 60, 90];
let sleepIdx = 0;
let sleepTick = null;
const sleepBtn = $('#btn-sleep');
sleepBtn.addEventListener('click', () => {
  sleepIdx = (sleepIdx + 1) % SLEEP_STEPS.length;
  const min = SLEEP_STEPS[sleepIdx];
  clearInterval(sleepTick);
  if (!min) {
    state.sleepEnd = 0;
    sleepBtn.textContent = '🌙 끔';
    sleepBtn.classList.remove('on');
    return toast('취침 타이머를 껐습니다');
  }
  state.sleepEnd = Date.now() + min * 60000;
  toast(`${min}분 후에 재생을 멈춥니다`);
  const tick = () => {
    const left = state.sleepEnd - Date.now();
    if (left <= 0) {
      clearInterval(sleepTick);
      audio.pause();
      sleepIdx = 0;
      state.sleepEnd = 0;
      sleepBtn.textContent = '🌙 끔';
      sleepBtn.classList.remove('on');
      toast('취침 타이머로 재생을 멈췄습니다. 좋은 밤 되세요 🌙');
      return;
    }
    sleepBtn.textContent = '🌙 ' + fmtTime(left / 1000);
    sleepBtn.classList.add('on');
  };
  tick();
  sleepTick = setInterval(tick, 1000);
});

/* 키보드 단축키 */
document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'ArrowLeft') skip(-15);
  else if (e.key === 'ArrowRight') skip(30);
  else if (e.key === 'm' || e.key === 'M') muteBtn.click();
});

/* 미디어 키 / 잠금 화면 */
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => audio.paused && startPlayback());
  ms.setActionHandler('pause', () => audio.pause());
  try {
    ms.setActionHandler('seekbackward', () => skip(-15));
    ms.setActionHandler('seekforward', () => skip(30));
    ms.setActionHandler('nexttrack', () => playNext());
  } catch { /* 지원하지 않는 브라우저 */ }
}

window.addEventListener('beforeunload', () => saveProgress(true));

/* ===================== 시작 ===================== */
updateVolIcon();
applyRate();
updatePlayIcons();
const last = store.get('last', null);
if (last?.src) {
  play(last, { autoplay: false });
}
loadStations({}, '인기 방송국');
loadTopPodcasts();
