# ai-office-web

**AI 비서실 대시보드** — GitHub Pages(Public)에 올리는 정적 웹.
빌드 도구 없음. 비밀값 없음. 여기서 다루는 값은 모두 공개 값이다.

| 파일 | 역할 |
| --- | --- |
| `index.html` | 로그인 게이트 + 탭 2개 화면 구조 |
| `style.css` | 3인 색 구분, 말풍선·배지, 390px 대응 반응형 |
| `app.js` | 로그인, 25초/28초 폴링, 회의 렌더링, ack, 정리·되돌리기 |
| `config.js` | `GOOGLE_CLIENT_ID` · `RELAY_URL` (플레이스홀더만) |

## 채울 값 (공개 값 2개)

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "<구글 클라이언트 ID>.apps.googleusercontent.com",
  RELAY_URL: "https://<render 주소>",
};
```

`RELAY_SHARED_KEY` 같은 비밀값은 **이 저장소에 절대 넣지 않는다**. 브라우저는 세션 토큰만 쓴다.

## 화면

### 비서실 지시 탭

* 대상 선택: **메타 뮤즈 · 카리나** 또는 **피클 AI**
* 한 번 지시 → 25초마다 새 답변 확인
* 화면에 뜬 항목은 즉시 `ack` (서버 보관 정책에서 "확인됨"으로 표시)
* 답변 카드: 대상 칩 + 시각 + 지시 원문 + 답변(또는 대기 안내)

### 에이전트 채팅방 탭

* 28초마다 피드 동기화, 말풍선 대화
* **3인 구분**
  * 사용자 — 오른쪽 노랑 `#FEE500`
  * 피클 AI — 왼쪽 민트
  * 메타 뮤즈/카리나 — 왼쪽 연보라
  * 아바타 · 이름표 · 말풍선이 각각 분리
* 1턴 머리말 `[자동 회의 n/m] 주제:` 는 떼고 **주제 원문만** 노란 말풍선으로
* 2턴 이후 중계문은 말풍선 대신 가운데 한 줄 배지
  `🤝 회의 2/4 · 피클 AI에게 전달 중` (펼치기 없음)
* 메시지마다 `n/N` 배지, 상태줄은 `다음 답변을 기다려요 · 피클 AI`
* 회의가 끝나면 `회의 4/4 종료 · 마지막 답변까지 받았어요`
* `정리` / `되돌리기` 는 **화면에서만** 동작(서버 상태를 바꾸지 않음)

### 입력창 위 토글

* `💬 1회 질문` / `🤝 자동 회의`
* 회의를 켜면 `4턴` · `6턴` · `8턴` 알약이 뜨고 기본은 **4턴**
* 고른 값은 `meeting_turns` 로 전송, 선택은 `sessionStorage` 에 저장
* 안내 문구와 placeholder 가 턴 수에 맞춰 바뀐다
  * 예: `6턴 회의 · 주제를 보내면 뮤즈 → 피클 순서로 6턴 이어서 대화해요.`

## 인증

1. Google Identity Services 로 ID 토큰을 받는다.
2. `POST {RELAY_URL}/api/auth/google` 로 교환 → **세션 토큰**
3. 토큰은 `sessionStorage` 에만 저장한다(탭을 닫으면 사라짐). `localStorage` 는 쓰지 않는다.
4. 어떤 호출이든 `401` 이면 즉시 로그아웃 화면으로 돌아간다.

`config.js` 값이 아직 플레이스홀더면 로그인 화면에 안내가 뜨고 로그인을 시도하지 않는다.

## 로컬에서 보기

```bash
cd ai-office-web
python3 -m http.server 5500
# http://localhost:5500
```

렌더러 서버가 `http://localhost:5500` 을 허용하도록 `ALLOWED_ORIGINS` 에 넣어 두면 로컬에서도 로그인된다.
(기본값에 `http://localhost:5500`, `http://127.0.0.1:5500` 이 포함되어 있다.)

## GitHub Pages 배포

1. 저장소 **Public** 확인 → Settings → Pages
2. Source: `Deploy from a branch`, Branch: `main` / `/ (root)`
3. 몇 분 뒤 `https://<github-user>.github.io/ai-office-web/` 접속
4. Google Cloud 콘솔 → OAuth 클라이언트 → **승인된 JavaScript 원본**에 그 주소를 추가
5. Render 의 `ALLOWED_ORIGINS` 에 같은 주소를 추가

## 390px 확인

`@media (max-width: 430px)` 에서 여백·아바타·글자 크기를 줄인다.
말풍선 최대 폭 82%, 알약은 줄바꿈 허용, 입력창은 `max-height: 30vh`.
iOS 안전 영역(`env(safe-area-inset-bottom)`)을 반영해 홈 인디케이터에 가리지 않는다.
