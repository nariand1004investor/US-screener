# CLAUDE.md — US Screener 유지보수 가이드

## 1. 프로젝트 개요 및 스택
- **서비스명:** 미국 상장기업 스크리너 (`https://us-screener-two.vercel.app`)
- **프레임워크:** Next.js `16.4.6` (`--webpack`), React 19, TypeScript, Tailwind CSS v4
- **배포/인프라:** Vercel (`wise-investing/us-screener`), GitHub Actions (일일 시총·주가·PER·배당률 자동 갱신), Supabase PostgreSQL (`us-screener-analytics`)
- **Next.js 16 주의사항:** `AGENTS.md` 규칙에 따라 Next.js API 변경점이 있으므로 수정 전 `node_modules/next/dist/docs/` 확인 권장 (`cookies()` 비동기 `await`, `after()` from `"next/server"` 등).

## 2. 주요 디렉터리 및 파일 구조

### 앱 페이지 · API 라우트 (`src/app/`)
| 경로 | 역할 | 비고 |
| :--- | :--- | :--- |
| `src/app/layout.tsx` | 루트 레이아웃, `<VisitTracker />` 마운트 | `lang="ko"` |
| `src/app/page.tsx` | 메인 스크리너 서버 진입점 | 정적 데이터 로드 |
| `src/app/admin/page.tsx` | 관리자 통계 페이지 (`/admin`) | `robots: noindex, nofollow`, 서버 쿠키 검증 |
| `src/app/api/export-excel/route.ts` | SEC 10-K 10개년 영문/한글 엑셀 생성 API | `POST`, `maxDuration = 60`, 성공 시 `after()`로 다운로드 기록 |
| `src/app/api/analytics/visit/route.ts` | 익명화 일일 방문자(UV/PV) 기록 API | `POST`, 어드민 쿠키·로컬호스트(`x-force-track: 1` 제외)·봇 제외 |
| `src/app/api/admin/login/route.ts` | 관리자 로그인 (`ADMIN_SECRET` 검증 및 쿠키 발급) | `POST`, `us_screener_admin` HttpOnly 쿠키(30일) |
| `src/app/api/admin/logout/route.ts` | 관리자 로그아웃 (쿠키 만료) | `POST` |
| `src/app/api/admin/stats/route.ts` | 관리자 통계 조회 API (미인증 시 `401`) | 기본(요약), `?mode=badge`, `?mode=tickers&range=today\|7d\|30d\|all`, `?mode=logs&range=...&lang=all\|en\|ko&q=...` |

### 프론트엔드 컴포넌트 (`src/components/`)
- `ScreenerClient.tsx`: 14컬럼 테이블, 정렬(시총/PER/배당률/재무), 엑셀식 컬럼 필터(`ColumnFilterPopover.tsx`), 열 너비 드래그 조절(`localStorage`), 개인 메모 필터/백업 툴바(`TickerNotePopover.tsx`), 영문/한글 엑셀 다운로드 및 Gemini BYOK(`ApiKeyModal.tsx`), 헤더 `<AdminSecretBadge />`
- `CompanyHoverCell.tsx`, `MetricHoverCell.tsx`, `MetricHistoryChart.tsx`, `DividendHoverCell.tsx`, `PriceHoverCell.tsx`, `PriceHistoryChart.tsx`: 기업 개요 및 10개년 재무·배당·월봉 주가 호버 팝업
- `AdminDashboard.tsx`: 3개 탭 대시보드 UI
  - **탭 1 (`전체 요약`):** Today/Total 4종 KPI 카드, 일별 30일/월별 12개월 추이 차트·표, 오늘/전체 인기 TOP 5 (탭 2 바로 이동 연결)
  - **탭 2 (`종목별 통계`):** KST 4단계 기간(`오늘`/`최근 7일`/`최근 30일`/`전체`), 4칸 요약 배너, 검색·언어 필터·정렬, UTF-8 BOM `CSV 다운로드`, 종목별 점유율·순이용자·평균 소요시간·`로그` 점프 버튼
  - **탭 3 (`다운로드 로그`):** KST 4단계 기간, 티커/기업명 디바운스 검색, 언어 필터, 최근 최대 100건 로그(생성시간 15초/30초 초과 강조)
- `AdminSecretBadge.tsx`: 인증된 운영자 브라우저 헤더에서만 노출되는 `/admin` 바로가기 배지 (`401` 시 `null`)
- `VisitTracker.tsx`: `/admin` 제외 방문 트래커 (`sessionStorage` KST 일자 중복 호출 방지)

### 핵심 서버/공용 모듈 (`src/lib/`)
- `src/lib/secExcelExporter.js` (+ `.d.ts`): SEC EDGAR(`submissions`, `companyfacts`, `FilingSummary.xml`, `R*.htm`) 기반 10년치 IS/BS/CF 범용 파서 및 ExcelJS 생성기
- `src/lib/analytics.ts`: Supabase PostgREST/RPC 연동, KST(`Asia/Seoul`) 날짜 범위 계산(`today|7d|30d|all`), `revenue_screener.json` 메모리 캐시 메타데이터 조인
- `src/lib/adminAuth.ts`: `ADMIN_SECRET` 기반 HMAC-SHA256 토큰 생성/검증(`crypto.timingSafeEqual`)
- `src/lib/koreanLabels.ts`, `src/lib/format.ts`, `src/lib/notes.ts`: 한글 섹터/산업/국가 매핑, 수치 포맷, 비공개 메모 저장소 유틸

### 데이터 수집 · 자동화 (`scripts/`, `.github/workflows/`)
- `scripts/update_market_cap.py`: Nasdaq Screener(12초·2회) → 실패 시 TradingView America Scanner 자동 폴백 + 환율 API 기반 일일 시총/주가 갱신, PER/배당률은 SEC 순이익·배당 기반 자체 계산, `price_history.json` 증분 갱신. 검증: `python scripts/update_market_cap.py --source tradingview --dry-run` (파일 미기록)
- `scripts/build_revenue_data.py`, `scripts/build_price_history.py`, `scripts/build_company_descriptions.py`: 정적 데이터 빌드 스크립트
- `scripts/batch_audit.mjs`: SEC 엑셀 추출 회귀/정합성/속도 배치 감사 스크립트
- `.github/workflows/daily-market-cap.yml`: 한국시간 화~토 오전 07:30 (`cron: '30 22 * * 1-5'`) 자동 갱신·커밋·푸시

## 3. Supabase 구성 (`us-screener-analytics`)
- **Project Ref:** `nxyazagtacbiclyfpvjp` (Region: `ap-northeast-2`)
- **테이블 (모두 RLS 활성화, `anon`/`authenticated` 직접 접근 차단):**
  - `public.daily_stats` (`stat_date` PK, `unique_visitors`, `page_views`, `excel_downloads`, `excel_downloads_en`, `excel_downloads_ko`, `updated_at`)
  - `public.visitor_daily_uniques` (`(stat_date, visitor_hash)` PK — IP 원문 미저장 SHA-256 일별 해시)
  - `public.download_events` (`id`, `stat_date`, `ticker`, `language`, `visitor_hash`, `elapsed_ms`, `created_at` + 인덱스 `idx_download_events_stat_date`, `idx_download_events_ticker`, `idx_download_events_created_at`, `idx_download_events_date_created`)
- **RPC 함수 (`SECURITY DEFINER`, `service_role` 전용 실행 권한):**
  - `public.record_site_visit(p_stat_date date, p_visitor_hash text)`
  - `public.record_excel_download(p_stat_date date, p_ticker text, p_language text, p_visitor_hash text, p_elapsed_ms int)`
  - `public.get_top_tickers(p_stat_date date default null, p_limit int default 20)`
  - `public.get_ticker_download_stats(p_start_date date default null, p_end_date date default null, p_limit integer default 200)`
- **마이그레이션 파일 (`supabase/migrations/`):**
  - `20261216000000_admin_analytics.sql`
  - `20261218000000_admin_ticker_stats.sql`
  - 원격 반영 명령: `npx supabase db push --remote=nxyazagtacbiclyfpvjp --include-all --yes`

## 4. 자주 쓰는 개발 · 검증 명령어
- 개발 서버: `npm run dev` (`next dev --webpack`)
- 타입 체크: `npx tsc --noEmit`
- 프로덕션 빌드: `npm run build` (`next build --webpack` — 커밋 전 필수 통과 확인)
- 시총/주가 수동 갱신: `npm run update:market`
- 엑셀 파서 배치 감사: `npm run audit:top` / `npm run audit:diverse` / `npm run audit:retry`

## 5. 필수 유지보수 규칙 (절대 준수)
1. **`secExcelExporter.js` 특정 티커 하드코딩 금지:** 개별 종목 예외를 티커명으로 분기·하드코딩하지 말고, XBRL 태그·`FilingSummary.xml`·`R*.htm`·소계 정합성 검증 등 **범용 파싱 로직**으로 해결할 것.
2. **원격 Supabase 실데이터 절대 삭제/`TRUNCATE` 금지:** `nxyazagtacbiclyfpvjp`에는 실사용 데이터가 누적 중이므로 기존 테이블을 `TRUNCATE`하거나 실데이터를 삭제·변조하지 말 것. 검증은 읽기 전용 조회로 수행하고, 스키마 수정이 필요하면 기존 마이그레이션 파일을 고치지 말고 **새 마이그레이션 SQL 파일을 추가**해 `db push`할 것.
3. **`.env.local` 커밋 금지 및 서버 전용 키 노출 금지:** `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_SECRET`, `SEC_USER_EMAIL`은 서버 전용으로만 사용하며, `NEXT_PUBLIC_*`로 노출하거나 Git 커밋·응답 로그에 원문을 출력하지 말 것.
4. **`/admin` 메인 네비게이션 비노출 유지:** `/admin`은 `robots: noindex, nofollow`를 유지하고 일반 네비게이션에 링크를 추가하지 말 것(`AdminSecretBadge`는 관리자 쿠키 검증 성공 시에만 표시). 모든 `/api/admin/stats` 분기는 반드시 `isAdminRequest(req)` 미인증 시 `401`을 반환할 것.
5. **대용량 JSON (`public/data/revenue_screener.json`) 전체 읽기 금지:** 토큰·컨텍스트 보호를 위해 전체 파일을 `read_file`로 읽지 말고, 필요 시 짧은 스크립트로 스키마 키나 샘플 수 건만 확인할 것.
6. **GitHub Actions 일일 자동 커밋 충돌 방지:** 작업 시작 전 또는 푸시 전 필요 시 `git pull -4 origin main` (또는 `git pull -4 --rebase origin main`)으로 원격 최신 커밋을 먼저 동기화할 것.
