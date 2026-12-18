-- Period-filtered ticker download aggregation RPC & composite index

create index if not exists idx_download_events_date_created
  on public.download_events (stat_date desc, created_at desc);

create or replace function public.get_ticker_download_stats(
  p_start_date date default null,
  p_end_date date default null,
  p_limit integer default 200
)
returns table (
  ticker text,
  total_count bigint,
  en_count bigint,
  ko_count bigint,
  unique_downloaders bigint,
  avg_elapsed_ms integer,
  last_downloaded_at timestamptz
)
language sql
security definer
set search_path = public
as $$
  select
    de.ticker,
    count(*)::bigint as total_count,
    count(*) filter (where de.language = 'en')::bigint as en_count,
    count(*) filter (where de.language = 'ko')::bigint as ko_count,
    count(distinct de.visitor_hash)::bigint as unique_downloaders,
    round(avg(de.elapsed_ms))::integer as avg_elapsed_ms,
    max(de.created_at) as last_downloaded_at
  from public.download_events de
  where (p_start_date is null or de.stat_date >= p_start_date)
    and (p_end_date is null or de.stat_date <= p_end_date)
  group by de.ticker
  order by total_count desc, last_downloaded_at desc, de.ticker asc
  limit greatest(coalesce(p_limit, 200), 1);
$$;

revoke all on function public.get_ticker_download_stats(date, date, integer) from public, anon, authenticated;
grant execute on function public.get_ticker_download_stats(date, date, integer) to service_role;
