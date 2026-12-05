-- =========================================================
-- 20261203000001_release_guard.sql — 다음 릴리즈 DB 변경 2 (기존 데이터는 지우거나 고치지 않아요)
--
--  순서: 20261202000002_release.sql 다음에 실행해요.
--        테스트용 프로젝트에서 먼저 실행 → 확인 → 운영 프로젝트는 백업한 뒤 실행.
--  여러 번 실행해도 괜찮아요(있으면 건너뛰거나 같은 내용으로 다시 만들어요).
--
--  들어 있는 것
--   A2  돌탑 기록 조작 막기: 수정 규칙(RLS) 다시 적기 + 쓰기 검사 트리거(guard_tower_write)
--        - owner_id·x·y·server_id·created_at은 못 바꿔요, 남의 돌탑은 못 고치고 못 지워요
--        - 높이는 내려가지 않고, 한 번 저장에 40층까지, 1층에 0.3초보다 빨리 못 올라가요
--          (넘으면 한도까지만 저장 — strict_mode = true로 바꾸면 거부)
--        - 숫자를 바꾸려면 guard_tower_write() 맨 위 세 줄만 고쳐요 (팀이 정할 것 4번)
--   B4  관리자 화면: 지운 돌탑 7일 보관·되돌리기(tower_trash), 서버 열기·닫기·간격(admin_set_server),
--        화면 오류 모으기(client_errors), 신고 모으기(reports)
--   B6  좋아요 서버 저장: tower_likes + stone_towers.like_count + toggle_like()
--   B9  입력값 보호: 닉네임·소원 길이 check, 금칙어 함수(has_banned_word), 실시간 비공개 채널 규칙
--   B1  30일 지난 빈 익명 계정 정리 함수(cleanup_anonymous_users) — 자동 실행은 아래 설명대로 pg_cron
--
--  실행 뒤 할 일
--   - (선택) 빈 익명 계정 자동 정리: Dashboard → Integrations → Cron 을 켜고 SQL Editor에서
--       select cron.schedule('cleanup-anon', '0 4 * * *', $$select public.cleanup_anonymous_users(30)$$);
--   - (선택) 실시간 비공개 채널: 아래 정책이 들어간 뒤 js/supabase-config.js 에 privateChannels: true 를 넣고,
--       Dashboard → Realtime → Settings 에서 "Allow public access"를 끄면 계정 없는 접속은 막혀요.
--   - Authentication → Policies 에서 stone_towers에 아래 말고 다른 정책(예: update using (true))이
--     남아 있으면 지워 주세요. (아래 트리거가 한 번 더 막지만, 정책도 깔끔한 게 좋아요)
--
--  되돌리기는 파일 맨 아래에 있어요.
-- =========================================================


-- ---------------------------------------------------------
-- B6. 좋아요 (서버에 저장, 계정(익명 포함)마다 돌탑 하나에 한 번)
-- ---------------------------------------------------------
alter table public.stone_towers add column if not exists like_count int not null default 0;
alter table public.stone_towers add column if not exists height_at timestamptz;   -- 높이가 마지막으로 오른 시각 (A2)

create table if not exists public.tower_likes (
  tower_id bigint not null references public.stone_towers (id) on delete cascade,
  user_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (tower_id, user_id)
);
create index if not exists tower_likes_user_idx on public.tower_likes (user_id);
alter table public.tower_likes enable row level security;
drop policy if exists "tower_likes read own" on public.tower_likes;
create policy "tower_likes read own" on public.tower_likes
  for select to authenticated using (user_id = (select auth.uid()));
grant select on table public.tower_likes to authenticated;
-- 누르기·취소는 toggle_like()로만 해요 (insert/delete 정책 없음)

create or replace function public.toggle_like(p_tower bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  n int;
  c int;
begin
  if uid is null then
    raise exception 'login needed' using errcode = '42501';
  end if;
  if not exists (select 1 from stone_towers where id = p_tower) then
    return jsonb_build_object('ok', false, 'error', 'gone');
  end if;
  delete from tower_likes where tower_id = p_tower and user_id = uid;
  get diagnostics n = row_count;
  if n = 0 then
    insert into tower_likes (tower_id, user_id) values (p_tower, uid) on conflict do nothing;
  end if;
  update stone_towers set like_count = (select count(*) from tower_likes where tower_id = p_tower)
    where id = p_tower
    returning like_count into c;
  return jsonb_build_object('ok', true, 'liked', n = 0, 'count', c);
end;
$$;
revoke all on function public.toggle_like(bigint) from public, anon;
grant execute on function public.toggle_like(bigint) to authenticated;

-- 지금까지는 브라우저마다 따로 셌으니 서버 숫자는 0부터 시작해요 (이미 있는 행은 그대로 0)
update public.stone_towers t set like_count = x.n
  from (select tower_id, count(*)::int as n from public.tower_likes group by tower_id) x
  where x.tower_id = t.id and t.like_count is distinct from x.n;


-- ---------------------------------------------------------
-- B9. 입력값 보호: 길이 check(기존 행은 검사하지 않음 — not valid) + 금칙어
--  금칙어 목록은 js/data.js 의 BAD_WORDS 와 같아요. 바꿀 때 둘 다 고쳐 주세요.
-- ---------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'stone_towers_nickname_len') then
    alter table public.stone_towers
      add constraint stone_towers_nickname_len check (char_length(nickname) between 1 and 10) not valid;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'stone_towers_wish_len') then
    alter table public.stone_towers
      add constraint stone_towers_wish_len check (char_length(wish) <= 60) not valid;
  end if;
end $$;

create or replace function public.has_banned_word(p text)
returns boolean
language sql
immutable
as $$
  select exists (
    select 1
    from unnest(array['씨발', '시발', 'ㅅㅂ', 'ㅆㅂ', '병신', 'ㅂㅅ', '좆', '개새끼', '새끼', '지랄', 'fuck', 'shit']) as w
    where position(w in lower(regexp_replace(coalesce(p, ''), '[[:space:]]', '', 'g'))) > 0
  );
$$;
grant execute on function public.has_banned_word(text) to anon, authenticated;


-- ---------------------------------------------------------
-- A2. 돌탑 쓰기 검사
--  화면(anon·authenticated 역할)에서 온 쓰기만 검사해요.
--  관리자 함수(security definer)·SQL Editor·좋아요 함수에서 한 변경은 그대로 통과해요.
-- ---------------------------------------------------------

-- 수정 규칙(RLS)을 레포에 남겨요 (baseline과 같은 내용 — 운영 DB에 없으면 생겨요)
alter table public.stone_towers enable row level security;
drop policy if exists "stone_towers read" on public.stone_towers;
create policy "stone_towers read" on public.stone_towers
  for select using (true);
drop policy if exists "stone_towers insert own" on public.stone_towers;
create policy "stone_towers insert own" on public.stone_towers
  for insert to authenticated with check (owner_id = (select auth.uid()));
drop policy if exists "stone_towers update own" on public.stone_towers;
create policy "stone_towers update own" on public.stone_towers
  for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
drop policy if exists "stone_towers delete own" on public.stone_towers;
create policy "stone_towers delete own" on public.stone_towers
  for delete to authenticated using (owner_id = (select auth.uid()));

create or replace function public.guard_tower_write()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  max_step constant int := 40;        -- 한 번 저장에 오를 수 있는 최대 층 수 (한 판에서 실제로 가능한 최대 층 수)
  ms_per_floor constant int := 300;   -- 1층 오르는 데 걸리는 최소 시간(ms) — 지난번 높이 기록 뒤로 이만큼은 지나야 해요
  strict_mode constant boolean := false;
  -- strict_mode = false: 한도를 넘은 높이는 한도까지만 저장해요(진짜 고수의 기록도 다음 저장 때 마저 올라가요).
  -- strict_mode = true : 한도를 넘으면 저장 자체를 거부해요.
  up int;
  allowed int;
begin
  if current_user not in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.height_at := coalesce(new.height_at, now());
    elsif tg_op = 'UPDATE' and new.height is distinct from old.height then
      new.height_at := now();
    end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'DELETE' then
    if old.owner_id is distinct from auth.uid() then
      raise exception 'tower_rule: not your tower' using errcode = '42501', hint = 'tower_rule';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    new.owner_id := auth.uid();
    new.created_at := now();
    new.height_at := now();
    new.like_count := 0;
    if coalesce(new.height, 0) > max_step or coalesce(new.last_height, 0) > max_step then
      if strict_mode then
        raise exception 'tower_rule: too high for one save' using errcode = 'P0001', hint = 'tower_rule';
      end if;
      new.height := least(coalesce(new.height, 0), max_step);
      new.last_height := least(coalesce(new.last_height, 0), max_step);
    end if;
    if public.has_banned_word(new.nickname) or public.has_banned_word(new.wish) then
      raise exception 'banned_word' using errcode = 'P0001', hint = 'banned_word';
    end if;
    return new;
  end if;

  -- UPDATE
  if old.owner_id is distinct from auth.uid() then
    raise exception 'tower_rule: not your tower' using errcode = '42501', hint = 'tower_rule';
  end if;
  if new.owner_id is distinct from old.owner_id or new.x is distinct from old.x or new.y is distinct from old.y
     or new.server_id is distinct from old.server_id or new.created_at is distinct from old.created_at then
    raise exception 'tower_rule: fixed column' using errcode = 'P0001', hint = 'tower_rule';
  end if;
  new.like_count := old.like_count;   -- 좋아요 수는 toggle_like()만 바꿔요
  new.height_at := old.height_at;
  if new.height < old.height then
    raise exception 'tower_rule: height cannot go down' using errcode = 'P0001', hint = 'tower_rule';
  end if;
  up := new.height - old.height;
  if up > 0 then
    -- 지난번 높이 기록 뒤로 지난 시간만큼만 오를 수 있어요 (한 번에 max_step까지)
    allowed := least(max_step,
      floor(extract(epoch from (now() - coalesce(old.height_at, old.created_at, now()))) * 1000 / ms_per_floor)::int);
    if up > allowed then
      if strict_mode then
        raise exception 'tower_rule: too high or too fast' using errcode = 'P0001', hint = 'tower_rule';
      end if;
      new.height := old.height + greatest(0, allowed);
    end if;
    if new.height > old.height then
      new.height_at := now();
    end if;
  end if;
  if new.last_height > greatest(new.height, old.height) then
    new.last_height := greatest(new.height, old.height);   -- 이번 판 기록이 최고 기록보다 높을 순 없어요
  end if;
  if (new.nickname is distinct from old.nickname and public.has_banned_word(new.nickname))
     or (new.wish is distinct from old.wish and public.has_banned_word(new.wish)) then
    raise exception 'banned_word' using errcode = 'P0001', hint = 'banned_word';
  end if;
  return new;
end;
$$;

drop trigger if exists stone_towers_guard on public.stone_towers;
create trigger stone_towers_guard
  before insert or update on public.stone_towers
  for each row execute function public.guard_tower_write();
drop trigger if exists stone_towers_guard_del on public.stone_towers;
create trigger stone_towers_guard_del
  before delete on public.stone_towers
  for each row execute function public.guard_tower_write();


-- ---------------------------------------------------------
-- B4. 지운 돌탑 7일 보관 · 되돌리기
--  행은 예전처럼 지우고(그래야 1인 1탑·변경분 조회가 그대로예요) 내용을 tower_trash에 7일 보관해요.
-- ---------------------------------------------------------
create table if not exists public.tower_trash (
  tower_id bigint primary key,
  data jsonb not null,
  likes uuid[] not null default '{}',
  deleted_by uuid,
  deleted_at timestamptz not null default now()
);
create index if not exists tower_trash_deleted_at_idx on public.tower_trash (deleted_at);
alter table public.tower_trash enable row level security;
drop policy if exists "tower_trash read admin" on public.tower_trash;
create policy "tower_trash read admin" on public.tower_trash
  for select to authenticated using (public.is_admin());
grant select on table public.tower_trash to authenticated;

create or replace function public.admin_delete_tower(p_id text)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
  v public.stone_towers;
  lk uuid[];
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  delete from tower_trash where deleted_at < now() - interval '7 days';
  select * into v from stone_towers where id::text = p_id;
  if not found then
    return 0;
  end if;
  select coalesce(array_agg(user_id), '{}') into lk from tower_likes where tower_id = v.id;
  insert into tower_trash (tower_id, data, likes, deleted_by) values (v.id, to_jsonb(v), lk, auth.uid())
  on conflict (tower_id) do update
    set data = excluded.data, likes = excluded.likes, deleted_by = excluded.deleted_by, deleted_at = now();
  delete from stone_towers where id = v.id;
  get diagnostics n = row_count;
  insert into admin_logs (admin_id, action, target, detail) values (auth.uid(), 'delete_tower', p_id, to_jsonb(v) - 'owner_id');
  return n;
end;
$$;
revoke all on function public.admin_delete_tower(text) from public, anon;
grant execute on function public.admin_delete_tower(text) to authenticated;

-- 되돌리기 → { ok, error? }  error: expired(7일 지남) | owner_has_tower(주인이 새 돌탑을 세움) | tower_gap(그 자리 옆에 새 돌탑)
create or replace function public.admin_restore_tower(p_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.tower_trash;
  v_owner uuid;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select * into r from tower_trash where tower_id::text = p_id;
  if not found or r.deleted_at < now() - interval '7 days' then
    return jsonb_build_object('ok', false, 'error', 'expired');
  end if;
  v_owner := (r.data ->> 'owner_id')::uuid;
  if exists (select 1 from stone_towers where owner_id = v_owner) then
    return jsonb_build_object('ok', false, 'error', 'owner_has_tower');
  end if;
  begin
    insert into stone_towers overriding system value
      select * from jsonb_populate_record(null::public.stone_towers, r.data || jsonb_build_object('like_count', 0));
  exception
    when unique_violation then
      return jsonb_build_object('ok', false, 'error', 'owner_has_tower');
    when raise_exception then
      return jsonb_build_object('ok', false, 'error', case when sqlerrm like 'tower_gap%' then 'tower_gap' else sqlerrm end);
  end;
  insert into tower_likes (tower_id, user_id)
    select r.tower_id, u from unnest(r.likes) as u
    on conflict do nothing;
  update stone_towers set like_count = (select count(*) from tower_likes where tower_id = r.tower_id) where id = r.tower_id;
  -- 변경분 조회(B10)가 되돌린 돌탑을 다시 지우지 않게 지운 기록도 없애요
  delete from tower_deletions where tower_id = r.tower_id;
  delete from tower_trash where tower_id = r.tower_id;
  insert into admin_logs (admin_id, action, target) values (auth.uid(), 'restore_tower', p_id);
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.admin_restore_tower(text) from public, anon;
grant execute on function public.admin_restore_tower(text) to authenticated;


-- ---------------------------------------------------------
-- B4. 서버 열기·닫기·간격 (관리자) — 없는 번호면 새 서버를 만들어요
-- ---------------------------------------------------------
create or replace function public.admin_set_server(p_id int, p_name text default null, p_open boolean default null, p_gap int default null)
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
  insert into servers (id, name, is_open, tower_gap)
  values (p_id, coalesce(nullif(left(trim(p_name), 20), ''), '서버 ' || p_id), coalesce(p_open, true), coalesce(p_gap, 55))
  on conflict (id) do update set
    name = coalesce(nullif(left(trim(p_name), 20), ''), servers.name),
    is_open = coalesce(p_open, servers.is_open),
    tower_gap = coalesce(p_gap, servers.tower_gap)
  returning * into s;
  insert into admin_logs (admin_id, action, target, detail)
  values (auth.uid(), 'set_server', p_id::text, jsonb_build_object('name', s.name, 'is_open', s.is_open, 'tower_gap', s.tower_gap));
  return to_jsonb(s);
end;
$$;
revoke all on function public.admin_set_server(int, text, boolean, int) from public, anon;
grant execute on function public.admin_set_server(int, text, boolean, int) to authenticated;


-- ---------------------------------------------------------
-- B4. 화면 오류 모으기 · B9. 신고 모으기 (관리자만 읽어요, 쓰기는 함수로만 — 도배 방지 포함)
-- ---------------------------------------------------------
create table if not exists public.client_errors (
  id bigint generated always as identity primary key,
  user_id uuid,
  browser_id text,
  message text not null,
  stack text,
  url text,
  user_agent text,
  created_at timestamptz not null default now()
);
create index if not exists client_errors_created_idx on public.client_errors (created_at);
create index if not exists client_errors_browser_idx on public.client_errors (browser_id, created_at);
alter table public.client_errors enable row level security;
drop policy if exists "client_errors read admin" on public.client_errors;
create policy "client_errors read admin" on public.client_errors
  for select to authenticated using (public.is_admin());
grant select on table public.client_errors to authenticated;

create or replace function public.log_client_error(p_browser text, p_message text, p_stack text default null, p_url text default null, p_ua text default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_message is null or p_browser is null or char_length(p_browser) not between 8 and 64 then
    return;
  end if;
  -- 브라우저마다 시간당 30개, 전체로는 1분에 300개까지만
  if (select count(*) from client_errors where browser_id = p_browser and created_at > now() - interval '1 hour') >= 30
     or (select count(*) from client_errors where created_at > now() - interval '1 minute') >= 300 then
    return;
  end if;
  insert into client_errors (user_id, browser_id, message, stack, url, user_agent)
  values (auth.uid(), p_browser, left(p_message, 500), left(p_stack, 4000), left(p_url, 300), left(p_ua, 300));
end;
$$;
revoke all on function public.log_client_error(text, text, text, text, text) from public;
grant execute on function public.log_client_error(text, text, text, text, text) to anon, authenticated;

create table if not exists public.reports (
  id bigint generated always as identity primary key,
  reporter uuid,
  browser_id text,
  target_name text,
  target_peer text,
  text text,
  server_id int,
  created_at timestamptz not null default now()
);
create index if not exists reports_created_idx on public.reports (created_at);
alter table public.reports enable row level security;
drop policy if exists "reports read admin" on public.reports;
create policy "reports read admin" on public.reports
  for select to authenticated using (public.is_admin());
grant select on table public.reports to authenticated;

create or replace function public.report_user(p_browser text, p_name text, p_peer text, p_text text default null, p_server int default null)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_browser is null or char_length(p_browser) not between 8 and 64 then
    return false;
  end if;
  if (select count(*) from reports where browser_id = p_browser and created_at > now() - interval '1 hour') >= 20 then
    return false;
  end if;
  insert into reports (reporter, browser_id, target_name, target_peer, text, server_id)
  values (auth.uid(), p_browser, left(p_name, 20), left(p_peer, 40), left(p_text, 200), p_server);
  return true;
end;
$$;
revoke all on function public.report_user(text, text, text, text, int) from public;
grant execute on function public.report_user(text, text, text, text, int) to anon, authenticated;


-- ---------------------------------------------------------
-- B1. 30일 지난 빈 익명 계정 정리 (돌탑이 없고, 보관 중인 지운 돌탑도 없는 익명 계정만)
--  관리자 계정이나 pg_cron(SQL Editor)에서만 실행돼요. 지운 계정 수를 돌려줘요.
-- ---------------------------------------------------------
create or replace function public.cleanup_anonymous_users(p_days int default 30)
returns int
language plpgsql
security definer
set search_path = public, auth
as $$
declare n int;
begin
  if coalesce(auth.role(), '') in ('anon', 'authenticated') and not public.is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  delete from auth.users u
  where u.is_anonymous
    and u.created_at < now() - make_interval(days => greatest(7, coalesce(p_days, 30)))
    and coalesce(u.last_sign_in_at, u.created_at) < now() - make_interval(days => greatest(7, coalesce(p_days, 30)))
    and not exists (select 1 from public.stone_towers t where t.owner_id = u.id)
    and not exists (select 1 from public.tower_trash x where x.data ->> 'owner_id' = u.id::text);
  get diagnostics n = row_count;
  if auth.uid() is not null then
    insert into public.admin_logs (admin_id, action, target) values (auth.uid(), 'cleanup_anon', n::text);
  end if;
  return n;
end;
$$;
revoke all on function public.cleanup_anonymous_users(int) from public, anon;
grant execute on function public.cleanup_anonymous_users(int) to authenticated;


-- ---------------------------------------------------------
-- B9. 실시간 비공개 채널 규칙 (Realtime Authorization)
--  계정(익명 포함)이 있는 사용자만 campus-… 채널(서버별 채널·로비)에 들어오고 보낼 수 있어요.
--  클라이언트는 SUPABASE_CONFIG.privateChannels = true 일 때만 비공개 채널을 써요(기본은 지금처럼 공개).
-- ---------------------------------------------------------
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'realtime' and table_name = 'messages') then
    execute 'drop policy if exists "stonetower live read" on realtime.messages';
    execute $p$create policy "stonetower live read" on realtime.messages
      for select to authenticated using (realtime.topic() like 'campus-%')$p$;
    execute 'drop policy if exists "stonetower live write" on realtime.messages';
    execute $p$create policy "stonetower live write" on realtime.messages
      for insert to authenticated with check (realtime.topic() like 'campus-%')$p$;
  end if;
end $$;


-- =========================================================
-- [되돌리기] 필요할 때만. 기존 stone_towers 행은 그대로 남아요.
-- =========================================================
-- drop policy if exists "stonetower live read" on realtime.messages;
-- drop policy if exists "stonetower live write" on realtime.messages;
-- drop trigger if exists stone_towers_guard on public.stone_towers;
-- drop trigger if exists stone_towers_guard_del on public.stone_towers;
-- drop function if exists public.guard_tower_write();
-- drop function if exists public.toggle_like(bigint), public.admin_restore_tower(text), public.admin_set_server(int, text, boolean, int);
-- drop function if exists public.log_client_error(text, text, text, text, text), public.report_user(text, text, text, text, int);
-- drop function if exists public.cleanup_anonymous_users(int), public.has_banned_word(text);
-- drop table if exists public.tower_likes, public.tower_trash, public.client_errors, public.reports;
-- alter table public.stone_towers drop constraint if exists stone_towers_nickname_len;
-- alter table public.stone_towers drop constraint if exists stone_towers_wish_len;
-- alter table public.stone_towers drop column if exists like_count;
-- alter table public.stone_towers drop column if exists height_at;
-- (admin_delete_tower를 예전처럼 바로 지우기로 돌리려면 20261202000002_release.sql의 그 함수만 다시 실행)
-- (select cron.unschedule('cleanup-anon'); — pg_cron을 걸었다면)
