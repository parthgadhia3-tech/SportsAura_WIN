-- Demo tracking: which venue links were opened, how far people got, how long
-- they stayed. Anonymous: a random visit id per browser tab, the venue
-- preset, an optional recipient label from the link (&r=manager), the step
-- reached and phone or computer. No IP, no name, no device id.

create table public.demo_events (
  id        bigint generated always as identity primary key,
  visit_id  uuid not null,
  venue     text not null check (venue ~ '^[a-z0-9-]{1,40}$'),
  ref       text check (ref is null or ref ~ '^[A-Za-z0-9_-]{1,40}$'),
  event     text not null check (event in ('open', 'start', 'joined', 'q1', 'q2', 'q3', 'board', 'champion', 'venue', 'brand_spaces', 'restart', 'ping')),
  mobile    boolean,
  at        timestamptz not null default now()
);
create index demo_events_visit_idx on public.demo_events (visit_id, at);
create index demo_events_venue_idx on public.demo_events (venue, at desc);
alter table public.demo_events enable row level security;
create policy demo_events_read on public.demo_events for select to authenticated
  using (private.has_role('{admin,game_master}'));

-- Called by the public demo page. Capped so it can't be used to flood the table.
create function public.log_demo_event(p_visit uuid, p_venue text, p_ref text, p_event text, p_mobile boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_visit is null or p_venue !~ '^[a-z0-9-]{1,40}$' then return; end if;
  if (select count(*) from public.demo_events where visit_id = p_visit) >= 150 then return; end if;
  if (select count(*) from public.demo_events where at > now() - interval '1 hour') >= 20000 then return; end if;
  -- One of each step per visit; pings (time on page) as they come.
  if p_event <> 'ping' and exists (select 1 from public.demo_events where visit_id = p_visit and event = p_event) then return; end if;
  insert into public.demo_events (visit_id, venue, ref, event, mobile)
  values (p_visit, p_venue, nullif(left(regexp_replace(coalesce(p_ref, ''), '[^A-Za-z0-9_-]', '', 'g'), 40), ''), p_event, p_mobile);
exception when check_violation then
  return;
end $$;
revoke all on function public.log_demo_event(uuid, text, text, text, boolean) from public;
grant execute on function public.log_demo_event(uuid, text, text, text, boolean) to anon, authenticated;

-- One row per visit for the CMS.
create function public.demo_visits(p_days integer default 30)
returns table(visit_id uuid, venue text, ref text, mobile boolean, first_at timestamptz, last_at timestamptz,
              seconds integer, steps text[], furthest text)
language sql stable security definer set search_path = public, pg_temp as $$
  with v as (
    select e.visit_id, min(e.venue) as venue, min(e.ref) as ref, bool_or(e.mobile) as mobile,
           min(e.at) as first_at, max(e.at) as last_at,
           array_agg(distinct e.event) filter (where e.event <> 'ping') as steps
      from public.demo_events e
     where e.at > now() - make_interval(days => greatest(1, least(p_days, 365)))
     group by e.visit_id
  )
  select v.visit_id, v.venue, v.ref, v.mobile, v.first_at, v.last_at,
         extract(epoch from (v.last_at - v.first_at))::int, v.steps,
         (select s from unnest(array['brand_spaces', 'venue', 'champion', 'board', 'q3', 'q2', 'q1', 'joined', 'start', 'open']) with ordinality as o(s, n)
           where s = any (v.steps) order by n limit 1)
    from v
   where private.has_role('{admin,game_master}')
   order by v.first_at desc
   limit 500;
$$;
revoke all on function public.demo_visits(integer) from public, anon;
grant execute on function public.demo_visits(integer) to authenticated;
