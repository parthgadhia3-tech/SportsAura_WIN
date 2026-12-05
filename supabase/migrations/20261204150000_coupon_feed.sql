-- Affiliate coupon feed (Admitad) + programs with payout model + dashboard.
--
--  * coupon_programs: one row per affiliate program (brand), e.g. "Myntra" on
--    Admitad. Holds how we earn (CPS, CPA, CPL, CPI, CPC...), the rate as
--    text, and a pause switch that stops every coupon of that brand.
--  * coupon_campaigns gains feed columns: where it came from (ext_source,
--    ext_id), when it starts, whether the last feed run still had it
--    (feed_status), and a note explaining any problem.
--  * code_mode 'none': a deal with no code, only a "Use it" link.
--  * coupon_dashboard / coupon_daily: counts for the CMS dashboard.
--    Only counts, never who.

create table public.coupon_programs (
  key          text primary key check (key ~ '^[a-z]+:[A-Za-z0-9_.-]{1,80}$'),
  source       text not null check (source in ('admitad', 'direct')),
  name         text not null check (char_length(btrim(name)) between 1 and 120),
  payout_model text not null default 'Unknown' check (payout_model in ('CPS', 'CPA', 'CPL', 'CPI', 'CPC', 'CPM', 'Fixed', 'Unknown')),
  payout_rate  text check (payout_rate is null or char_length(payout_rate) <= 60),
  notes        text check (notes is null or char_length(notes) <= 300),
  is_paused    boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
alter table public.coupon_programs enable row level security;
create policy coupon_programs_read on public.coupon_programs for select to authenticated
  using (private.has_role('{admin,game_master}'));
create policy coupon_programs_write on public.coupon_programs for all to authenticated
  using (private.has_role('{admin,game_master}')) with check (private.has_role('{admin,game_master}'));

alter table public.coupon_campaigns
  add column program_key  text references public.coupon_programs(key) on delete set null,
  add column ext_source   text check (ext_source is null or ext_source in ('admitad')),
  add column ext_id       text check (ext_id is null or char_length(ext_id) <= 80),
  add column starts_at    timestamptz,
  add column feed_status  text check (feed_status is null or feed_status in ('valid', 'removed', 'invalid')),
  add column feed_note    text check (feed_note is null or char_length(feed_note) <= 200),
  add column last_seen_at timestamptz,
  add constraint coupon_campaigns_ext_uniq unique (ext_source, ext_id);
create index coupon_campaigns_program_idx on public.coupon_campaigns (program_key);

-- Deals with no code: allowed when there is a link to use them.
alter table public.coupon_campaigns drop constraint if exists coupon_campaigns_code_mode_check;
alter table public.coupon_campaigns add constraint coupon_campaigns_code_mode_check
  check (code_mode is null or code_mode in ('shared', 'unique', 'none'));
alter table public.coupon_campaigns drop constraint campaign_source_ok;
alter table public.coupon_campaigns add constraint campaign_source_ok check (
  (source = 'partner' and partner_id is not null)
  or (source = 'direct' and brand_name is not null and offer_headline is not null
      and (code_mode = 'unique'
           or (code_mode = 'shared' and shared_code is not null)
           or (code_mode = 'none' and redeem_url is not null)))
);

-- One place that says whether a campaign can be handed out right now.
create function private.campaign_live(c public.coupon_campaigns)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select c.is_active
     and (c.ends_at is null or c.ends_at > now())
     and (c.starts_at is null or c.starts_at <= now())
     and coalesce(c.feed_status, 'valid') = 'valid'
     and (c.program_key is null or not exists (
           select 1 from public.coupon_programs pr where pr.key = c.program_key and pr.is_paused))
     and (c.source = 'direct' or exists (
           select 1 from public.coupon_partners p where p.id = c.partner_id and p.is_active));
$$;

-- Event coupons first; the bucket only when the event has none.
create or replace function private.queue_coupons(p_question uuid)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  q public.questions;
  a record;
  camps uuid[];
  bucket boolean := false;
  pick public.coupon_campaigns;
  code_row public.coupon_codes;
  iid uuid;
  n int := 0;
  k int;
  tries int;
  ok boolean;
begin
  select * into q from public.questions where id = p_question;
  select array_agg(c.id order by c.created_at) into camps
    from public.coupon_campaigns c
   where c.match_id = q.match_id and private.campaign_live(c);
  if camps is null then
    select array_agg(c.id order by c.created_at) into camps
      from public.coupon_campaigns c
     where c.match_id is null and private.campaign_live(c);
    bucket := true;
  end if;
  if camps is null then return 0; end if;

  for a in
    select an.id, an.user_id,
           (select count(*) from public.coupon_issues ci
             where ci.user_id = an.user_id and (bucket or ci.match_id = q.match_id)) as had
      from public.answers an
      join public.users u on u.id = an.user_id and u.deleted_at is null
     where an.question_id = q.id and an.is_correct
       and not exists (select 1 from public.coupon_issues x where x.answer_id = an.id)
     order by an.answered_at
  loop
    k := a.had;   -- rotate brands per player, across matches for the bucket
    tries := 0;
    pick := null;
    code_row := null;
    while tries < cardinality(camps) loop
      select * into pick from public.coupon_campaigns where id = camps[1 + (k + tries) % cardinality(camps)] for update;
      ok := (pick.total_cap is null or (select count(*) from public.coupon_issues where campaign_id = pick.id) < pick.total_cap)
        and (pick.per_player_cap is null or (select count(*) from public.coupon_issues where campaign_id = pick.id and user_id = a.user_id) < pick.per_player_cap);
      if ok and pick.source = 'direct' and pick.code_mode = 'unique' then
        select * into code_row from public.coupon_codes where campaign_id = pick.id and issue_id is null
         order by created_at limit 1 for update skip locked;
        ok := code_row.id is not null;
      end if;
      exit when ok;
      pick := null;
      tries := tries + 1;
    end loop;
    continue when pick.id is null;

    insert into public.player_refs (user_id) values (a.user_id) on conflict do nothing;
    if pick.source = 'partner' then
      insert into public.coupon_issues (campaign_id, partner_id, answer_id, user_id, match_id, question_id)
      values (pick.id, pick.partner_id, a.id, a.user_id, q.match_id, q.id)
      returning id into iid;
    else
      insert into public.coupon_issues (campaign_id, answer_id, user_id, match_id, question_id, status, code, link,
                                        title, brand_name, brand_logo_url, offer_headline, offer_detail, terms,
                                        expires_at, issued_at)
      values (pick.id, a.id, a.user_id, q.match_id, q.id, 'issued',
              case pick.code_mode when 'unique' then code_row.code when 'shared' then pick.shared_code end,
              pick.redeem_url, pick.title, pick.brand_name, pick.brand_logo_url, pick.offer_headline,
              pick.offer_detail, pick.terms, pick.ends_at, now())
      returning id into iid;
      if code_row.id is not null then
        update public.coupon_codes set issue_id = iid where id = code_row.id;
      end if;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- Dashboard: per campaign, all time and in the last p_days.
create function public.coupon_dashboard(p_days integer default 30)
returns table(campaign_id uuid, issued_total integer, issued_window integer, clicks_total integer,
              clicks_window integer, players_window integer, last_issued_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  with w as (select now() - make_interval(days => greatest(1, least(p_days, 365))) as since),
  iss as (
    select i.campaign_id,
           count(*) as total,
           count(*) filter (where i.created_at >= w.since) as win,
           count(distinct i.user_id) filter (where i.created_at >= w.since) as players,
           max(i.created_at) as last_at
      from public.coupon_issues i, w
     where i.status = 'issued'
     group by i.campaign_id
  ),
  clk as (
    select i.campaign_id, count(*) as total, count(*) filter (where k.clicked_at >= w.since) as win
      from public.coupon_clicks k join public.coupon_issues i on i.id = k.issue_id, w
     group by i.campaign_id
  )
  select c.id, coalesce(iss.total, 0)::int, coalesce(iss.win, 0)::int, coalesce(clk.total, 0)::int,
         coalesce(clk.win, 0)::int, coalesce(iss.players, 0)::int, iss.last_at
    from public.coupon_campaigns c
    left join iss on iss.campaign_id = c.id
    left join clk on clk.campaign_id = c.id
   where private.has_role('{admin,game_master}');
$$;
revoke all on function public.coupon_dashboard(integer) from public, anon;
grant execute on function public.coupon_dashboard(integer) to authenticated;

-- Dashboard: coupons handed out and taps per day (India time).
create function public.coupon_daily(p_days integer default 30)
returns table(day date, issued integer, clicks integer)
language sql stable security definer set search_path = public, pg_temp as $$
  with d as (
    select generate_series((now() at time zone 'Asia/Kolkata')::date - (greatest(1, least(p_days, 365)) - 1),
                           (now() at time zone 'Asia/Kolkata')::date, interval '1 day')::date as day
  )
  select d.day,
         (select count(*) from public.coupon_issues i
           where i.status = 'issued' and (i.created_at at time zone 'Asia/Kolkata')::date = d.day)::int,
         (select count(*) from public.coupon_clicks k
           where (k.clicked_at at time zone 'Asia/Kolkata')::date = d.day)::int
    from d
   where private.has_role('{admin,game_master}')
   order by d.day;
$$;
revoke all on function public.coupon_daily(integer) from public, anon;
grant execute on function public.coupon_daily(integer) to authenticated;

-- ---------------------------------------------------------------------
-- Feed sync. The server parses and checks the feed, then hands the good
-- rows to feed_sync in one call. One audit line per run instead of one
-- per coupon, and a run log the dashboard shows.
-- ---------------------------------------------------------------------
create table public.coupon_feed_runs (
  id          bigint generated always as identity primary key,
  source      text not null,
  trigger     text not null check (trigger in ('cron', 'manual', 'upload')),
  ran_at      timestamptz not null default now(),
  rows_total  integer not null default 0,
  added       integer not null default 0,
  updated     integer not null default 0,
  removed     integer not null default 0,
  skipped     integer not null default 0,
  reasons     jsonb not null default '{}'::jsonb,
  error       text
);
alter table public.coupon_feed_runs enable row level security;
create policy coupon_feed_runs_read on public.coupon_feed_runs for select to authenticated
  using (private.has_role('{admin,game_master}'));

drop trigger coupon_campaigns_audit on public.coupon_campaigns;
create trigger coupon_campaigns_audit after insert or update or delete on public.coupon_campaigns
  for each row when (coalesce(current_setting('app.feed_sync', true), '') <> 'on')
  execute function private.audit_generic();
create trigger coupon_programs_audit after insert or update or delete on public.coupon_programs
  for each row when (coalesce(current_setting('app.feed_sync', true), '') <> 'on')
  execute function private.audit_generic();

create function public.feed_sync(p_source text, p_trigger text, p_rows jsonb, p_full boolean,
                                 p_total integer, p_skipped integer, p_reasons jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  started timestamptz := clock_timestamp();
  n_added int := 0;
  n_updated int := 0;
  n_removed int := 0;
begin
  if p_source not in ('admitad') then raise exception 'unknown source'; end if;
  perform set_config('app.feed_sync', 'on', true);

  insert into public.coupon_programs (key, source, name, payout_model)
  select distinct on (r->>'program_key') r->>'program_key', p_source, left(r->>'program_name', 120),
         coalesce(nullif(r->>'payout_model', ''), 'Unknown')
    from jsonb_array_elements(p_rows) r
  on conflict (key) do update set
    name = excluded.name,
    payout_model = case when coupon_programs.payout_model = 'Unknown' then excluded.payout_model else coupon_programs.payout_model end,
    updated_at = now()
  where coupon_programs.name is distinct from excluded.name
     or (coupon_programs.payout_model = 'Unknown' and excluded.payout_model <> 'Unknown');

  with up as (
    insert into public.coupon_campaigns as c
      (match_id, source, title, brand_name, brand_logo_url, offer_headline, offer_detail, terms, redeem_url,
       code_mode, shared_code, starts_at, ends_at, program_key, ext_source, ext_id, feed_status, feed_note, last_seen_at)
    select null, 'direct', r->>'title', r->>'brand', nullif(r->>'logo', ''), r->>'headline', nullif(r->>'detail', ''),
           nullif(r->>'terms', ''), nullif(r->>'link', ''), r->>'code_mode', nullif(r->>'code', ''),
           nullif(r->>'starts_at', '')::timestamptz, nullif(r->>'ends_at', '')::timestamptz,
           r->>'program_key', p_source, r->>'ext_id', 'valid', nullif(r->>'note', ''), started
      from jsonb_array_elements(p_rows) r
    on conflict (ext_source, ext_id) do update set
      title = excluded.title, brand_name = excluded.brand_name, brand_logo_url = excluded.brand_logo_url,
      offer_headline = excluded.offer_headline, offer_detail = excluded.offer_detail, terms = excluded.terms,
      redeem_url = excluded.redeem_url, code_mode = excluded.code_mode, shared_code = excluded.shared_code,
      starts_at = excluded.starts_at, ends_at = excluded.ends_at, program_key = excluded.program_key,
      feed_status = 'valid', feed_note = excluded.feed_note, last_seen_at = started
    returning (xmax = 0) as inserted
  )
  select count(*) filter (where inserted), count(*) filter (where not inserted) into n_added, n_updated from up;

  if p_full then
    update public.coupon_campaigns
       set feed_status = 'removed', feed_note = 'No longer in the feed (ended or withdrawn by the brand)'
     where ext_source = p_source and coalesce(feed_status, 'valid') = 'valid'
       and (last_seen_at is null or last_seen_at < started);
    get diagnostics n_removed = row_count;
  end if;

  insert into public.coupon_feed_runs (source, trigger, rows_total, added, updated, removed, skipped, reasons)
  values (p_source, p_trigger, p_total, n_added, n_updated, n_removed, p_skipped, coalesce(p_reasons, '{}'::jsonb));

  perform set_config('app.feed_sync', 'off', true);
  perform private.audit('update', 'coupon_feed', p_source, 'Coupon feed synced',
    jsonb_build_object('added', n_added, 'updated', n_updated, 'removed', n_removed, 'skipped', p_skipped));
  return jsonb_build_object('added', n_added, 'updated', n_updated, 'removed', n_removed, 'skipped', p_skipped);
end $$;
revoke all on function public.feed_sync(text, text, jsonb, boolean, integer, integer, jsonb) from public, anon, authenticated;
grant execute on function public.feed_sync(text, text, jsonb, boolean, integer, integer, jsonb) to service_role;
