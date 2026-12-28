# mypodcast
나만의 팟캐스트 - node.js + javascript --> Android 로.. (by claude code)

## 📻 MyPodcast — 인터넷 라디오 & 팟캐스트 플레이어

브라우저에서 동작하는 인터넷 라디오 + 팟캐스트 플레이어입니다. 외부 패키지 없이 Node.js(18 이상)만 있으면 실행됩니다.
자세한 구조와 동작 원리는 [docs/index.html](docs/index.html) 문서를 참고하세요.

## 실행

```bash
npm install   # 처음 한 번 (Android 빌드용 패키지)
npm start
# 또는
node server.js
```

브라우저에서 http://localhost:3000 을 엽니다. 포트는 `PORT=4000 npm start` 처럼 바꿀 수 있습니다.

## 기능

**라디오**
- 전 세계 3만여 개 인터넷 라디오 검색 ([Radio Browser](https://www.radio-browser.info) API)
- 국가 필터(기본: 한국), 장르 태그(K-POP, 뉴스, 재즈, 클래식 …)
- KBS·MBC·SBS 등 HLS(.m3u8) 스트림 지원: 브라우저가 기본 지원하지 않으면 hls.js를 자동으로 불러옴
- 즐겨찾기 ★

**팟캐스트**
- 한국 인기 팟캐스트 차트, 키워드 검색 (Apple Podcasts 검색 API)
- RSS 주소를 직접 붙여넣어 열기
- 구독, 에피소드 들음 표시, **이어 듣기**(재생 위치 자동 저장)
- 에피소드가 끝나면 목록의 다음 에피소드 자동 재생

**플레이어**
- 15초 뒤로 / 30초 앞으로, 탐색 바, 재생 속도(0.8–2배), 볼륨/음소거
- 취침 타이머(15/30/45/60/90분)
- 키보드: `Space` 재생/정지, `←` `→` 이동, `M` 음소거
- 미디어 키 및 잠금 화면 컨트롤 (Media Session API)

즐겨찾기·구독·재생 위치는 브라우저의 localStorage에 저장됩니다.

## Android 앱 (APK)

[Capacitor](https://capacitorjs.com)로 같은 웹 화면을 안드로이드 앱으로 감쌉니다.
앱에는 Node 서버가 없으므로, `/api/*` 요청은 `app.js`가 네이티브 HTTP(CapacitorHttp)로 직접 처리합니다.

**설치:** `MyPodcast-debug.apk`를 휴대폰에 복사해서 열면 됩니다 ("출처를 알 수 없는 앱 설치" 허용 필요).
또는 USB 디버깅을 켜고 `adb install -r MyPodcast-debug.apk`.

**다시 빌드:** (Android Studio 설치 필요 — 내장 JDK 21과 Android SDK 사용)

```bash
npm run android:apk     # 웹 파일 동기화 + 디버그 APK 빌드 → MyPodcast-debug.apk
npm run android:open    # Android Studio에서 열기
```

`public/`의 웹 코드를 고친 뒤에는 `npm run android:apk`만 다시 실행하면 됩니다.

**앱 전용 기능**
- 백그라운드 재생: 화면을 끄거나 다른 앱으로 가도 계속 재생 (포그라운드 서비스 `PlaybackService.java`)
- 알림창·잠금 화면 미디어 컨트롤, 블루투스/이어폰 버튼 (재생/일시정지/15초 뒤로/다음/닫기)
- 뒤로 가기: 앱 안 화면 이동 → 마지막엔 앱을 종료하지 않고 백그라운드로 (재생 유지)
- 최근 앱 목록에서 밀어서 닫으면 재생 종료

**참고**
- `android/gradle.properties`의 `org.gradle.java.home`과 `android/local.properties`의 `sdk.dir`은 이 PC 경로입니다. 다른 PC에서는 맞게 고치세요. (`local.properties`는 git에 올라가지 않습니다.)
- 디버그 APK는 개인 설치용입니다. Play 스토어 배포에는 서명된 릴리스 빌드(AAB)가 필요합니다.

## 구조

```
server.js          정적 파일 제공 + API 프록시 (RSS 피드, 검색 — CORS 우회)
public/index.html  화면
public/style.css   스타일
public/app.js      플레이어 로직 (+ 앱에서 쓰는 네이티브 API 처리)
public/vendor/     capacitor.js, hls.min.js (npm run vendor 로 갱신)
capacitor.config.json
android/           안드로이드 프로젝트
  app/src/main/java/com/mypodcast/app/
    MainActivity.java          뒤로 가기 처리, 플러그인 등록
    PlaybackService.java       백그라운드 재생 서비스 + 미디어 알림
    PlaybackServicePlugin.java JS ↔ 서비스 연결
docs/              기술 문서 (HTML + SVG 그림)
```

| 엔드포인트 | 설명 |
|---|---|
| `GET /api/radio/search?name=&tag=&countrycode=` | 라디오 방송국 검색 |
| `GET /api/podcasts/top?country=KR` | 인기 팟캐스트 |
| `GET /api/podcasts/search?q=` | 팟캐스트 검색 |
| `GET /api/feed?url=` | RSS 피드 가져오기 |

서버는 기본적으로 `127.0.0.1`에만 열립니다. 같은 네트워크의 다른 기기(휴대폰 등)에서 쓰려면 `HOST=0.0.0.0 npm start`로 실행하세요.
