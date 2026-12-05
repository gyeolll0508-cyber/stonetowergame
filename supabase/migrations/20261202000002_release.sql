-- =========================================================
-- 20261202000002_release.sql — 다음 릴리즈 DB 변경 (기존 데이터는 지우거나 고치지 않아요)
--
--  순서: 테스트용 프로젝트에서 먼저 실행 → 확인 → 운영 프로젝트는 백업한 뒤 실행.
--  여러 번 실행해도 괜찮아요(있으면 건너뛰거나 같은 내용으로 다시 만들어요).
--
--  들어 있는 것
--   A1  관리자 잠그기: profiles.role + is_admin(), admin_logs, 관리자 함수는 관리자만
--   B2  방문 집계: visits(30분 안 재방문은 1회, 도달 단계 max_stage), log_visit(), 통계 함수
--   B3  서버 분리: servers, stone_towers.server_id, 돌탑 간격(서버별 tower_gap) 트리거
--   B10 바뀐 돌탑만 받기: updated_at 자동 갱신 + 인덱스, 지운 돌탑 기록(tower_deletions)
--
--  실행 뒤 할 일
--   - 관리자 지정: 관리자가 될 사람이 이메일(또는 Google)로 로그인한 뒤, 그 사람의 user id로
--       insert into public.profiles (user_id, role) values ('<user id>', 'admin')
--         on conflict (user_id) do update set role = 'admin';
--     (user id는 Authentication → Users 에서 복사)
--
--  되돌리기는 파일 맨 아래에 있어요.
-- =========================================================


-- ---------------------------------------------------------
-- A1. 관리자 역할
-- ---------------------------------------------------------
create table if not exists public.profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null default 'user' check (role in ('user', 'admin')),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
drop policy if exists "profiles read own" on public.profiles;
create policy "profiles read own" on public.profiles
  for select to authenticated using (user_id = (select auth.uid()));
-- 역할은 SQL Editor에서만 바꿔요 (insert/update 정책 없음)

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from profiles where user_id = auth.uid() and role = 'admin');
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to anon, authenticated;

create table if not exists public.admin_logs (
  id bigint generated always as identity primary key,
  admin_id uuid not null,
  action text not null,
  target text,
  detail jsonb,
  created_at timestamptz not null default now()
);
alter table public.admin_logs enable row level security;
drop policy if exists "admin_logs read admin" on public.admin_logs;
create policy "admin_logs read admin" on public.admin_logs
  for select to authenticated using (public.is_admin());

-- 건물 배치 표 (운영 DB에 아직 없을 수 있어요)
create table if not exists public.campus_layout (
  id int primary key default 1 check (id = 1),
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.campus_layout enable row level security;
drop policy if exists "campus_layout read" on public.campus_layout;
create policy "campus_layout read" on public.campus_layout for select using (true);

-- 관리자 함수: 이제 관리자 계정만 실행할 수 있어요 (예전엔 ?admin 주소만 알면 누구나)
create or replace function public.save_campus_layout(p_data jsonb)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare t timestamptz;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  if coalesce(jsonb_typeof(p_data -> 'places'), '') <> 'array' or length(p_data::text) > 200000 then
    raise exception 'bad layout';
  end if;
  insert into campus_layout (id, data, updated_at) values (1, p_data, now())
  on conflict (id) do update set data = excluded.data, updated_at = now()
  returning updated_at into t;
  insert into admin_logs (admin_id, action, target) values (auth.uid(), 'save_layout', null);
  return t;
end;
$$;

create or replace function public.admin_delete_tower(p_id text)
returns int
language plpgsql
security definer
set search_path = public
as $$
declare n int; info jsonb;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  select to_jsonb(t) - 'owner_id' into info from stone_towers t where id::text = p_id;
  delete from stone_towers where id::text = p_id;
  get diagnostics n = row_count;
  if n > 0 then
    insert into admin_logs (admin_id, action, target, detail) values (auth.uid(), 'delete_tower', p_id, info);
  end if;
  return n;
end;
$$;

revoke all on function public.save_campus_layout(jsonb) from public, anon;
revoke all on function public.admin_delete_tower(text) from public, anon;
grant execute on function public.save_campus_layout(jsonb) to authenticated;
grant execute on function public.admin_delete_tower(text) to authenticated;


-- ---------------------------------------------------------
-- B3. 서버(논리 서버) + 돌탑 간격
-- ---------------------------------------------------------
create table if not exists public.servers (
  id int primary key check (id > 0),
  name text not null,
  tower_gap int not null default 55 check (tower_gap between 20 and 200),  -- 돌탑 사이 최소 간격(px, 10px = 1m)
  is_open boolean not null default true,                                   -- false면 새로 배정하지 않아요
  created_at timestamptz not null default now()
);
alter table public.servers enable row level security;
drop policy if exists "servers read" on public.servers;
create policy "servers read" on public.servers for select using (true);
grant select on table public.servers to anon, authenticated;

insert into public.servers (id, name) values (1, '서버 1') on conflict (id) do nothing;

-- 기존 돌탑은 모두 서버 1
alter table public.stone_towers add column if not exists server_id int not null default 1;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'stone_towers_server_id_fkey') then
    alter table public.stone_towers
      add constraint stone_towers_server_id_fkey foreign key (server_id) references public.servers (id);
  end if;
end $$;

-- 새 돌탑(또는 자리를 옮긴 돌탑)이 다른 돌탑과 너무 가까우면 막아요
--  - 간격은 그 돌탑 서버의 tower_gap (기존 30px → 55px, 새 돌탑부터)
--  - 지금은 모든 서버가 지도 하나를 같이 쓰므로 모든 돌탑과 비교해요.
--    서버별로 지도를 나누면(Could) 같은 서버의 돌탑만 비교하도록 바꿔요.
--  - 두 사람이 동시에 같은 자리에 세우지 못하게 잠금을 잡아요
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
  perform pg_advisory_xact_lock(hashtext('stone_towers_gap'));
  if exists (
    select 1 from stone_towers t
    where t.id <> new.id
      -- 내 돌탑을 다시 올리는 경우는 간격 대신 1인 1탑(23505)으로 걸리게 둬요
      and (new.owner_id is null or t.owner_id is distinct from new.owner_id)
      and (t.x - new.x) * (t.x - new.x) + (t.y - new.y) * (t.y - new.y) < g * g
  ) then
    raise exception 'tower_gap: too close to another tower' using errcode = 'P0001', hint = 'tower_gap';
  end if;
  return new;
end;
$$;

drop trigger if exists stone_towers_gap on public.stone_towers;
create trigger stone_towers_gap
  before insert or update of x, y, server_id on public.stone_towers
  for each row execute function public.check_tower_gap();


-- ---------------------------------------------------------
-- B10. 바뀐 돌탑만 받기
-- ---------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists stone_towers_touch on public.stone_towers;
create trigger stone_towers_touch
  before insert or update on public.stone_towers   -- insert도: 클라이언트가 미래 시각을 넣어 변경분 커서를 망가뜨리지 못하게
  for each row execute function public.touch_updated_at();

create index if not exists stone_towers_updated_at_idx on public.stone_towers (updated_at);

-- 지운 돌탑 기록: 클라이언트가 "마지막으로 받은 뒤 지워진 돌탑"을 알 수 있게 (행은 그대로 DELETE)
create table if not exists public.tower_deletions (
  tower_id bigint primary key,
  server_id int,
  deleted_at timestamptz not null default now()
);
create index if not exists tower_deletions_deleted_at_idx on public.tower_deletions (deleted_at);
alter table public.tower_deletions enable row level security;
drop policy if exists "tower_deletions read" on public.tower_deletions;
create policy "tower_deletions read" on public.tower_deletions for select using (true);
grant select on table public.tower_deletions to anon, authenticated;

create or replace function public.log_tower_deletion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into tower_deletions (tower_id, server_id, deleted_at) values (old.id, old.server_id, now())
  on conflict (tower_id) do update set deleted_at = now(), server_id = excluded.server_id;
  return old;
end;
$$;

drop trigger if exists stone_towers_deleted on public.stone_towers;
create trigger stone_towers_deleted
  after delete on public.stone_towers
  for each row execute function public.log_tower_deletion();


-- ---------------------------------------------------------
-- B2. 방문 집계 + 도달 단계
--  max_stage: 0 입장 · 1 첫 돌 놓기 · 2 게시 버튼 · 3 계정 연결 완료 · 4 게시 완료
--  같은 브라우저가 30분 안에 다시 오면 같은 방문으로 이어 붙여요.
--  사람 수는 브라우저(browser_id) 기준 "추정 방문자"와, 계정이 연결된 사용자 기준
--  "확인된 방문자"로 나눠요. 한 브라우저가 나중에 계정을 연결하면 그 브라우저의 예전
--  익명 방문도 같은 사람으로 셉니다(통계 함수에서 합쳐요).
-- ---------------------------------------------------------
create table if not exists public.visits (
  id bigint generated always as identity primary key,
  browser_id text not null check (char_length(browser_id) between 8 and 64),
  user_id uuid,
  server_id int,
  started_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  max_stage smallint not null default 0 check (max_stage between 0 and 4),
  first_stone_ms int,            -- 입장부터 첫 돌을 놓기까지 걸린 시간
  had_tower boolean not null default false  -- 들어올 때 이미 세운 돌탑이 있던 사람 (퍼널에서 따로 봐요)
);
create index if not exists visits_browser_seen_idx on public.visits (browser_id, last_seen desc);
create index if not exists visits_started_idx on public.visits (started_at);
alter table public.visits enable row level security;
-- 정책 없음: 아래 함수로만 쓰고 읽어요

create or replace function public.log_visit(p_browser text, p_stage int default 0, p_server int default null, p_had boolean default null)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id bigint;
  v_stage smallint := greatest(0, least(4, coalesce(p_stage, 0)));
  v_server int := (select id from servers where id = p_server);
begin
  if p_browser is null or char_length(p_browser) not between 8 and 64 then
    raise exception 'bad browser id';
  end if;
  perform pg_advisory_xact_lock(hashtext('visit:' || p_browser));   -- 탭 두 개가 동시에 처음 불러도 방문 1건
  select id into v_id from visits
    where browser_id = p_browser and last_seen > now() - interval '30 minutes'
    order by last_seen desc limit 1
    for update;
  if v_id is null then
    insert into visits (browser_id, user_id, server_id, max_stage, first_stone_ms, had_tower)
    values (p_browser, auth.uid(), v_server, v_stage, case when v_stage >= 1 then 0 end, coalesce(p_had, false))
    returning id into v_id;
  else
    update visits set
      last_seen = now(),
      user_id = coalesce(auth.uid(), user_id),
      server_id = coalesce(v_server, server_id),
      had_tower = had_tower or coalesce(p_had, false),
      first_stone_ms = case
        when first_stone_ms is null and v_stage >= 1
          then (extract(epoch from (now() - started_at)) * 1000)::int
        else first_stone_ms end,
      max_stage = greatest(max_stage, v_stage)
    where id = v_id;
  end if;
  return v_id;
end;
$$;
revoke all on function public.log_visit(text, int, int, boolean) from public;
grant execute on function public.log_visit(text, int, int, boolean) to anon, authenticated;

-- 공개용: 지금까지의 추정 방문자 수 하나만
create or replace function public.get_visit_count()
returns bigint
language sql
stable
security definer
set search_path = public
as $$
  select count(distinct browser_id) from visits;
$$;
revoke all on function public.get_visit_count() from public;
grant execute on function public.get_visit_count() to anon, authenticated;

-- 관리자용: 방문·단계·동시 접속 통계 (최근 p_days일)
create or replace function public.get_visit_stats(p_days int default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, auth
as $$
declare r jsonb;
begin
  if not is_admin() then
    raise exception 'admin only' using errcode = '42501';
  end if;
  with v as (
    select * from public.visits
    where started_at >= now() - make_interval(days => greatest(1, least(365, coalesce(p_days, 30))))
  ),
  b as (  -- 브라우저마다 연결된 계정(익명이 아닌 사용자)이 있으면 그 계정으로 묶어요
    select vv.browser_id,
           max(case when u.is_anonymous is false then vv.user_id::text end) as confirmed
    from public.visits vv
    left join auth.users u on u.id = vv.user_id
    group by vv.browser_id
  ),
  ev as (  -- 동시 접속 추정: 방문 시작 +1, 마지막 신호 2분 뒤 -1 (클라이언트가 2분마다 신호)
    select started_at as t, 1 as d from v
    union all
    select last_seen + interval '2 minutes', -1 from v
  )
  select jsonb_build_object(
    'days', p_days,
    'visits', (select count(*) from v),
    'estimated_visitors', (select count(distinct coalesce(b.confirmed, v.browser_id)) from v join b using (browser_id)),
    'confirmed_visitors', (select count(distinct b.confirmed) from v join b using (browser_id) where b.confirmed is not null),
    'stages', (select jsonb_agg(jsonb_build_object('stage', s, 'visits', (select count(*) from v where max_stage >= s)) order by s)
               from generate_series(0, 4) s),
    -- 퍼널(RQ4): 들어올 때 돌탑이 없던 방문만
    'funnel_new', (select jsonb_agg(jsonb_build_object('stage', s, 'visits', (select count(*) from v where not had_tower and max_stage >= s)) order by s)
                   from generate_series(0, 4) s),
    'first_stone_median_s', (select round((percentile_cont(0.5) within group (order by first_stone_ms) / 1000.0)::numeric, 1)
                             from v where first_stone_ms is not null),
    'peak_concurrent', coalesce((select max(c) from (select sum(d) over (order by t, d) as c from ev) x), 0),
    'daily', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'visits', n, 'browsers', nb) order by day)
                       from (select (started_at at time zone 'Asia/Seoul')::date as day, count(*) as n, count(distinct browser_id) as nb
                             from v group by 1) d), '[]'::jsonb),
    'by_server', coalesce((select jsonb_agg(jsonb_build_object('server', server_id, 'visits', n) order by server_id)
                           from (select server_id, count(*) as n from v group by 1) s), '[]'::jsonb)
  ) into r;
  return r;
end;
$$;
revoke all on function public.get_visit_stats(int) from public, anon;
grant execute on function public.get_visit_stats(int) to authenticated;


-- =========================================================
-- [되돌리기] 필요할 때만. 기존 stone_towers 행은 그대로 남아요.
-- =========================================================
-- drop trigger if exists stone_towers_gap on public.stone_towers;
-- drop trigger if exists stone_towers_touch on public.stone_towers;
-- drop trigger if exists stone_towers_deleted on public.stone_towers;
-- drop function if exists public.check_tower_gap(), public.touch_updated_at(), public.log_tower_deletion();
-- drop function if exists public.log_visit(text, int, int, boolean), public.get_visit_count(), public.get_visit_stats(int);
-- drop table if exists public.visits, public.tower_deletions;
-- alter table public.stone_towers drop constraint if exists stone_towers_server_id_fkey;
-- alter table public.stone_towers drop column if exists server_id;
-- drop table if exists public.servers;
-- (관리자 잠금을 풀려면 supabase/campus_layout.sql을 다시 실행)
