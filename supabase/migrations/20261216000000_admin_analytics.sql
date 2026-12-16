-- Admin Analytics Schema & Atomic RPCs for US Screener

create table if not exists public.daily_stats (
  stat_date date primary key,
  unique_visitors int not null default 0,
  page_views int not null default 0,
  excel_downloads int not null default 0,
  excel_downloads_en int not null default 0,
  excel_downloads_ko int not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.visitor_daily_uniques (
  stat_date date not null,
  visitor_hash text not null,
  created_at timestamptz not null default now(),
  primary key (stat_date, visitor_hash)
);

create table if not exists public.download_events (
  id bigint generated always as identity primary key,
  stat_date date not null,
  ticker text not null,
  language text not null check (language in ('en', 'ko')),
  visitor_hash text not null,
  elapsed_ms int,
  created_at timestamptz not null default now()
);

create index if not exists idx_download_events_stat_date
  on public.download_events (stat_date);

create index if not exists idx_download_events_ticker
  on public.download_events (ticker);

create index if not exists idx_download_events_created_at
  on public.download_events (created_at desc);

alter table public.daily_stats enable row level security;
alter table public.visitor_daily_uniques enable row level security;
alter table public.download_events enable row level security;

create or replace function public.record_site_visit(
  p_stat_date date,
  p_visitor_hash text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inserted int := 0;
begin
  insert into public.visitor_daily_uniques (stat_date, visitor_hash)
  values (p_stat_date, p_visitor_hash)
  on conflict do nothing;

  get diagnostics v_inserted = row_count;

  insert into public.daily_stats (
    stat_date,
    unique_visitors,
    page_views,
    updated_at
  )
  values (
    p_stat_date,
    v_inserted,
    1,
    now()
  )
  on conflict (stat_date) do update
    set unique_visitors = public.daily_stats.unique_visitors + excluded.unique_visitors,
        page_views = public.daily_stats.page_views + 1,
        updated_at = now();
end;
$$;

create or replace function public.record_excel_download(
  p_stat_date date,
  p_ticker text,
  p_language text,
  p_visitor_hash text,
  p_elapsed_ms int
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.download_events (
    stat_date,
    ticker,
    language,
    visitor_hash,
    elapsed_ms
  )
  values (
    p_stat_date,
    p_ticker,
    p_language,
    p_visitor_hash,
    p_elapsed_ms
  );

  insert into public.daily_stats (
    stat_date,
    excel_downloads,
    excel_downloads_en,
    excel_downloads_ko,
    updated_at
  )
  values (
    p_stat_date,
    1,
    case when p_language = 'en' then 1 else 0 end,
    case when p_language = 'ko' then 1 else 0 end,
    now()
  )
  on conflict (stat_date) do update
    set excel_downloads = public.daily_stats.excel_downloads + 1,
        excel_downloads_en = public.daily_stats.excel_downloads_en + case when p_language = 'en' then 1 else 0 end,
        excel_downloads_ko = public.daily_stats.excel_downloads_ko + case when p_language = 'ko' then 1 else 0 end,
        updated_at = now();
end;
$$;

create or replace function public.get_top_tickers(
  p_stat_date date default null,
  p_limit int default 20
)
returns table (
  ticker text,
  count bigint,
  en bigint,
  ko bigint
)
language sql
security definer
set search_path = public
as $$
  select
    de.ticker,
    count(*)::bigint as count,
    count(*) filter (where de.language = 'en')::bigint as en,
    count(*) filter (where de.language = 'ko')::bigint as ko
  from public.download_events de
  where p_stat_date is null or de.stat_date = p_stat_date
  group by de.ticker
  order by count desc, de.ticker asc
  limit greatest(coalesce(p_limit, 20), 1);
$$;

revoke all on function public.record_site_visit(date, text) from public, anon, authenticated;
grant execute on function public.record_site_visit(date, text) to service_role;

revoke all on function public.record_excel_download(date, text, text, text, int) from public, anon, authenticated;
grant execute on function public.record_excel_download(date, text, text, text, int) to service_role;

revoke all on function public.get_top_tickers(date, int) from public, anon, authenticated;
grant execute on function public.get_top_tickers(date, int) to service_role;
