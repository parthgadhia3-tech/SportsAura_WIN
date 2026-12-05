-- Home place (city/district/state) for leaderboards, and phone verification
-- to unlock winnings.
--
--  * districts: every district in India (from the India Post pincode
--    directory), with the "board" it plays on. Big cities with several
--    districts share one board (Mumbai + Mumbai Suburban = Mumbai; all of
--    Delhi = Delhi). Small towns and villages play on their district's board.
--  * users.home_place / home_district_id: chosen by the player, self-declared,
--    changeable to another district once every 30 days.
--  * Leaderboards for India, your state and your city, plus a ranking of
--    cities and states.
--  * Winnings unlock only after the player's mobile number is verified (OTP).
--    Until then the coupon shows the brand and offer, never the code or link.

create table public.districts (
  id    integer primary key,
  state text not null,
  name  text not null,
  board text not null
);
alter table public.districts enable row level security;
create policy districts_read on public.districts for select to anon, authenticated using (true);
create index districts_board_idx on public.districts (state, board);

alter table public.users
  add column home_place       text check (home_place is null or char_length(btrim(home_place)) between 2 and 60),
  add column home_district_id integer references public.districts(id),
  add column home_set_at      timestamptz;
create index users_home_district_idx on public.users (home_district_id);

-- Set the player's home. A different district only once every 30 days.
create function public.set_home_place(p_place text, p_district integer)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.users;
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.districts where id = p_district) then raise exception 'unknown_district'; end if;
  if char_length(btrim(coalesce(p_place, ''))) not between 2 and 60 then raise exception 'place_required'; end if;
  select * into u from public.users where id = auth.uid();
  if not found then raise exception 'profile_required'; end if;
  if u.home_district_id is not null and u.home_district_id <> p_district
     and u.home_set_at > now() - interval '30 days' then
    raise exception 'home_locked: you can change your city again on %', to_char((u.home_set_at + interval '30 days') at time zone 'Asia/Kolkata', 'DD Mon');
  end if;
  update public.users
     set home_place = btrim(p_place),
         home_set_at = case when home_district_id is distinct from p_district then now() else home_set_at end,
         home_district_id = p_district
   where id = auth.uid();
end $$;
revoke all on function public.set_home_place(text, integer) from public, anon;
grant execute on function public.set_home_place(text, integer) to authenticated;

create function public.my_home()
returns table(place text, district_id integer, district text, board text, state text, can_change_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select u.home_place, d.id, d.name, d.board, d.state,
         case when u.home_set_at > now() - interval '30 days' then u.home_set_at + interval '30 days' end
    from public.users u join public.districts d on d.id = u.home_district_id
   where u.id = auth.uid();
$$;
revoke all on function public.my_home() from public, anon;
grant execute on function public.my_home() to authenticated;

-- Phone verified (OTP) for this account.
create function private.phone_verified(p_user uuid)
returns boolean language sql stable security definer set search_path = public, auth, pg_temp as $$
  select exists (select 1 from auth.users where id = p_user and phone is not null and phone <> '' and phone_confirmed_at is not null);
$$;
create function public.my_phone_verified()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select private.phone_verified(auth.uid());
$$;
revoke all on function public.my_phone_verified() from public, anon;
grant execute on function public.my_phone_verified() to authenticated;

-- Players read their own coupon rows only once verified (staff always).
drop policy coupon_issues_own_read on public.coupon_issues;
create policy coupon_issues_own_read on public.coupon_issues for select to authenticated
  using (private.has_role('{admin,game_master}') or (user_id = auth.uid() and private.phone_verified(auth.uid())));

-- Players' coupons: brand and offer always; code and link only when unlocked.
drop function public.my_coupons(uuid);
create function public.my_coupons(p_match uuid default null)
returns table(id uuid, status text, code text, link text, brand_name text, brand_logo text,
              offer text, offer_detail text, terms text, expires_at timestamptz,
              created_at timestamptz, issued_at timestamptz, question_id uuid, match_title text, issued_by text,
              locked boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  with v as (select private.phone_verified(auth.uid()) as ok)
  select i.id, case when i.status = 'sending' then 'pending' else i.status end,
         case when v.ok then i.code end,
         case when v.ok then coalesce(i.link, c.redeem_url) end,
         coalesce(i.brand_name, c.brand_name, p.name),
         coalesce(i.brand_logo_url, c.brand_logo_url, p.logo_url),
         coalesce(i.offer_headline, c.offer_headline, i.title, c.title),
         coalesce(i.offer_detail, c.offer_detail),
         coalesce(i.terms, i.description, c.terms),
         i.expires_at, i.created_at, i.issued_at, i.question_id, m.title,
         case when c.source = 'partner' then p.name end,
         not v.ok
    from public.coupon_issues i
    cross join v
    join public.coupon_campaigns c on c.id = i.campaign_id
    left join public.coupon_partners p on p.id = i.partner_id
    join public.matches m on m.id = i.match_id
   where i.user_id = auth.uid() and (p_match is null or i.match_id = p_match)
   order by i.created_at desc
   limit 200;
$$;
revoke all on function public.my_coupons(uuid) from public, anon;
grant execute on function public.my_coupons(uuid) to authenticated;

-- ---------------------------------------------------------------- boards
-- Scores for one match, or a whole series, with each player's home.
create function private.area_scores(p_match_id uuid, p_series_id uuid)
returns table(user_id uuid, display_name text, points integer, correct integer, matches integer,
              district_id integer, board text, state text)
language sql stable security definer set search_path = public, pg_temp as $$
  with ss as (
    select s.user_id, s.points_total,
           (select count(*)::int from public.answers a where a.session_id = s.id and a.is_correct) as correct
      from public.player_sessions s
     where (p_series_id is null and s.match_id = p_match_id)
        or (p_series_id is not null and s.match_id in (select id from public.matches where series_id = p_series_id))
  )
  select ss.user_id, u.display_name, sum(ss.points_total)::int, sum(ss.correct)::int,
         count(*)::int, d.id, d.board, d.state
    from ss
    join public.users u on u.id = ss.user_id and u.deleted_at is null
    left join public.districts d on d.id = u.home_district_id
   group by ss.user_id, u.display_name, d.id, d.board, d.state;
$$;

-- p_level: 'india', 'state' (your state) or 'city' (your city board).
create function public.area_leaderboard(p_match_id uuid, p_series_id uuid default null, p_level text default 'india', p_limit integer default 50)
returns table(rank bigint, display_name text, home text, points integer, correct integer, matches integer, is_me boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  with me as (
    select d.board, d.state from public.users u join public.districts d on d.id = u.home_district_id where u.id = auth.uid()
  ),
  base as (
    select a.* from private.area_scores(p_match_id, p_series_id) a
     where p_level = 'india'
        or (p_level = 'state' and a.state = (select state from me))
        or (p_level = 'city' and a.state = (select state from me) and a.board = (select board from me))
  ),
  ranked as (
    select rank() over (order by points desc) as rank, display_name,
           case when p_level = 'city' then null else board end as home,
           points, correct, matches, user_id = auth.uid() as is_me
      from base
  )
  select * from ranked
   where rank <= least(greatest(p_limit, 1), 200) or is_me
   order by rank, display_name
   limit least(greatest(p_limit, 1), 200) + 1;
$$;
revoke all on function public.area_leaderboard(uuid, uuid, text, integer) from public, anon;
grant execute on function public.area_leaderboard(uuid, uuid, text, integer) to authenticated;

-- Cities (or states) ranked by the average of their top 10 players. Needs 3+ players.
create function public.area_ranking(p_match_id uuid, p_series_id uuid default null, p_level text default 'city', p_limit integer default 20)
returns table(rank bigint, area text, state text, players integer, score integer, is_mine boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  with me as (
    select d.board, d.state from public.users u join public.districts d on d.id = u.home_district_id where u.id = auth.uid()
  ),
  base as (
    select case when p_level = 'state' then a.state else a.board end as area, a.state, a.points,
           row_number() over (partition by a.state, case when p_level = 'state' then a.state else a.board end order by a.points desc) as rn
      from private.area_scores(p_match_id, p_series_id) a
     where a.board is not null
  ),
  agg as (
    select area, case when p_level = 'state' then null else state end as state, count(*)::int as players,
           round(avg(points) filter (where rn <= 10))::int as score
      from base group by area, case when p_level = 'state' then null else state end
    having count(*) >= 3
  ),
  ranked as (
    select rank() over (order by score desc, players desc) as rank, area, state, players, score,
           case when p_level = 'state' then area = (select state from me)
                else area = (select board from me) and state = (select state from me) end as is_mine
      from agg
  )
  select * from ranked where rank <= least(greatest(p_limit, 1), 100) or is_mine order by rank;
$$;
revoke all on function public.area_ranking(uuid, uuid, text, integer) from public, anon;
grant execute on function public.area_ranking(uuid, uuid, text, integer) to authenticated;

-- Your rank in India, your state and your city, for the "your rank" card.
create function public.my_area_ranks(p_match_id uuid, p_series_id uuid default null)
returns table(level text, area text, rank bigint, players integer)
language sql stable security definer set search_path = public, pg_temp as $$
  with me as (
    select d.board, d.state from public.users u join public.districts d on d.id = u.home_district_id where u.id = auth.uid()
  ),
  s as (select * from private.area_scores(p_match_id, p_series_id)),
  lv as (
    select 'india'::text as level, 'India'::text as area, s.* from s
    union all
    select 'state', (select state from me), s.* from s where s.state = (select state from me)
    union all
    select 'city', (select board from me), s.* from s where s.state = (select state from me) and s.board = (select board from me)
  ),
  r as (select level, area, user_id, rank() over (partition by level order by points desc) as rank,
               count(*) over (partition by level)::int as players from lv)
  select level, area, rank, players from r where user_id = auth.uid()
   order by case level when 'city' then 1 when 'state' then 2 else 3 end;
$$;
revoke all on function public.my_area_ranks(uuid, uuid) from public, anon;
grant execute on function public.my_area_ranks(uuid, uuid) to authenticated;
insert into public.districts (id, state, name, board)
select split_part(r, '|', 1)::int, (array['Andaman and Nicobar Islands','Andhra Pradesh','Arunachal Pradesh','Assam','Bihar','Chandigarh','Chhattisgarh','Dadra and Nagar Haveli and Daman and Diu','Delhi','Goa','Gujarat','Haryana','Himachal Pradesh','Jammu and Kashmir','Jharkhand','Karnataka','Kerala','Ladakh','Lakshadweep','Madhya Pradesh','Maharashtra','Manipur','Meghalaya','Mizoram','Nagaland','Odisha','Puducherry','Punjab','Rajasthan','Sikkim','Tamil Nadu','Telangana','Tripura','Uttar Pradesh','Uttarakhand','West Bengal'])[split_part(r, '|', 2)::int + 1],
       split_part(r, '|', 3), coalesce(nullif(split_part(r, '|', 4), ''), split_part(r, '|', 3))
  from string_to_table('1|0|Nicobars|;2|0|North and Middle Andaman|;3|0|South Andamans|;4|1|Anantapur|;5|1|Chittoor|;6|1|East Godavari|;7|1|Guntur|;8|1|Krishna|;9|1|Kurnool|;10|1|Prakasam|;11|1|Nellore|;12|1|Srikakulam|;13|1|Visakhapatnam|;14|1|Vizianagaram|;15|1|West Godavari|;16|1|YSR Kadapa|;17|2|Anjaw|;18|2|Changlang|;19|2|Dibang Valley|;20|2|East Kameng|;21|2|East Siang|;22|2|Kamle|;23|2|Kra Daadi|;24|2|Kurung Kumey|;25|2|Leparada|;26|2|Lohit|;27|2|Longding|;28|2|Lower Dibang Valley|;29|2|Lower Siang|;30|2|Lower Subansiri|;31|2|Namsai|;32|2|Pakke Kessang|;33|2|Papum Pare|;34|2|Shi Yomi|;35|2|Siang|;36|2|Tawang|;37|2|Tirap|;38|2|Upper Siang|;39|2|Upper Subansiri|;40|2|West Kameng|;41|2|West Siang|;42|3|Baksa|;43|3|Barpeta|;44|3|Biswanath|;45|3|Bongaigaon|;46|3|Cachar|;47|3|Charaideo|;48|3|Chirang|;49|3|Darrang|;50|3|Dhemaji|;51|3|Dhubri|;52|3|Dibrugarh|;53|3|Dima Hasao|;54|3|Goalpara|;55|3|Golaghat|;56|3|Hailakandi|;57|3|Hojai|;58|3|Jorhat|;59|3|Kamrup|;60|3|Kamrup Metro|;61|3|Karbi Anglong|;62|3|Karimganj|;63|3|Kokrajhar|;64|3|Lakhimpur|;65|3|Majuli|;66|3|Marigaon|;67|3|Nagaon|;68|3|Nalbari|;69|3|Sivasagar|;70|3|Sonitpur|;71|3|South Salmara Mancachar|;72|3|Tinsukia|;73|3|Udalguri|;74|3|West Karbi Anglong|;75|4|Araria|;76|4|Arwal|;77|4|Aurangabad|;78|4|Banka|;79|4|Begusarai|;80|4|Bhagalpur|;81|4|Bhojpur|;82|4|Buxar|;83|4|Darbhanga|;84|4|Gaya|;85|4|Gopalganj|;86|4|Jamui|;87|4|Jehanabad|;88|4|Kaimur (Bhabua)|;89|4|Katihar|;90|4|Khagaria|;91|4|Kishanganj|;92|4|Lakhisarai|;93|4|Madhepura|;94|4|Madhubani|;95|4|Munger|;96|4|Muzaffarpur|;97|4|Nalanda|;98|4|Nawada|;99|4|Pashchim Champaran|;100|4|Patna|;101|4|Purbi Champaran|;102|4|Purnia|;103|4|Rohtas|;104|4|Saharsa|;105|4|Samastipur|;106|4|Saran|;107|4|Sheikhpura|;108|4|Sheohar|;109|4|Sitamarhi|;110|4|Siwan|;111|4|Supaul|;112|4|Vaishali|;113|5|Chandigarh|;114|6|Balod|;115|6|Baloda Bazar|;116|6|Balrampur|;117|6|Bastar|;118|6|Bemetara|;119|6|Bijapur|;120|6|Bilaspur|;121|6|Dantewada|;122|6|Dhamtari|;123|6|Durg|;124|6|Gariyaband|;125|6|Gaurella Pendra Marwahi|;126|6|Janjgir-Champa|;127|6|Jashpur|;128|6|Kabirdham|;129|6|Kanker|;130|6|Kondagaon|;131|6|Korba|;132|6|Korea|;133|6|Mahasamund|;134|6|Mungeli|;135|6|Narayanpur|;136|6|Raigarh|;137|6|Raipur|;138|6|Rajnandgaon|;139|6|Sukma|;140|6|Surajpur|;141|6|Surguja|;142|7|Dadra and Nagar Haveli|;143|7|Daman|;144|7|Diu|;145|8|Central Delhi|Delhi;146|8|East Delhi|Delhi;147|8|New Delhi|Delhi;148|8|North Delhi|Delhi;149|8|North East Delhi|Delhi;150|8|North West Delhi|Delhi;151|8|Shahdara Delhi|Delhi;152|8|South Delhi|Delhi;153|8|South East Delhi|Delhi;154|8|South West Delhi|Delhi;155|8|West Delhi|Delhi;156|9|North Goa|;157|9|South Goa|;158|10|Ahmadabad|;159|10|Amreli|;160|10|Anand|;161|10|Arvalli|;162|10|Banas Kantha|;163|10|Bharuch|;164|10|Bhavnagar|;165|10|Botad|;166|10|Chhotaudepur|;167|10|Dang|;168|10|Devbhumi Dwarka|;169|10|Dohad|;170|10|Gandhinagar|;171|10|Gir Somnath|;172|10|Jamnagar|;173|10|Junagadh|;174|10|Kachchh|;175|10|Kheda|;176|10|Mahesana|;177|10|Mahisagar|;178|10|Morbi|;179|10|Narmada|;180|10|Navsari|;181|10|Panch Mahals|;182|10|Patan|;183|10|Porbandar|;184|10|Rajkot|;185|10|Sabar Kantha|;186|10|Surat|;187|10|Surendranagar|;188|10|Tapi|;189|10|Vadodara|;190|10|Valsad|;191|11|Ambala|;192|11|Bhiwani|;193|11|Charki Dadri|;194|11|Faridabad|;195|11|Fatehabad|;196|11|Gurugram|;197|11|Hisar|;198|11|Jhajjar|;199|11|Jind|;200|11|Kaithal|;201|11|Karnal|;202|11|Kurukshetra|;203|11|Mahendragarh|;204|11|Nuh|;205|11|Palwal|;206|11|Panchkula|;207|11|Panipat|;208|11|Rewari|;209|11|Rohtak|;210|11|Sirsa|;211|11|Sonipat|;212|11|Yamunanagar|;213|12|Bilaspur|;214|12|Chamba|;215|12|Hamirpur|;216|12|Kangra|;217|12|Kinnaur|;218|12|Kullu|;219|12|Lahul and Spiti|;220|12|Mandi|;221|12|Shimla|;222|12|Sirmaur|;223|12|Solan|;224|12|Una|;225|13|Anantnag|;226|13|Bandipora|;227|13|Baramulla|;228|13|Budgam|;229|13|Doda|;230|13|Ganderbal|;231|13|Jammu|;232|13|Kathua|;233|13|Kishtwar|;234|13|Kulgam|;235|13|Kupwara|;236|13|Poonch|;237|13|Pulwama|;238|13|Rajouri|;239|13|Ramban|;240|13|Reasi|;241|13|Samba|;242|13|Shopian|;243|13|Srinagar|;244|13|Udhampur|;245|14|Bokaro|;246|14|Chatra|;247|14|Deoghar|;248|14|Dhanbad|;249|14|Dumka|;250|14|East Singhbum|;251|14|Garhwa|;252|14|Giridih|;253|14|Godda|;254|14|Gumla|;255|14|Hazaribagh|;256|14|Jamtara|;257|14|Khunti|;258|14|Koderma|;259|14|Latehar|;260|14|Lohardaga|;261|14|Pakur|;262|14|Palamu|;263|14|Ramgarh|;264|14|Ranchi|;265|14|Sahebganj|;266|14|Saraikela Kharsawan|;267|14|Simdega|;268|14|West Singhbhum|;269|15|Bagalkote|;270|15|Ballari|;271|15|Belagavi|;272|15|Bengaluru Rural|;273|15|Bengaluru Urban|Bengaluru;274|15|Bidar|;275|15|Chamarajanagara|;276|15|Chikkaballapura|;277|15|Chikkamagaluru|;278|15|Chitradurga|;279|15|Dakshina Kannada|;280|15|Davangere|;281|15|Dharwad|;282|15|Gadag|;283|15|Hassan|;284|15|Haveri|;285|15|Kalaburagi|;286|15|Kodagu|;287|15|Kolar|;288|15|Koppal|;289|15|Mandya|;290|15|Mysuru|;291|15|Raichur|;292|15|Ramanagara|;293|15|Shivamogga|;294|15|Tumakuru|;295|15|Udupi|;296|15|Uttara Kannada|;297|15|Vijayapura|;298|15|Yadgir|;299|16|Alappuzha|;300|16|Ernakulam|;301|16|Idukki|;302|16|Kannur|;303|16|Kasaragod|;304|16|Kollam|;305|16|Kottayam|;306|16|Kozhikode|;307|16|Malappuram|;308|16|Palakkad|;309|16|Pathanamthitta|;310|16|Thiruvananthapuram|;311|16|Thrissur|;312|16|Wayanad|;313|17|Kargil|;314|17|Leh|;315|18|Lakshadweep|;316|19|Agar Malwa|;317|19|Alirajpur|;318|19|Anuppur|;319|19|Ashoknagar|;320|19|Balaghat|;321|19|Barwani|;322|19|Betul|;323|19|Bhind|;324|19|Bhopal|;325|19|Burhanpur|;326|19|Chhatarpur|;327|19|Chhindwara|;328|19|Damoh|;329|19|Datia|;330|19|Dewas|;331|19|Dhar|;332|19|Dindori|;333|19|East Nimar|;334|19|Guna|;335|19|Gwalior|;336|19|Harda|;337|19|Hoshangabad|;338|19|Indore|;339|19|Jabalpur|;340|19|Jhabua|;341|19|Katni|;342|19|Khargone|;343|19|Mandla|;344|19|Mandsaur|;345|19|Morena|;346|19|Narsinghpur|;347|19|Neemuch|;348|19|Niwari|;349|19|Panna|;350|19|Raisen|;351|19|Rajgarh|;352|19|Ratlam|;353|19|Rewa|;354|19|Sagar|;355|19|Satna|;356|19|Sehore|;357|19|Seoni|;358|19|Shahdol|;359|19|Shajapur|;360|19|Sheopur|;361|19|Shivpuri|;362|19|Sidhi|;363|19|Singrauli|;364|19|Tikamgarh|;365|19|Ujjain|;366|19|Umaria|;367|19|Vidisha|;368|20|Ahmednagar|;369|20|Akola|;370|20|Amravati|;371|20|Aurangabad|;372|20|Beed|;373|20|Bhandara|;374|20|Buldhana|;375|20|Chandrapur|;376|20|Dhule|;377|20|Gadchiroli|;378|20|Gondia|;379|20|Hingoli|;380|20|Jalgaon|;381|20|Jalna|;382|20|Kolhapur|;383|20|Latur|;384|20|Mumbai|;385|20|Mumbai Suburban|Mumbai;386|20|Nagpur|;387|20|Nanded|;388|20|Nandurbar|;389|20|Nashik|;390|20|Osmanabad|;391|20|Palghar|;392|20|Parbhani|;393|20|Pune|;394|20|Raigad|;395|20|Ratnagiri|;396|20|Sangli|;397|20|Satara|;398|20|Sindhudurg|;399|20|Solapur|;400|20|Thane|;401|20|Wardha|;402|20|Washim|;403|20|Yavatmal|;404|21|Bishnupur|;405|21|Chandel|;406|21|Churachandpur|;407|21|Imphal East|;408|21|Imphal West|;409|21|Jiribam|;410|21|Kakching|;411|21|Kamjong|;412|21|Kangpokpi|;413|21|Noney|;414|21|Pherzawl|;415|21|Senapati|;416|21|Tamenglong|;417|21|Tengnoupal|;418|21|Thoubal|;419|21|Ukhrul|;420|22|East Garo Hills|;421|22|East Jaintia Hills|;422|22|East Khasi Hills|;423|22|North Garo Hills|;424|22|Ri Bhoi|;425|22|South Garo Hills|;426|22|South West Garo Hills|;427|22|South West Khasi Hills|;428|22|West Garo Hills|;429|22|West Jaintia Hills|;430|22|West Khasi Hills|;431|23|Aizawl|;432|23|Champhai|;433|23|Hnahthial|;434|23|Khawzawl|;435|23|Kolasib|;436|23|Lawngtlai|;437|23|Lunglei|;438|23|Mamit|;439|23|Saiha|;440|23|Saitual|;441|23|Serchhip|;442|24|Dimapur|;443|24|Kiphire|;444|24|Kohima|;445|24|Longleng|;446|24|Mokokchung|;447|24|Mon|;448|24|Noklak|;449|24|Peren|;450|24|Phek|;451|24|Tuensang|;452|24|Wokha|;453|24|Zunheboto|;454|25|Anugul|;455|25|Balangir|;456|25|Baleshwar|;457|25|Bargarh|;458|25|Bhadrak|;459|25|Boudh|;460|25|Cuttack|;461|25|Deogarh|;462|25|Dhenkanal|;463|25|Gajapati|;464|25|Ganjam|;465|25|Jagatsinghapur|;466|25|Jajapur|;467|25|Jharsuguda|;468|25|Kalahandi|;469|25|Kandhamal|;470|25|Kendrapara|;471|25|Kendujhar|;472|25|Khordha|;473|25|Koraput|;474|25|Malkangiri|;475|25|Mayurbhanj|;476|25|Nabarangpur|;477|25|Nayagarh|;478|25|Nuapada|;479|25|Puri|;480|25|Rayagada|;481|25|Sambalpur|;482|25|Sonepur|;483|25|Sundargarh|;484|26|Karaikal|;485|26|Mahe|;486|26|Puducherry|;487|26|Yanam|;488|27|Amritsar|;489|27|Barnala|;490|27|Bathinda|;491|27|Faridkot|;492|27|Fatehgarh Sahib|;493|27|Fazilka|;494|27|Firozepur|;495|27|Gurdaspur|;496|27|Hoshiarpur|;497|27|Jalandhar|;498|27|Kapurthala|;499|27|Ludhiana|;500|27|Malerkotla|;501|27|Mansa|;502|27|Moga|;503|27|Pathankot|;504|27|Patiala|;505|27|Rupnagar|;506|27|SAS Nagar (Mohali)|;507|27|Sangrur|;508|27|Shahid Bhagat Singh Nagar|;509|27|Sri Muktsar Sahib|;510|27|Tarn Taran|;511|28|Ajmer|;512|28|Alwar|;513|28|Banswara|;514|28|Baran|;515|28|Barmer|;516|28|Bharatpur|;517|28|Bhilwara|;518|28|Bikaner|;519|28|Bundi|;520|28|Chittorgarh|;521|28|Churu|;522|28|Dausa|;523|28|Dholpur|;524|28|Dungarpur|;525|28|Ganganagar|;526|28|Hanumangarh|;527|28|Jaipur|;528|28|Jaisalmer|;529|28|Jalore|;530|28|Jhalawar|;531|28|Jhunjhunu|;532|28|Jodhpur|;533|28|Karauli|;534|28|Kota|;535|28|Nagaur|;536|28|Pali|;537|28|Pratapgarh|;538|28|Rajsamand|;539|28|Sawai Madhopur|;540|28|Sikar|;541|28|Sirohi|;542|28|Tonk|;543|28|Udaipur|;544|29|East Sikkim|;545|29|North Sikkim|;546|29|South Sikkim|;547|29|West Sikkim|;548|30|Ariyalur|;549|30|Chengalpattu|;550|30|Chennai|;551|30|Coimbatore|;552|30|Cuddalore|;553|30|Dharmapuri|;554|30|Dindigul|;555|30|Erode|;556|30|Kallakurichi|;557|30|Kanchipuram|;558|30|Kanniyakumari|;559|30|Karur|;560|30|Krishnagiri|;561|30|Madurai|;562|30|Mayiladuthurai|;563|30|Nagapattinam|;564|30|Namakkal|;565|30|Perambalur|;566|30|Pudukkottai|;567|30|Ramanathapuram|;568|30|Ranipet|;569|30|Salem|;570|30|Sivaganga|;571|30|Tenkasi|;572|30|Thanjavur|;573|30|The Nilgiris|;574|30|Theni|;575|30|Thiruvallur|;576|30|Thiruvarur|;577|30|Tiruchirappalli|;578|30|Tirunelveli|;579|30|Tirupathur|;580|30|Tiruppur|;581|30|Tiruvannamalai|;582|30|Tuticorin|;583|30|Vellore|;584|30|Villupuram|;585|30|Virudhunagar|;586|31|Adilabad|;587|31|Bhadradri Kothagudem|;588|31|Hyderabad|;589|31|Jagitial|;590|31|Jangoan|;591|31|Jayashankar Bhupalapally|;592|31|Jogulamba Gadwal|;593|31|Kamareddy|;594|31|Karimnagar|;595|31|Khammam|;596|31|Kumuram Bheem Asifabad|;597|31|Mahabubabad|;598|31|Mahabubnagar|;599|31|Mancherial|;600|31|Medak|;601|31|Medchal Malkajgiri|;602|31|Mulugu|;603|31|Nagarkurnool|;604|31|Nalgonda|;605|31|Narayanpet|;606|31|Nirmal|;607|31|Nizamabad|;608|31|Peddapalli|;609|31|Rajanna Sircilla|;610|31|Ranga Reddy|;611|31|Sangareddy|;612|31|Siddipet|;613|31|Suryapet|;614|31|Vikarabad|;615|31|Wanaparthy|;616|31|Warangal Rural|;617|31|Warangal Urban|;618|31|Yadadri Bhuvanagiri|;619|32|Dhalai|;620|32|Gomati|;621|32|Khowai|;622|32|North Tripura|;623|32|Sepahijala|;624|32|South Tripura|;625|32|Unakoti|;626|32|West Tripura|;627|33|Agra|;628|33|Aligarh|;629|33|Ambedkar Nagar|;630|33|Amethi|;631|33|Amroha|;632|33|Auraiya|;633|33|Ayodhya|;634|33|Azamgarh|;635|33|Baghpat|;636|33|Bahraich|;637|33|Ballia|;638|33|Balrampur|;639|33|Banda|;640|33|Barabanki|;641|33|Bareilly|;642|33|Basti|;643|33|Bhadohi|;644|33|Bijnor|;645|33|Budaun|;646|33|Bulandshahr|;647|33|Chandauli|;648|33|Chitrakoot|;649|33|Deoria|;650|33|Etah|;651|33|Etawah|;652|33|Farrukhabad|;653|33|Fatehpur|;654|33|Firozabad|;655|33|Gautam Buddha Nagar|;656|33|Ghaziabad|;657|33|Ghazipur|;658|33|Gonda|;659|33|Gorakhpur|;660|33|Hamirpur|;661|33|Hapur|;662|33|Hardoi|;663|33|Hathras|;664|33|Jalaun|;665|33|Jaunpur|;666|33|Jhansi|;667|33|Kannauj|;668|33|Kanpur Dehat|;669|33|Kanpur Nagar|;670|33|Kasganj|;671|33|Kaushambi|;672|33|Kheri|;673|33|Kushi Nagar|;674|33|Lalitpur|;675|33|Lucknow|;676|33|Maharajganj|;677|33|Mahoba|;678|33|Mainpuri|;679|33|Mathura|;680|33|Mau|;681|33|Meerut|;682|33|Mirzapur|;683|33|Moradabad|;684|33|Muzaffarnagar|;685|33|Pilibhit|;686|33|Pratapgarh|;687|33|Prayagraj|;688|33|Rae Bareli|;689|33|Rampur|;690|33|Saharanpur|;691|33|Sambhal|;692|33|Sant Kabeer Nagar|;693|33|Shahjahanpur|;694|33|Shamli|;695|33|Shravasti|;696|33|Siddharth Nagar|;697|33|Sitapur|;698|33|Sonbhadra|;699|33|Sultanpur|;700|33|Unnao|;701|33|Varanasi|;702|34|Almora|;703|34|Bageshwar|;704|34|Chamoli|;705|34|Champawat|;706|34|Dehradun|;707|34|Haridwar|;708|34|Nainital|;709|34|Pauri Garhwal|;710|34|Pithoragarh|;711|34|Rudra Prayag|;712|34|Tehri Garhwal|;713|34|Udam Singh Nagar|;714|34|Uttar Kashi|;715|35|North 24 Parganas|;716|35|South 24 Parganas|;717|35|Alipurduar|;718|35|Bankura|;719|35|Birbhum|;720|35|Coochbehar|;721|35|Darjeeling|;722|35|Dinajpur Dakshin|;723|35|Dinajpur Uttar|;724|35|Hooghly|;725|35|Howrah|;726|35|Jalpaiguri|;727|35|Jhargram|;728|35|Kalimpong|;729|35|Kolkata|;730|35|Maldah|;731|35|Medinipur East|;732|35|Medinipur West|;733|35|Murshidabad|;734|35|Nadia|;735|35|Paschim Bardhaman|;736|35|Purba Bardhaman|;737|35|Purulia|', ';') r;

-- Changing place within the same city board (e.g. Mumbai to Mumbai Suburban) is always allowed;
-- moving to another board or state is limited to once every 30 days.
create or replace function public.set_home_place(p_place text, p_district integer)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare u public.users; new_d public.districts; old_d public.districts; moved boolean;
begin
  if auth.uid() is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into new_d from public.districts where id = p_district;
  if not found then raise exception 'unknown_district'; end if;
  if char_length(btrim(coalesce(p_place, ''))) not between 2 and 60 then raise exception 'place_required'; end if;
  select * into u from public.users where id = auth.uid();
  if not found then raise exception 'profile_required'; end if;
  select * into old_d from public.districts where id = u.home_district_id;
  moved := old_d.id is null or old_d.state <> new_d.state or old_d.board <> new_d.board;
  if old_d.id is not null and moved and u.home_set_at > now() - interval '30 days' then
    raise exception 'home_locked: you can change your city again on %', to_char((u.home_set_at + interval '30 days') at time zone 'Asia/Kolkata', 'DD Mon');
  end if;
  update public.users
     set home_place = btrim(p_place),
         home_set_at = case when moved then now() else home_set_at end,
         home_district_id = p_district
   where id = auth.uid();
end $$;
