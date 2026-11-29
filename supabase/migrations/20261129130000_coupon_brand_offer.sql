-- =====================================================================
-- Coupons: brand logo + offer on every coupon, and two ways to switch on.
--  * source 'partner' (default): a coupons team (e.g. JioCoupons) issues the
--    coupon through its API and sends the brand name, brand logo and offer
--    with it. Campaign fields act as fallbacks.
--  * source 'direct': a brand gives us its offer directly. Brand, logo and
--    offer are set in the CMS, with one shared code or a list of unique codes.
--    Coupons are issued instantly, no API call.
-- =====================================================================

alter table public.coupon_campaigns
  alter column partner_id drop not null,
  add column source         text not null default 'partner' check (source in ('partner', 'direct')),
  add column brand_name     text check (brand_name is null or char_length(btrim(brand_name)) between 2 and 60),
  add column brand_logo_url text check (brand_logo_url is null or brand_logo_url ~ '^https://[^\s"''()<>]+$'),
  add column offer_headline text check (offer_headline is null or char_length(btrim(offer_headline)) between 2 and 40),
  add column offer_detail   text check (offer_detail is null or char_length(offer_detail) <= 80),
  add column terms          text check (terms is null or char_length(terms) <= 400),
  add column redeem_url     text check (redeem_url is null or redeem_url ~ '^https://[^\s"''<>]+$'),
  add column code_mode      text check (code_mode in ('shared', 'unique')),
  add column shared_code    text check (shared_code is null or char_length(btrim(shared_code)) between 3 and 40),
  add constraint campaign_source_ok check (
    (source = 'partner' and partner_id is not null)
    or (source = 'direct' and brand_name is not null and offer_headline is not null
        and (code_mode = 'unique' or (code_mode = 'shared' and shared_code is not null)))
  );

alter table public.coupon_issues
  alter column partner_id drop not null,
  add column brand_name     text,
  add column brand_logo_url text,
  add column offer_headline text,
  add column offer_detail   text,
  add column terms          text;

-- Unique codes for a direct brand campaign (one per coupon).
create table public.coupon_codes (
  id          uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references public.coupon_campaigns(id) on delete cascade,
  code        text not null check (char_length(btrim(code)) between 3 and 60),
  issue_id    uuid unique references public.coupon_issues(id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (campaign_id, code)
);
create index coupon_codes_free_idx on public.coupon_codes (campaign_id) where issue_id is null;
alter table public.coupon_codes enable row level security;
create policy coupon_codes_staff on public.coupon_codes for all to authenticated
  using (private.has_role('{admin,game_master}')) with check (private.has_role('{admin,game_master}'));

-- Staff add a pasted list of codes; duplicates are skipped. Returns how many were added.
create function public.add_coupon_codes(p_campaign uuid, p_codes text[])
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  perform private.require_role('{admin,game_master}');
  insert into public.coupon_codes (campaign_id, code)
  select p_campaign, btrim(c) from unnest(p_codes) c where char_length(btrim(c)) between 3 and 60
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- Queue (partner) or issue straight away (direct) for each right answer.
create or replace function private.queue_coupons(p_question uuid)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  q public.questions;
  a record;
  camps uuid[];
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
    from public.coupon_campaigns c left join public.coupon_partners p on p.id = c.partner_id
   where c.match_id = q.match_id and c.is_active and (c.source = 'direct' or p.is_active);
  if camps is null then return 0; end if;

  for a in
    select an.id, an.user_id,
           (select count(*) from public.coupon_issues ci where ci.user_id = an.user_id and ci.match_id = q.match_id) as had
      from public.answers an
      join public.users u on u.id = an.user_id and u.deleted_at is null
     where an.question_id = q.id and an.is_correct
       and not exists (select 1 from public.coupon_issues x where x.answer_id = an.id)
     order by an.answered_at
  loop
    k := a.had;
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
        ok := code_row.id is not null;   -- out of codes: try the next brand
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
                                        title, brand_name, brand_logo_url, offer_headline, offer_detail, terms, issued_at)
      values (pick.id, a.id, a.user_id, q.match_id, q.id, 'issued',
              case when pick.code_mode = 'unique' then code_row.code else pick.shared_code end,
              pick.redeem_url, pick.title, pick.brand_name, pick.brand_logo_url, pick.offer_headline,
              pick.offer_detail, pick.terms, now())
      returning id into iid;
      if code_row.id is not null then
        update public.coupon_codes set issue_id = iid where id = code_row.id;
      end if;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- The server saves what the partner sent, including brand and offer.
drop function public.complete_coupon_issue(uuid, boolean, text, text, text, text, timestamptz, jsonb, text);
create function public.complete_coupon_issue(p_id uuid, p_ok boolean, p_code text default null, p_link text default null,
                                             p_title text default null, p_description text default null,
                                             p_expires_at timestamptz default null, p_response jsonb default null,
                                             p_error text default null, p_brand_name text default null,
                                             p_brand_logo text default null, p_offer text default null,
                                             p_offer_detail text default null, p_terms text default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare tries smallint;
begin
  select attempts into tries from public.coupon_issues where id = p_id;
  if p_ok then
    update public.coupon_issues
       set status = 'issued', code = left(p_code, 120), link = case when p_link ~ '^https://' then left(p_link, 1000) end,
           title = left(p_title, 120), description = left(p_description, 400), expires_at = p_expires_at,
           brand_name = left(p_brand_name, 60),
           brand_logo_url = case when p_brand_logo ~ '^https://[^\s"''()<>]+$' then left(p_brand_logo, 1000) end,
           offer_headline = left(p_offer, 40), offer_detail = left(p_offer_detail, 80), terms = left(p_terms, 400),
           response = p_response, last_error = null, issued_at = now()
     where id = p_id;
  else
    update public.coupon_issues
       set status = case when tries >= 5 then 'failed' else 'pending' end,
           next_attempt_at = now() + case tries when 1 then interval '30 seconds' when 2 then interval '2 minutes'
                                                when 3 then interval '10 minutes' else interval '30 minutes' end,
           last_error = left(p_error, 500), response = p_response
     where id = p_id;
  end if;
end $$;
revoke all on function public.complete_coupon_issue(uuid, boolean, text, text, text, text, timestamptz, jsonb, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.complete_coupon_issue(uuid, boolean, text, text, text, text, timestamptz, jsonb, text, text, text, text, text, text) to service_role;

-- Players' coupons: brand and offer from the coupon itself, else the campaign, else the partner.
drop function public.my_coupons(uuid);
create function public.my_coupons(p_match uuid default null)
returns table(id uuid, status text, code text, link text, brand_name text, brand_logo text,
              offer text, offer_detail text, terms text, expires_at timestamptz,
              created_at timestamptz, issued_at timestamptz, question_id uuid, match_title text, issued_by text)
language sql stable security definer set search_path = public, pg_temp as $$
  select i.id, case when i.status = 'sending' then 'pending' else i.status end,
         i.code, coalesce(i.link, c.redeem_url),
         coalesce(i.brand_name, c.brand_name, p.name),
         coalesce(i.brand_logo_url, c.brand_logo_url, p.logo_url),
         coalesce(i.offer_headline, c.offer_headline, i.title, c.title),
         coalesce(i.offer_detail, c.offer_detail),
         coalesce(i.terms, i.description, c.terms),
         i.expires_at, i.created_at, i.issued_at, i.question_id, m.title,
         case when c.source = 'partner' then p.name end
    from public.coupon_issues i
    join public.coupon_campaigns c on c.id = i.campaign_id
    left join public.coupon_partners p on p.id = i.partner_id
    join public.matches m on m.id = i.match_id
   where i.user_id = auth.uid() and (p_match is null or i.match_id = p_match)
   order by i.created_at desc
   limit 200;
$$;
revoke all on function public.my_coupons(uuid) from public, anon;
grant execute on function public.my_coupons(uuid) to authenticated;

-- Staff stats include direct brands and codes left.
drop function public.coupon_stats(uuid);
create function public.coupon_stats(p_match uuid)
returns table(campaign_id uuid, title text, partner text, issued integer, pending integer, failed integer,
              last_error text, codes_left integer)
language sql stable security definer set search_path = public, pg_temp as $$
  select c.id, c.title, coalesce(p.name, c.brand_name),
         (select count(*) from public.coupon_issues i where i.campaign_id = c.id and i.status = 'issued')::int,
         (select count(*) from public.coupon_issues i where i.campaign_id = c.id and i.status in ('pending', 'sending'))::int,
         (select count(*) from public.coupon_issues i where i.campaign_id = c.id and i.status = 'failed')::int,
         (select i2.last_error from public.coupon_issues i2 where i2.campaign_id = c.id and i2.last_error is not null order by i2.created_at desc limit 1),
         case when c.code_mode = 'unique' then (select count(*) from public.coupon_codes k where k.campaign_id = c.id and k.issue_id is null)::int end
    from public.coupon_campaigns c
    left join public.coupon_partners p on p.id = c.partner_id
   where c.match_id = p_match and private.has_role('{admin,game_master}');
$$;
revoke all on function public.coupon_stats(uuid), public.add_coupon_codes(uuid, text[]) from public, anon;
grant execute on function public.coupon_stats(uuid), public.add_coupon_codes(uuid, text[]) to authenticated;

-- New partners expect brand and offer in the reply by default.
alter table public.coupon_partners alter column response_map set default '{
  "code": "coupon_code", "link": "redeem_url", "expires_at": "expires_at",
  "brand_name": "brand.name", "brand_logo": "brand.logo_url",
  "offer": "offer.headline", "offer_detail": "offer.detail", "terms": "terms"
}'::jsonb;
