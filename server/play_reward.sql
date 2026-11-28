-- hlomc 启动器：游戏时长奖励（每玩满 10 分钟，给绑定的 DV 卡加 1 MB）
-- 计时完全在服务器端：启动器每分钟调用一次 play_tick，服务器按两次心跳的真实间隔累计，
-- 间隔太短的心跳不计时（防刷），断开超过 2 分钟视为重新开始。
create table if not exists public.play_sessions(
  owner uuid primary key references auth.users on delete cascade,
  card text references public.cards(number) on delete set null,
  last_beat timestamptz,
  pending_sec int not null default 0,
  total_sec bigint not null default 0,
  earned_mb bigint not null default 0,
  updated_at timestamptz not null default now());

alter table public.play_sessions enable row level security;
drop policy if exists own_play on public.play_sessions;
create policy own_play on public.play_sessions for select to authenticated using (owner = auth.uid());
grant select on public.play_sessions to authenticated;

create or replace function public.play_tick(p_card text)
returns json language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid(); c public.cards; s public.play_sessions;
  gap numeric; awarded int := 0; mb bigint := 1048576; started boolean := false;
begin
  if uid is null then raise exception '请先登录'; end if;
  select * into c from cards where number = p_card;
  if not found or c.owner <> uid then raise exception '不是你的卡'; end if;

  insert into play_sessions(owner, card) values (uid, p_card) on conflict (owner) do nothing;
  select * into s from play_sessions where owner = uid for update;

  gap := extract(epoch from (now() - coalesce(s.last_beat, now() - interval '1 day')));
  if s.last_beat is null or gap > 120 then
    -- 新的一轮（或断线超过 2 分钟）：只记起点
    started := true;
    update play_sessions set last_beat = now(), card = p_card, updated_at = now() where owner = uid;
  elsif gap < 50 then
    -- 心跳太密：不计时，也不更新起点
    null;
  else
    s.pending_sec := s.pending_sec + least(gap, 90)::int;
    while s.pending_sec >= 600 loop
      s.pending_sec := s.pending_sec - 600;
      awarded := awarded + 1;
    end loop;
    update play_sessions set last_beat = now(), card = p_card, pending_sec = s.pending_sec,
      total_sec = total_sec + least(gap, 90)::int, earned_mb = earned_mb + awarded, updated_at = now()
      where owner = uid;
    if awarded > 0 then
      update cards set balance = balance + awarded * mb where number = p_card;
      insert into card_history(card, owner, descr, amount)
        values (p_card, uid, 'hlomc 游戏时长奖励 · ' || (awarded * 10) || ' 分钟', awarded * mb);
    end if;
  end if;

  select * into s from play_sessions where owner = uid;
  select * into c from cards where number = p_card;
  return json_build_object('awarded_mb', awarded, 'pending_sec', s.pending_sec, 'total_sec', s.total_sec,
    'earned_mb', s.earned_mb, 'balance', c.balance, 'started', started);
end $$;

revoke all on function public.play_tick(text) from public, anon;
grant execute on function public.play_tick(text) to authenticated;
