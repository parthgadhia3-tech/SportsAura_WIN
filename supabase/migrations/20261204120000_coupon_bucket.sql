-- Always-on coupon bucket + click tracking.
--
--  * A coupon campaign with no match (match_id is null) belongs to the bucket:
--    it serves every match that has no coupons of its own. Event coupons
--    (sponsors) always win over the bucket for that match.
--  * ends_at: a campaign stops being handed out after this time, and the
--    coupon shows it as "Valid till".
--  * coupon_clicks: one row per tap on "Use it", written by the /r/<id>
--    redirect on the server. Only counts, never who tapped.

alter table public.coupon_campaigns
  alter column match_id drop not null,
  add column ends_at timestamptz;

create index coupon_campaigns_bucket_idx on public.coupon_campaigns (created_at)
  where match_id is null and is_active;

create table public.coupon_clicks (
  id         bigint generated always as identity primary key,
  issue_id   uuid not null references public.coupon_issues(id) on delete cascade,
  clicked_at timestamptz not null default now()
);
create index coupon_clicks_issue_idx on public.coupon_clicks (issue_id);
alter table public.coupon_clicks enable row level security;
create policy coupon_clicks_staff_read on public.coupon_clicks for select to authenticated
  using (private.has_role('{admin,game_master}'));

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
    from public.coupon_campaigns c left join public.coupon_partners p on p.id = c.partner_id
   where c.match_id = q.match_id and c.is_active and (c.ends_at is null or c.ends_at > now())
     and (c.source = 'direct' or p.is_active);
  if camps is null then
    select array_agg(c.id order by c.created_at) into camps
      from public.coupon_campaigns c left join public.coupon_partners p on p.id = c.partner_id
     where c.match_id is null and c.is_active and (c.ends_at is null or c.ends_at > now())
       and (c.source = 'direct' or p.is_active);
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
              case when pick.code_mode = 'unique' then code_row.code else pick.shared_code end,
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

-- Stats for the bucket (match_id is null), with taps on "Use it".
create function public.bucket_stats()
returns table(campaign_id uuid, issued integer, clicks integer, codes_left integer)
language sql stable security definer set search_path = public, pg_temp as $$
  select c.id,
         (select count(*) from public.coupon_issues i where i.campaign_id = c.id and i.status = 'issued')::int,
         (select count(*) from public.coupon_clicks k join public.coupon_issues i on i.id = k.issue_id where i.campaign_id = c.id)::int,
         case when c.code_mode = 'unique' then (select count(*) from public.coupon_codes d where d.campaign_id = c.id and d.issue_id is null)::int end
    from public.coupon_campaigns c
   where c.match_id is null and private.has_role('{admin,game_master}');
$$;
revoke all on function public.bucket_stats() from public, anon;
grant execute on function public.bucket_stats() to authenticated;
