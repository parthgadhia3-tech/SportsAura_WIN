-- =====================================================================
-- Coupon partner connector.
--  * coupon_partners: one row per coupon company (e.g. JioCoupons). How to
--    call their API: endpoint, auth style, request template, response map.
--    Their API key and signing secret live in coupon_partner_secrets, which
--    no app user can read (only the server, with the service role).
--  * coupon_campaigns: a partner switched on for one event, with optional
--    caps. Several campaigns on one event rotate between brands.
--  * coupon_issues: one row per right answer that earns a coupon. It is the
--    queue the server works through and the player's record of the coupon.
--    The issue id is sent as the idempotency key, so a retry never issues twice.
--  * Partners only ever receive an anonymous player reference.
-- =====================================================================

-- 1. Anonymous player reference -------------------------------------------
create table public.player_refs (
  user_id uuid primary key references public.users(id) on delete cascade,
  ref     text not null unique default 'sa_' || encode(extensions.gen_random_bytes(12), 'hex')
);
alter table public.player_refs enable row level security;

-- 2. Partners --------------------------------------------------------------
create table public.coupon_partners (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (char_length(btrim(name)) between 2 and 60),
  logo_url         text check (logo_url is null or logo_url ~ '^https://[^\s"''()<>]+$'),
  mode             text not null default 'test' check (mode in ('test', 'live')),
  endpoint_url     text check (endpoint_url is null or endpoint_url ~ '^https://[^\s"''<>]+$'),
  auth_type        text not null default 'bearer' check (auth_type in ('none', 'bearer', 'header')),
  auth_header      text not null default 'x-api-key' check (auth_header ~ '^[A-Za-z0-9-]{1,40}$'),
  request_template jsonb not null default '{
    "reference_id": "{{reference_id}}",
    "user_ref": "{{player_ref}}",
    "campaign": "{{campaign_ref}}",
    "event": { "match": "{{match_title}}", "question_id": "{{question_id}}", "answered_at": "{{answered_at}}" }
  }'::jsonb,
  response_map     jsonb not null default '{
    "code": "coupon_code", "link": "redeem_url", "title": "title",
    "description": "description", "expires_at": "expires_at"
  }'::jsonb,
  timeout_ms       integer not null default 8000 check (timeout_ms between 1000 and 20000),
  is_active        boolean not null default true,
  created_at       timestamptz not null default now(),
  constraint live_needs_endpoint check (mode = 'test' or endpoint_url is not null)
);
create table public.coupon_partner_secrets (
  partner_id     uuid primary key references public.coupon_partners(id) on delete cascade,
  api_key        text,
  signing_secret text,
  updated_at     timestamptz not null default now()
);
alter table public.coupon_partners enable row level security;
alter table public.coupon_partner_secrets enable row level security;  -- no policies: server only
create policy coupon_partners_read on public.coupon_partners for select to authenticated using (private.has_role('{admin,game_master}'));
create policy coupon_partners_write on public.coupon_partners for all to authenticated
  using (private.has_role('{admin}')) with check (private.has_role('{admin}'));
create trigger coupon_partners_audit after insert or update or delete on public.coupon_partners
  for each row execute function private.audit_generic();

-- Admins set a key without ever reading it back. Empty string clears it.
create function public.set_partner_secrets(p_partner uuid, p_api_key text default null, p_signing_secret text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform private.require_role('{admin}');
  insert into public.coupon_partner_secrets (partner_id, api_key, signing_secret)
  values (p_partner, nullif(p_api_key, ''), nullif(p_signing_secret, ''))
  on conflict (partner_id) do update set
    api_key        = case when p_api_key is null then coupon_partner_secrets.api_key else nullif(p_api_key, '') end,
    signing_secret = case when p_signing_secret is null then coupon_partner_secrets.signing_secret else nullif(p_signing_secret, '') end,
    updated_at     = now();
  perform private.audit('update', 'coupon_partner_secrets', p_partner::text, 'Partner keys changed', '{}'::jsonb);
end $$;

create function public.partner_secret_status(p_partner uuid)
returns table(has_api_key boolean, has_signing_secret boolean, updated_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.api_key is not null, s.signing_secret is not null, s.updated_at
    from public.coupon_partner_secrets s
   where s.partner_id = p_partner and private.has_role('{admin,game_master}');
$$;

-- 3. Campaigns (a partner on an event) -------------------------------------
create table public.coupon_campaigns (
  id             uuid primary key default gen_random_uuid(),
  match_id       uuid not null references public.matches(id) on delete cascade,
  partner_id     uuid not null references public.coupon_partners(id) on delete restrict,
  title          text not null check (char_length(btrim(title)) between 3 and 80),
  campaign_ref   text check (campaign_ref is null or char_length(campaign_ref) <= 80),
  per_player_cap integer check (per_player_cap is null or per_player_cap between 1 and 100),
  total_cap      integer check (total_cap is null or total_cap between 1 and 1000000),
  is_active      boolean not null default true,
  created_at     timestamptz not null default now()
);
create index coupon_campaigns_match_idx on public.coupon_campaigns (match_id) where is_active;
alter table public.coupon_campaigns enable row level security;
create policy coupon_campaigns_read on public.coupon_campaigns for select to authenticated using (private.has_role('{admin,game_master}'));
create policy coupon_campaigns_write on public.coupon_campaigns for all to authenticated
  using (private.has_role('{admin,game_master}')) with check (private.has_role('{admin,game_master}'));
create trigger coupon_campaigns_audit after insert or update or delete on public.coupon_campaigns
  for each row execute function private.audit_generic();

-- 4. Issues (queue + the player's coupons) ---------------------------------
create table public.coupon_issues (
  id              uuid primary key default gen_random_uuid(),
  campaign_id     uuid not null references public.coupon_campaigns(id) on delete cascade,
  partner_id      uuid not null references public.coupon_partners(id) on delete cascade,
  answer_id       uuid not null unique references public.answers(id) on delete cascade,
  user_id         uuid not null references public.users(id) on delete cascade,
  match_id        uuid not null references public.matches(id) on delete cascade,
  question_id     uuid not null references public.questions(id) on delete cascade,
  status          text not null default 'pending' check (status in ('pending', 'sending', 'issued', 'failed')),
  attempts        smallint not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error      text,
  code            text,
  link            text,
  title           text,
  description     text,
  expires_at      timestamptz,
  response        jsonb,
  created_at      timestamptz not null default now(),
  issued_at       timestamptz,
  seen_at         timestamptz
);
create index coupon_issues_queue_idx on public.coupon_issues (next_attempt_at) where status = 'pending';
create index coupon_issues_user_idx on public.coupon_issues (user_id, created_at desc);
create index coupon_issues_campaign_idx on public.coupon_issues (campaign_id, user_id);
alter table public.coupon_issues enable row level security;
create policy coupon_issues_own_read on public.coupon_issues for select to authenticated
  using (user_id = auth.uid() or private.has_role('{admin,game_master}'));

-- Players see their coupons with the brand.
create function public.my_coupons(p_match uuid default null)
returns table(id uuid, status text, code text, link text, title text, description text, expires_at timestamptz,
              created_at timestamptz, issued_at timestamptz, question_id uuid, match_title text,
              partner_name text, partner_logo text, campaign_title text)
language sql stable security definer set search_path = public, pg_temp as $$
  select i.id, case when i.status = 'sending' then 'pending' else i.status end,
         i.code, i.link, coalesce(i.title, c.title), i.description, i.expires_at,
         i.created_at, i.issued_at, i.question_id, m.title, p.name, p.logo_url, c.title
    from public.coupon_issues i
    join public.coupon_campaigns c on c.id = i.campaign_id
    join public.coupon_partners p on p.id = i.partner_id
    join public.matches m on m.id = i.match_id
   where i.user_id = auth.uid() and (p_match is null or i.match_id = p_match)
   order by i.created_at desc
   limit 200;
$$;

-- 5. Queue a coupon for each right answer (called when a question is settled)
create function private.queue_coupons(p_question uuid)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  q public.questions;
  a record;
  camps uuid[];
  pick public.coupon_campaigns;
  n int := 0;
  k int;
  tries int;
begin
  select * into q from public.questions where id = p_question;
  select array_agg(c.id order by c.created_at) into camps
    from public.coupon_campaigns c join public.coupon_partners p on p.id = c.partner_id and p.is_active
   where c.match_id = q.match_id and c.is_active;
  if camps is null then return 0; end if;

  for a in
    select an.id, an.user_id, an.answered_at,
           (select count(*) from public.coupon_issues ci where ci.user_id = an.user_id and ci.match_id = q.match_id) as had
      from public.answers an
      join public.users u on u.id = an.user_id and u.deleted_at is null
     where an.question_id = q.id and an.is_correct
     order by an.answered_at
  loop
    -- Rotate brands by how many coupons this player already has in the match,
    -- skipping any campaign that has hit a cap.
    k := a.had;
    tries := 0;
    pick := null;
    while tries < cardinality(camps) loop
      select * into pick from public.coupon_campaigns where id = camps[1 + (k + tries) % cardinality(camps)] for update;
      exit when (pick.total_cap is null or (select count(*) from public.coupon_issues where campaign_id = pick.id) < pick.total_cap)
            and (pick.per_player_cap is null or (select count(*) from public.coupon_issues where campaign_id = pick.id and user_id = a.user_id) < pick.per_player_cap);
      pick := null;
      tries := tries + 1;
    end loop;
    continue when pick.id is null;

    insert into public.coupon_issues (campaign_id, partner_id, answer_id, user_id, match_id, question_id)
    values (pick.id, pick.partner_id, a.id, a.user_id, q.match_id, q.id)
    on conflict (answer_id) do nothing;
    if found then n := n + 1; end if;
    insert into public.player_refs (user_id) values (a.user_id) on conflict do nothing;
  end loop;
  return n;
end $$;

create or replace function public.resolve_question(p_question_id uuid, p_correct_option smallint)
returns table(correct_count integer, coupons_issued integer)
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  q public.questions;
  n_correct int := 0;
  n_coupons int := 0;
begin
  perform private.require_role('{admin,game_master}');
  select * into q from public.questions where id = p_question_id for update;
  if not found or q.status not in ('live', 'locked') then raise exception 'cannot_resolve'; end if;
  if p_correct_option < 0 or p_correct_option >= array_length(q.options, 1) then raise exception 'invalid_option'; end if;

  update public.questions
     set status = 'resolved', correct_option = p_correct_option,
         locks_at = least(locks_at, now()), resolved_at = now()
   where id = q.id;

  update public.answers a
     set is_correct = (a.selected_option = p_correct_option),
         bonus_points = 0,
         points_awarded = case when a.selected_option = p_correct_option then 10 else 0 end
   where a.question_id = q.id;

  update public.player_sessions s
     set points_total = s.points_total + a.points_awarded,
         streak = case when a.is_correct then s.streak + 1 else 0 end,
         best_streak = greatest(s.best_streak, case when a.is_correct then s.streak + 1 else 0 end)
    from public.answers a
   where a.question_id = q.id and a.session_id = s.id;

  select count(*) into n_correct from public.answers where question_id = q.id and is_correct;
  n_coupons := private.queue_coupons(q.id);
  return query select n_correct, n_coupons;
end $$;

-- 6. Server-side queue handling (service role only) -------------------------
-- Claim due issues; optionally only one player's (when their phone asks).
create function public.claim_coupon_issues(p_limit integer default 20, p_user uuid default null)
returns table(id uuid, partner_id uuid, campaign_ref text, player_ref text, match_id uuid, match_title text,
              question_id uuid, question text, answered_at timestamptz, attempts smallint)
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  -- Anything stuck in 'sending' for 2 minutes (a crashed call) goes back in the queue.
  update public.coupon_issues set status = 'pending' where status = 'sending' and next_attempt_at < now() - interval '2 minutes';
  return query
    with due as (
      select ci.id from public.coupon_issues ci
       where ci.status = 'pending' and ci.next_attempt_at <= now() and (p_user is null or ci.user_id = p_user)
       order by ci.created_at
       limit least(greatest(p_limit, 1), 100)
       for update skip locked
    ), claimed as (
      update public.coupon_issues ci set status = 'sending', attempts = ci.attempts + 1, next_attempt_at = now()
        from due where ci.id = due.id
      returning ci.*
    )
    select c.id, c.partner_id, cc.campaign_ref, pr.ref, c.match_id, m.title, c.question_id, qq.prompt, an.answered_at, c.attempts
      from claimed c
      join public.coupon_campaigns cc on cc.id = c.campaign_id
      join public.player_refs pr on pr.user_id = c.user_id
      join public.matches m on m.id = c.match_id
      join public.questions qq on qq.id = c.question_id
      join public.answers an on an.id = c.answer_id;
end $$;

create function public.complete_coupon_issue(p_id uuid, p_ok boolean, p_code text default null, p_link text default null,
                                             p_title text default null, p_description text default null,
                                             p_expires_at timestamptz default null, p_response jsonb default null,
                                             p_error text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare tries smallint;
begin
  select attempts into tries from public.coupon_issues where id = p_id;
  if p_ok then
    update public.coupon_issues
       set status = 'issued', code = left(p_code, 120), link = case when p_link ~ '^https://' then left(p_link, 1000) end,
           title = left(p_title, 120), description = left(p_description, 400), expires_at = p_expires_at,
           response = p_response, last_error = null, issued_at = now()
     where id = p_id;
  else
    -- Retry after 30 s, 2 min, 10 min, 30 min; then give up.
    update public.coupon_issues
       set status = case when tries >= 5 then 'failed' else 'pending' end,
           next_attempt_at = now() + case tries when 1 then interval '30 seconds' when 2 then interval '2 minutes'
                                                when 3 then interval '10 minutes' else interval '30 minutes' end,
           last_error = left(p_error, 500), response = p_response
     where id = p_id;
  end if;
end $$;

-- Staff: send failed coupons again.
create function public.retry_coupon_issues(p_match uuid default null)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  perform private.require_role('{admin,game_master}');
  update public.coupon_issues set status = 'pending', attempts = 0, next_attempt_at = now()
   where status = 'failed' and (p_match is null or match_id = p_match);
  get diagnostics n = row_count;
  return n;
end $$;

-- Staff: coupon numbers per event.
create function public.coupon_stats(p_match uuid)
returns table(campaign_id uuid, title text, partner text, issued integer, pending integer, failed integer, last_error text)
language sql stable security definer set search_path = public, pg_temp as $$
  select c.id, c.title, p.name,
         count(*) filter (where i.status = 'issued')::int,
         count(*) filter (where i.status in ('pending', 'sending'))::int,
         count(*) filter (where i.status = 'failed')::int,
         (select i2.last_error from public.coupon_issues i2 where i2.campaign_id = c.id and i2.last_error is not null order by i2.created_at desc limit 1)
    from public.coupon_campaigns c
    join public.coupon_partners p on p.id = c.partner_id
    left join public.coupon_issues i on i.campaign_id = c.id
   where c.match_id = p_match and private.has_role('{admin,game_master}')
   group by c.id, c.title, p.name;
$$;

revoke all on function public.claim_coupon_issues(integer, uuid),
  public.complete_coupon_issue(uuid, boolean, text, text, text, text, timestamptz, jsonb, text) from public, anon, authenticated;
grant execute on function public.claim_coupon_issues(integer, uuid),
  public.complete_coupon_issue(uuid, boolean, text, text, text, text, timestamptz, jsonb, text) to service_role;

revoke all on function public.set_partner_secrets(uuid, text, text), public.partner_secret_status(uuid),
  public.my_coupons(uuid), public.retry_coupon_issues(uuid), public.coupon_stats(uuid) from public, anon;
grant execute on function public.set_partner_secrets(uuid, text, text), public.partner_secret_status(uuid),
  public.my_coupons(uuid), public.retry_coupon_issues(uuid), public.coupon_stats(uuid) to authenticated;
