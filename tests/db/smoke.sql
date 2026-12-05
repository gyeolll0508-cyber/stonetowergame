-- tests/db/smoke.sql — 마이그레이션 적용 검사 (B7)
--  CI(.github/workflows/ci.yml)가 로컬 Supabase에 supabase/migrations/를 모두 적용한 뒤 실행해요.
--  모든 검사는 한 트랜잭션 안에서 하고 마지막에 되돌려요(rollback). 실패하면 'FAIL: …'로 멈춰요.
--  로컬에서 직접: psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f tests/db/smoke.sql
\set ON_ERROR_STOP on
begin;

-- 0. 표·함수가 다 있는지
do $$
declare
  need text[] := array['public.stone_towers', 'public.servers', 'public.visits', 'public.admin_logs', 'public.tower_deletions',
                       'public.tower_likes', 'public.tower_trash', 'public.client_errors', 'public.reports'];
  fn text[] := array['public.is_admin()', 'public.check_tower_gap()', 'public.server_stats()', 'public.search_towers(text)',
                     'public.admin_set_server(integer,text,boolean,integer,integer)', 'public.toggle_like(bigint)',
                     'public.owns_tower_card(text)', 'public.open_server_if_full()'];
  x text;
begin
  foreach x in array need loop
    if to_regclass(x) is null then raise exception 'FAIL: 표 % 없음', x; end if;
  end loop;
  foreach x in array fn loop
    if to_regprocedure(x) is null then raise exception 'FAIL: 함수 % 없음', x; end if;
  end loop;
  if to_regprocedure('public.admin_set_server(integer,text,boolean,integer)') is not null then
    raise exception 'FAIL: 예전 admin_set_server(4칸)가 남아 있음';
  end if;
end $$;

-- 1. 돌탑 간격은 같은 서버끼리만 (B3)
insert into public.servers (id, name) values (2, '서버 2') on conflict (id) do nothing;
insert into public.stone_towers (owner_id, nickname, wish, x, y, server_id) values (gen_random_uuid(), '하나', '시험', 1000, 1000, 1);
insert into public.stone_towers (owner_id, nickname, wish, x, y, server_id) values (gen_random_uuid(), '둘', '시험', 1000, 1000, 2);
do $$
begin
  begin
    insert into public.stone_towers (owner_id, nickname, wish, x, y, server_id) values (gen_random_uuid(), '셋', '시험', 1010, 1000, 1);
    raise exception 'FAIL: 같은 서버의 가까운 자리에 돌탑이 들어갔어요';
  exception when others then
    if sqlerrm not like 'tower_gap%' then raise; end if;
  end;
end $$;

-- 2. 서버별 돌탑 수·빈자리 (server_stats)
do $$
declare n int; f numeric;
begin
  select towers, free_ratio into n, f from public.server_stats() where id = 2;
  if n is distinct from 1 then raise exception 'FAIL: server_stats 서버 2 돌탑 수 % (1이어야 해요)', n; end if;
  if f is null or f <= 0.99 then raise exception 'FAIL: server_stats 서버 2 빈자리 %', f; end if;
end $$;

-- 3. 열린 서버가 모두 빈자리 20% 아래면 새 서버가 열려요
update public.servers set capacity = 50, is_open = true where id in (1, 2);
update public.servers set is_open = false where id > 2;
insert into public.stone_towers (owner_id, nickname, wish, x, y, server_id)
  select gen_random_uuid(), 'a' || i, '시험', 100 + (i % 30) * 60, 100 + (i / 30) * 60, 1 from generate_series(0, 39) i;
do $$
begin
  if exists (select 1 from public.servers where id > 2 and is_open) then
    raise exception 'FAIL: 서버 2에 빈자리가 많은데 새 서버가 열렸어요';
  end if;
end $$;
insert into public.stone_towers (owner_id, nickname, wish, x, y, server_id)
  select gen_random_uuid(), 'b' || i, '시험', 100 + (i % 30) * 60, 100 + (i / 30) * 60, 2 from generate_series(0, 39) i;
do $$
declare m int;
begin
  select max(id) into m from public.servers where is_open;
  if m is null or m <= 2 then raise exception 'FAIL: 모든 서버가 찼는데 새 서버가 열리지 않았어요'; end if;
  if not exists (select 1 from public.admin_logs where action = 'auto_open_server' and target = m::text) then
    raise exception 'FAIL: 자동 서버 열기 기록이 없어요';
  end if;
end $$;

-- 4. 모든 서버에서 돌탑 찾기
do $$
declare n int;
begin
  select count(*) into n from public.search_towers('둘');
  if n <> 1 then raise exception 'FAIL: search_towers(둘) % 개', n; end if;
  select count(*) into n from public.search_towers('%');   -- %는 글자 그대로 찾아요
  if n <> 0 then raise exception 'FAIL: search_towers(%%) % 개 (0이어야 해요)', n; end if;
  select count(*) into n from public.search_towers('');
  if n <> 0 then raise exception 'FAIL: 빈 검색어 % 개', n; end if;
end $$;

-- 5. 미리보기 카드: 돌탑 주인만 <번호>.png
do $$
declare t record;
begin
  select id, owner_id into t from public.stone_towers where nickname = '하나';
  perform set_config('request.jwt.claims', json_build_object('sub', t.owner_id, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', t.owner_id::text, true);
  if not public.owns_tower_card(t.id || '.png') then raise exception 'FAIL: 주인인데 카드를 못 올려요'; end if;
  if public.owns_tower_card(t.id || '.jpg') or public.owns_tower_card('../' || t.id || '.png') then
    raise exception 'FAIL: 이름 규칙 밖의 파일이 허용돼요';
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
  if public.owns_tower_card(t.id || '.png') then raise exception 'FAIL: 남의 돌탑 카드를 올릴 수 있어요'; end if;
  if to_regclass('storage.buckets') is not null and not exists (select 1 from storage.buckets where id = 'tower-cards' and public) then
    raise exception 'FAIL: tower-cards 버킷이 없거나 공개가 아니에요';
  end if;
end $$;

rollback;
\echo 'DB 검사 통과'
