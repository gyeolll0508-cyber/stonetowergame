-- =========================================================
-- 20261206000001_server_maps.sql — 다음 릴리즈 DB 변경 3 (기존 데이터는 지우거나 고치지 않아요)
--
--  순서: 20261203000001_release_guard.sql 다음에 실행해요.
--        테스트용 프로젝트에서 먼저 실행 → 확인 → 운영 프로젝트는 백업한 뒤 실행.
--  여러 번 실행해도 괜찮아요(있으면 건너뛰거나 같은 내용으로 다시 만들어요).
--
--  들어 있는 것
--   B3  서버마다 따로인 지도
--        - 돌탑 간격은 같은 서버의 돌탑끼리만 비교해요 (다른 서버의 같은 자리에는 세울 수 있어요)
--        - servers.capacity: 한 서버 지도에 들어가는 돌탑 수(추정). 빈자리 비율 = 1 - 돌탑 수 / capacity
--          (막는 한도가 아니라 서버를 고르고 새로 여는 기준이에요. 간격 55px 지도에 빽빽이 채우면 약 1,300개,
--           사람들이 띄엄띄엄 세우면 그 절반 정도라서 기본값 700)
--        - server_stats(): 서버별 돌탑 수·빈자리 비율 (서버 목록 창, 자동 배정)
--        - 열린 서버가 모두 빈자리 20% 아래로 내려가면 새 서버를 자동으로 열어요 (open_server_if_full)
--        - search_towers(): 모든 서버에서 친구 돌탑 찾기 (찾으면 그 서버로 옮겨 가요)
--        - admin_set_server(): capacity도 바꿀 수 있게
--   B5  돌탑 미리보기 카드 이미지 저장소(tower-cards, 공개 읽기)
--        - 돌탑 주인만 자기 돌탑 번호 이름(<번호>.png)으로 올리고 바꿀 수 있어요
--
--  되돌리기는 파일 맨 아래에 있어요.
-- =========================================================


-- ---------------------------------------------------------
-- B3. 서버 용량(빈자리 기준)
-- ---------------------------------------------------------
alter table public.servers add column if not exists capacity int not null default 700;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'servers_capacity_check') then
    alter table public.servers add constraint servers_capacity_check check (capacity between 50 and 5000);
  end if;
end $$;

-- 서버별 돌탑 수를 빨리 세려고
create index if not exists stone_towers_server_idx on public.stone_towers (server_id);


-- ---------------------------------------------------------
-- B3. 돌탑 간격: 같은 서버끼리만 비교
-- ---------------------------------------------------------
create or replace function public.check_tower_gap()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare g int;
begin
  if tg_op = 'UPDATE' and new.x = old.x and new.y = old.y and new.server_id = old.server_id then
    return new;
  end if;
  select tower_gap into g from servers where id = new.server_id;
  if g is null then
    raise exception 'unknown server %', new.server_id using errcode = '23503';
  end if;
  -- 같은 서버에 동시에 같은 자리를 잡지 못하게 (서버마다 따로 잠가요)
  perform pg_advisory_xact_lock(hashtext('stone_towers_gap:' || new.server_id));
  if exists (
    select 1 from stone_towers t
    where t.id <> new.id
      and t.server_id = new.server_id
      -- 내 돌탑을 다시 올리는 경우는 간격 대신 1인 1탑(23505)으로 걸리게 둬요
      and (new.owner_id is null or t.owner_id is distinct from new.owner_id)
      and (t.x - new.x) * (t.x - new.x) + (t.y - new.y) * (t.y - new.y) < g * g
  ) then
    raise exception 'tower_gap: too close to another tower' using errcode = 'P0001', hint = 'tower_gap';
  end if;
  return new;
end;
$$;


-- ---------------------------------------------------------
-- B3. 서버별 돌탑 수·빈자리 (누구나 읽어요)
-- ---------------------------------------------------------
create or replace function public.server_stats()
returns table (id int, name text, is_open boolean, tower_gap int, capacity int, towers int, free_ratio numeric)
language sql
stable
security definer
set search_path = public
as $$
  select s.id, s.name, s.is_open, s.tower_gap, s.capacity,
         coalesce(c.n, 0)::int as towers,
         round(greatest(0, 1 - coalesce(c.n, 0)::numeric / s.capacity), 3) as free_ratio
  from servers s
  left join (select server_id, count(*) as n from stone_towers group by server_id) c on c.server_id = s.id
  order by s.id;
$$;
revoke all on function public.server_stats() from public;
grant execute on function public.server_stats() to anon, authenticated;


-- ---------------------------------------------------------
-- B3. 열린 서버가 모두 거의 찼으면 새 서버 열기
--  - 돌탑이 새로 생길 때마다(문장 단위) 확인해요
--  - 기준: 열린 서버 모두 빈자리 비율 < 20%  (숫자는 free_min 한 줄만 고쳐요)
--  - 새 서버는 가장 큰 번호 + 1 (64번까지), 간격·용량은 서버 1과 같게
--  - 관리 기록(admin_logs)에는 admin_id = 0000…(자동)으로 남겨요
-- ---------------------------------------------------------
create or replace function public.open_server_if_full()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  free_min constant numeric := 0.2;
  next_id int;
  base servers;
begin
  if exists (
    select 1 from servers s
    where s.is_open
      and (select count(*) from stone_towers t where t.server_id = s.id) < s.capacity * (1 - free_min)
  ) then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtext('servers_auto_open'));
  -- 잠금을 기다리는 사이 다른 사람이 이미 열었을 수 있어요
  if exists (
    select 1 from servers s
    where s.is_open
      and (select count(*) from stone_towers t where t.server_id = s.id) < s.capacity * (1 - free_min)
  ) then
    return null;
  end if;
  select coalesce(max(id), 0) + 1 into next_id from servers;
  if next_id > 64 then
    return null;
  end if;
  select * into base from servers where id = 1;
  insert into servers (id, name, is_open, tower_gap, capacity)
  values (next_id, '서버 ' || next_id, true, coalesce(base.tower_gap, 55), coalesce(base.capacity, 700));
  insert into admin_logs (admin_id, action, target, detail)
  values ('00000000-0000-0000-0000-000000000000', 'auto_open_server', next_id::text,
          jsonb_build_object('reason', 'free_ratio < ' || free_min));
  return null;
end;
$$;
revoke all on function public.open_server_if_full() from public, anon, authenticated;

drop trigger if exists stone_towers_auto_server on public.stone_towers;
create trigger stone_towers_auto_server
  after insert on public.stone_towers
  for each statement execute function public.open_server_if_full();


-- ---------------------------------------------------------
-- B3·B6. 모든 서버에서 돌탑 찾기 (닉네임·소원, 최대 20개)
-- ---------------------------------------------------------
create or replace function public.search_towers(p_q text)
returns table (id bigint, nickname text, wish text, height int, cat text, server_id int)
language sql
stable
set search_path = public
as $$
  with q as (
    select '%' || replace(replace(replace(left(trim(coalesce(p_q, '')), 20), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pat
  )
  select t.id, t.nickname, t.wish, t.height, t.cat, t.server_id
  from stone_towers t, q
  where length(trim(coalesce(p_q, ''))) > 0
    and (t.nickname ilike q.pat or t.wish ilike q.pat)
  order by (t.nickname ilike q.pat) desc, t.height desc, t.id
  limit 20;
$$;
revoke all on function public.search_towers(text) from public;
grant execute on function public.search_towers(text) to anon, authenticated;


-- ---------------------------------------------------------
-- B4. 서버 열기·닫기·간격·용량 (관리자) — 예전 4칸짜리는 지우고 5칸으로
-- ---------------------------------------------------------
drop function if exists public.admin_set_server(int, text, boolean, int);
create or replace function public.admin_set_server(p_id int, p_name text default null, p_open boolean default null,
                                                   p_gap int default null, p_capacity int default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare s public.servers;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if p_id is null or p_id < 1 or p_id > 64 then
    raise exception 'bad server id';
  end if;
  insert into servers (id, name, is_open, tower_gap, capacity)
  values (p_id, coalesce(nullif(left(trim(p_name), 20), ''), '서버 ' || p_id), coalesce(p_open, true),
          coalesce(p_gap, 55), coalesce(p_capacity, 700))
  on conflict (id) do update set
    name = coalesce(nullif(left(trim(p_name), 20), ''), servers.name),
    is_open = coalesce(p_open, servers.is_open),
    tower_gap = coalesce(p_gap, servers.tower_gap),
    capacity = coalesce(p_capacity, servers.capacity)
  returning * into s;
  insert into admin_logs (admin_id, action, target, detail)
  values (auth.uid(), 'set_server', p_id::text,
          jsonb_build_object('name', s.name, 'is_open', s.is_open, 'tower_gap', s.tower_gap, 'capacity', s.capacity));
  return to_jsonb(s);
end;
$$;
revoke all on function public.admin_set_server(int, text, boolean, int, int) from public, anon;
grant execute on function public.admin_set_server(int, text, boolean, int, int) to authenticated;


-- ---------------------------------------------------------
-- B5. 돌탑 미리보기 카드 이미지 (1200×630, 메신저 링크 미리보기용)
--  - 공개 버킷: 누구나 /storage/v1/object/public/tower-cards/<번호>.png 로 읽어요
--  - 올리기·바꾸기: 그 돌탑의 주인만, 이름은 <돌탑 번호>.png 하나만
-- ---------------------------------------------------------
create or replace function public.owns_tower_card(p_name text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_name ~ '^[0-9]{1,18}\.png$'
     and exists (select 1 from stone_towers t
                 where t.id = split_part(p_name, '.', 1)::bigint and t.owner_id = auth.uid());
$$;
revoke all on function public.owns_tower_card(text) from public;
grant execute on function public.owns_tower_card(text) to authenticated;

-- 저장소 표가 아직 없거나(로컬에서 저장소 서비스가 늦게 뜬 경우) 칸이 적어도 실패하지 않게 나눠서 만들어요
do $$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage.buckets 없음 — 미리보기 카드 저장소는 건너뛰어요';
    return;
  end if;
  if exists (select 1 from information_schema.columns
             where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types') then
    execute $q$
      insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
      values ('tower-cards', 'tower-cards', true, 1048576, array['image/png'])
      on conflict (id) do update set public = true, file_size_limit = 1048576, allowed_mime_types = array['image/png']
    $q$;
  else
    insert into storage.buckets (id, name, public) values ('tower-cards', 'tower-cards', true)
    on conflict (id) do update set public = true;
  end if;

  if to_regclass('storage.objects') is null then
    return;
  end if;
  drop policy if exists "tower cards read" on storage.objects;
  create policy "tower cards read" on storage.objects for select
    using (bucket_id = 'tower-cards');
  drop policy if exists "tower cards insert" on storage.objects;
  create policy "tower cards insert" on storage.objects for insert to authenticated
    with check (bucket_id = 'tower-cards' and public.owns_tower_card(name));
  drop policy if exists "tower cards update" on storage.objects;
  create policy "tower cards update" on storage.objects for update to authenticated
    using (bucket_id = 'tower-cards' and public.owns_tower_card(name))
    with check (bucket_id = 'tower-cards' and public.owns_tower_card(name));
end $$;


-- =========================================================
-- 되돌리기 (필요할 때만, 위에서 만든 것만 지워요)
-- ---------------------------------------------------------
-- drop policy if exists "tower cards read" on storage.objects;
-- drop policy if exists "tower cards insert" on storage.objects;
-- drop policy if exists "tower cards update" on storage.objects;
-- drop function if exists public.owns_tower_card(text);
-- (버킷 tower-cards는 Dashboard → Storage에서 비운 뒤 지워요)
-- drop trigger if exists stone_towers_auto_server on public.stone_towers;
-- drop function if exists public.open_server_if_full();
-- drop function if exists public.search_towers(text);
-- drop function if exists public.server_stats();
-- drop function if exists public.admin_set_server(int, text, boolean, int, int);
--   → 예전 admin_set_server(int, text, boolean, int)는 20261203000001_release_guard.sql의 해당 부분을 다시 실행
-- check_tower_gap()은 20261202000002_release.sql의 해당 부분을 다시 실행하면 모든 서버 비교로 돌아가요
-- drop index if exists public.stone_towers_server_idx;
-- alter table public.servers drop column if exists capacity;
-- =========================================================
