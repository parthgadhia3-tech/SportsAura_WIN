-- =====================================================================
-- Trivia rooms with a fixed number of seats.
--  * The host picks how many players (2 to 8) when creating the room.
--  * Nobody can start early: the game starts by itself, with a 5-second
--    countdown, the moment the last seat fills.
--  * If a friend can't make it, the host lowers the seat count; when it
--    matches the players already in, the game starts.
--  * Topic wars also waits for every player to pick a category.
--  * Rooms with an AI topic are started by the host's phone (questions are
--    written first), so they are not auto-started here.
--  * Pass the phone (one phone) has no seats and keeps its Start button.
-- =====================================================================

alter table public.rooms add column max_players smallint check (max_players between 2 and 8);

-- Start a lobby room: pick questions, open the first after a short countdown.
create function private.begin_room(p_room uuid, p_delay interval default '5 seconds')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.rooms;
  n int;
begin
  select * into r from public.rooms where id = p_room for update;
  if r.status <> 'lobby' then return; end if;
  if r.mode = 'teams' and (select count(distinct team) from public.room_players where room_id = r.id) < 2 then
    raise exception 'teams_need_players';
  end if;
  n := private.fill_room(r.id);
  if n < 3 then raise exception 'not_enough_questions'; end if;
  update public.rooms set status = 'playing', question_count = n, updated_at = now() where id = r.id;
  perform private.open_question(r.id, 0, p_delay);
end $$;

-- Start by itself once every seat is taken (and, in Topic wars, every category picked).
create function private.maybe_autostart(p_room uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.rooms;
begin
  select * into r from public.rooms where id = p_room;
  if r.status <> 'lobby' or r.max_players is null or r.custom_topic is not null then return; end if;
  if (select count(*) from public.room_players where room_id = r.id) < r.max_players then return; end if;
  if r.mode = 'topics' and exists (select 1 from public.room_players where room_id = r.id and topic_category_id is null) then return; end if;
  -- Never let a failed start (e.g. teams lopsided) block the person taking the last seat.
  begin
    perform private.begin_room(r.id);
  exception when others then
    null;
  end;
end $$;

-- create_room gains p_max_players (the old signature is replaced).
drop function public.create_room(text, text, text, uuid[], text, integer, integer, text, text[]);
create function public.create_room(p_name text, p_code text, p_mode text, p_category_ids uuid[], p_custom_topic text,
                                   p_count integer, p_seconds integer, p_venue_slug text default null,
                                   p_guests text[] default '{}', p_max_players integer default 2)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u public.users;
  c text := upper(btrim(coalesce(p_code, '')));
  rid uuid;
  g text;
  topic text := nullif(btrim(coalesce(p_custom_topic, '')), '');
  seats smallint;
begin
  u := private.require_player();
  if (select count(*) from public.rooms where host_id = u.id and created_at > now() - interval '1 day' and daily_date is null) >= 40 then
    raise exception 'too_many_rooms';
  end if;
  if p_mode not in ('classic', 'speed', 'hotseat', 'pass', 'topics', 'teams') then raise exception 'invalid_mode'; end if;
  if topic is null and coalesce(array_length(p_category_ids, 1), 0) = 0 then raise exception 'pick_a_category'; end if;
  if topic is not null and char_length(topic) not between 3 and 60 then raise exception 'topic_length'; end if;
  if p_mode = 'pass' and coalesce(array_length(p_guests, 1), 0) < 1 then raise exception 'add_players'; end if;
  if p_mode <> 'pass' then
    if coalesce(p_max_players, 0) not between 2 and 8 then raise exception 'seats_2_to_8'; end if;
    if p_mode = 'teams' and p_max_players % 2 <> 0 then raise exception 'teams_even'; end if;
    seats := p_max_players;
  end if;
  if c = '' then
    loop
      c := private.random_code('');
      exit when not exists (select 1 from public.rooms where code = c);
    end loop;
  elsif not public.room_code_available(c) then
    raise exception 'code_taken';
  end if;

  insert into public.rooms (code, name, host_id, mode, category_ids, custom_topic, question_count, seconds_per_q, max_players)
  values (c, btrim(coalesce(nullif(p_name, ''), u.display_name || '''s room')), u.id, p_mode,
          coalesce(p_category_ids, '{}'), topic,
          least(greatest(coalesce(p_count, 10), 3), 30),
          case when p_mode = 'speed' then 5 else least(greatest(coalesce(p_seconds, 20), 10), 60) end,
          seats)
  returning id into rid;

  insert into public.room_players (room_id, user_id, display_name, team)
  values (rid, u.id, u.display_name, case when p_mode = 'teams' then 'A' end);

  if p_mode = 'pass' then
    foreach g in array p_guests loop
      if char_length(btrim(g)) between 1 and 24 then
        insert into public.room_players (room_id, user_id, is_guest, display_name) values (rid, u.id, true, btrim(g));
      end if;
    end loop;
  end if;
  return c;
end $$;

-- Joining takes a seat; the last seat starts the game.
create or replace function public.join_room(p_code text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  u public.users;
  r public.rooms;
  n_a int; n_b int;
begin
  u := private.require_player();
  r := private.room_by_code(p_code);
  if r.id is not null and exists (select 1 from public.room_players where room_id = r.id and user_id = u.id) then
    return private.room_state(r.id);
  end if;
  if r.id is null or r.solo then raise exception 'room_not_found'; end if;
  if r.status = 'finished' then raise exception 'room_finished'; end if;
  if r.mode = 'pass' then raise exception 'pass_mode_one_phone'; end if;
  -- Lock the room so two people can't take the last seat at once.
  select * into r from public.rooms where id = r.id for update;
  if r.status = 'playing' then raise exception 'room_started'; end if;
  if (select count(*) from public.room_players where room_id = r.id) >= coalesce(r.max_players, 30) then
    raise exception 'room_full';
  end if;
  select count(*) filter (where team = 'A'), count(*) filter (where team = 'B') into n_a, n_b
    from public.room_players where room_id = r.id;
  insert into public.room_players (room_id, user_id, display_name, team)
  values (r.id, u.id, u.display_name, case when r.mode = 'teams' then (case when n_a <= n_b then 'A' else 'B' end) end);
  update public.rooms set updated_at = now() where id = r.id;
  perform private.maybe_autostart(r.id);
  return private.room_state(r.id);
end $$;

-- A player who hasn't started yet can give up their seat.
create function public.leave_room(p_code text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.rooms;
begin
  perform private.require_player();
  r := private.room_by_code(p_code);
  if r.id is null or r.status <> 'lobby' then return; end if;
  if r.host_id = auth.uid() then raise exception 'host_cannot_leave'; end if;
  delete from public.room_players where room_id = r.id and user_id = auth.uid() and not is_guest;
  update public.rooms set updated_at = now() where id = r.id;
end $$;

-- Host changes the number of seats in the lobby (never below who's already in).
create function public.set_room_size(p_code text, p_max_players integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.rooms;
  n int;
begin
  perform private.require_player();
  select * into r from public.rooms where code = upper(btrim(p_code)) for update;
  if r.id is null then raise exception 'room_not_found'; end if;
  if r.host_id <> auth.uid() then raise exception 'host_only'; end if;
  if r.status <> 'lobby' or r.max_players is null then return private.room_state(r.id); end if;
  if p_max_players not between 2 and 8 then raise exception 'seats_2_to_8'; end if;
  if r.mode = 'teams' and p_max_players % 2 <> 0 then raise exception 'teams_even'; end if;
  select count(*) into n from public.room_players where room_id = r.id;
  if p_max_players < n then raise exception 'seats_below_players'; end if;
  update public.rooms set max_players = p_max_players, updated_at = now() where id = r.id;
  perform private.maybe_autostart(r.id);
  return private.room_state(r.id);
end $$;

-- Topic wars: the last pick can start the game.
create or replace function public.set_my_topic(p_code text, p_category uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.rooms;
begin
  perform private.require_player();
  r := private.room_by_code(p_code);
  if r.id is null or r.status <> 'lobby' or r.mode <> 'topics' then raise exception 'cannot_change'; end if;
  if not exists (select 1 from public.trivia_categories where id = p_category and is_active) then raise exception 'pick_a_category'; end if;
  update public.room_players set topic_category_id = p_category where room_id = r.id and user_id = auth.uid() and not is_guest;
  perform private.maybe_autostart(r.id);
end $$;

-- The room state players poll now carries the number of seats.
do $do$
declare def text := pg_get_functiondef('private.room_state(uuid)'::regprocedure);
begin
  if position('''max_players''' in def) = 0 then
    execute replace(def, '''rematch_code'', r.rematch_code,', '''rematch_code'', r.rematch_code, ''max_players'', r.max_players,');
  end if;
end $do$;

-- Host start: only Pass the phone (one phone) and AI-topic rooms once every seat is filled.
create or replace function public.start_room(p_code text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.rooms;
begin
  perform private.require_player();
  select * into r from public.rooms where code = upper(btrim(p_code));
  if r.id is null then raise exception 'room_not_found'; end if;
  if r.host_id <> auth.uid() then raise exception 'host_only'; end if;
  if r.status <> 'lobby' then return private.room_state(r.id); end if;
  if r.max_players is not null and (select count(*) from public.room_players where room_id = r.id) < r.max_players then
    raise exception 'waiting_for_players';
  end if;
  perform private.begin_room(r.id, case when r.mode = 'pass' then interval '3 seconds' else interval '5 seconds' end);
  return private.room_state(r.id);
end $$;

-- Rematch keeps the same number of seats.
create or replace function public.rematch_room(p_code text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r public.rooms;
  c text;
  rid uuid;
begin
  perform private.require_player();
  select * into r from public.rooms where code = upper(btrim(p_code)) for update;
  if r.id is null or r.host_id <> auth.uid() then raise exception 'host_only'; end if;
  if r.rematch_code is not null then return r.rematch_code; end if;
  loop
    c := left(regexp_replace(r.code, '-R[0-9A-Z]{2}$', ''), 15) || '-R' || substr(private.random_code(''), 1, 2);
    exit when not exists (select 1 from public.rooms where code = c);
  end loop;
  insert into public.rooms (code, name, host_id, mode, category_ids, custom_topic, question_count, seconds_per_q, max_players)
  values (c, r.name, r.host_id, r.mode, r.category_ids, r.custom_topic,
          (select greatest(count(*), 3) from public.room_questions where room_id = r.id), r.seconds_per_q, r.max_players)
  returning id into rid;
  insert into public.room_players (room_id, user_id, is_guest, display_name, team, topic_category_id)
  select rid, user_id, is_guest, display_name, team, topic_category_id
    from public.room_players where room_id = r.id and (user_id = r.host_id);
  update public.rooms set rematch_code = c where id = r.id;
  return c;
end $$;

-- Preview for people who can't join: show the seats.
create or replace function public.room_preview(p_code text)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('code', r.code, 'name', r.name, 'mode', r.mode, 'status', r.status,
           'host', (select display_name from public.users where id = r.host_id),
           'players', (select count(*) from public.room_players where room_id = r.id),
           'max_players', r.max_players,
           'custom_topic', r.custom_topic,
           'categories', coalesce((select jsonb_agg(c.name) from public.trivia_categories c where c.id = any (r.category_ids)), '[]'::jsonb))
    from public.rooms r where r.code = upper(btrim(p_code)) and not r.solo;
$$;

revoke all on function public.create_room(text, text, text, uuid[], text, integer, integer, text, text[], integer),
  public.leave_room(text), public.set_room_size(text, integer) from public, anon;
grant execute on function public.create_room(text, text, text, uuid[], text, integer, integer, text, text[], integer),
  public.leave_room(text), public.set_room_size(text, integer) to authenticated;
