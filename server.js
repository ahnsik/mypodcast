// MyPodcast — 인터넷 라디오 & 팟캐스트 플레이어 서버
// 외부 의존성 없이 Node 18+ 만으로 동작합니다.
//  - public/ 정적 파일 제공
//  - RSS 피드 / 검색 API 프록시 (브라우저 CORS 제한 우회)

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const USER_AGENT = 'MyPodcastPlayer/1.0';

const RADIO_MIRRORS = [
  'https://de1.api.radio-browser.info',
  'https://de2.api.radio-browser.info',
  'https://fi1.api.radio-browser.info',
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

// ---------- 간단한 메모리 캐시 ----------
const cache = new Map();
function cached(key, ttlMs, producer) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = producer().catch((err) => {
    cache.delete(key);
    throw err;
  });
  cache.set(key, { value, expires: Date.now() + ttlMs });
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  return value;
}

async function fetchUpstream(url, { accept = '*/*', timeout = 15000 } = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: accept },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error(`원격 서버 응답 오류 (HTTP ${res.status})`);
  return res;
}

const fetchJson = (url) => fetchUpstream(url, { accept: 'application/json' }).then((r) => r.json());

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

// ---------- API ----------
async function radioSearch(params) {
  const allowed = ['name', 'tag', 'countrycode', 'language', 'order', 'reverse', 'limit', 'offset', 'hidebroken'];
  const qs = new URLSearchParams();
  for (const k of allowed) if (params.has(k) && params.get(k) !== '') qs.set(k, params.get(k));
  if (!qs.has('limit')) qs.set('limit', '60');
  if (!qs.has('hidebroken')) qs.set('hidebroken', 'true');

  let lastErr;
  for (const base of RADIO_MIRRORS) {
    try {
      return await fetchJson(`${base}/json/stations/search?${qs}`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

async function podcastSearch(term, country) {
  const qs = new URLSearchParams({ media: 'podcast', entity: 'podcast', term, country, limit: '40' });
  const data = await fetchJson(`https://itunes.apple.com/search?${qs}`);
  return { results: (data.results || []).filter((p) => p.feedUrl) };
}

async function podcastTop(country) {
  try {
    const top = await fetchJson(
      `https://rss.applemarketingtools.com/api/v2/${country.toLowerCase()}/podcasts/top/40/podcasts.json`
    );
    const ids = (top.feed?.results || []).map((r) => r.id);
    if (!ids.length) throw new Error('empty');
    const look = await fetchJson(`https://itunes.apple.com/lookup?id=${ids.join(',')}&entity=podcast&country=${country}`);
    const byId = new Map((look.results || []).map((p) => [String(p.collectionId), p]));
    const results = ids.map((id) => byId.get(String(id))).filter((p) => p && p.feedUrl);
    if (!results.length) throw new Error('empty');
    return { results };
  } catch {
    // 차트 API를 쓸 수 없으면 검색 결과로 대신합니다.
    return podcastSearch(country === 'KR' ? '뉴스' : 'news', country);
  }
}

async function handleApi(req, res, url) {
  const p = url.searchParams;
  try {
    switch (url.pathname) {
      case '/api/radio/search': {
        const key = 'radio:' + p.toString();
        return send(res, 200, await cached(key, 10 * 60e3, () => radioSearch(p)));
      }
      case '/api/podcasts/search': {
        const term = (p.get('q') || '').trim();
        if (!term) return send(res, 400, { error: '검색어를 입력하세요.' });
        const country = /^[A-Z]{2}$/i.test(p.get('country') || '') ? p.get('country').toUpperCase() : 'KR';
        return send(res, 200, await cached(`ps:${country}:${term}`, 30 * 60e3, () => podcastSearch(term, country)));
      }
      case '/api/podcasts/top': {
        const country = /^[A-Z]{2}$/i.test(p.get('country') || '') ? p.get('country').toUpperCase() : 'KR';
        return send(res, 200, await cached(`top:${country}`, 60 * 60e3, () => podcastTop(country)));
      }
      case '/api/feed': {
        let target;
        try {
          target = new URL(p.get('url') || '');
        } catch {
          return send(res, 400, { error: '올바른 RSS 주소가 아닙니다.' });
        }
        if (!/^https?:$/.test(target.protocol)) return send(res, 400, { error: 'http/https 주소만 지원합니다.' });
        const xml = await cached('feed:' + target.href, 5 * 60e3, () =>
          fetchUpstream(target.href, {
            accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.8',
            timeout: 20000,
          }).then((r) => r.text())
        );
        return send(res, 200, xml, 'application/xml; charset=utf-8');
      }
      default:
        return send(res, 404, { error: 'Not found' });
    }
  } catch (err) {
    const msg = err.name === 'TimeoutError' ? '원격 서버 응답 시간이 초과되었습니다.' : err.message;
    return send(res, 502, { error: msg || '원격 서버에 연결할 수 없습니다.' });
  }
}

// ---------- 정적 파일 ----------
function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Forbidden', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
  if (url.pathname.startsWith('/api/')) return handleApi(req, res, url);
  serveStatic(req, res, url);
});

server.listen(PORT, HOST, () => {
  console.log(`📻 MyPodcast 실행 중: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});
