-- Friends and status for Conjunct. Run once in a new project; anonymous sign-ins must be on.
create table public.people (
  id uuid primary key references auth.users(id) on delete cascade,
  handle text not null unique check (handle ~ '^[a-z0-9_.-]{3,24}$'),
  name text not null default '' check (char_length(name) <= 60),
  avatar text check (avatar is null or (avatar ~ '^data:image/(png|jpeg|webp);base64,' and char_length(avatar) <= 40000)),
  created_at timestamptz not null default now()
);
create table public.friendships (
  a uuid not null references public.people(id) on delete cascade,
  b uuid not null references public.people(id) on delete cascade,
  asked_by uuid not null,
  accepted boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (a, b),
  check (a < b),
  check (asked_by = a or asked_by = b)
);
create index friendships_b on public.friendships (b);
create table public.blocks (
  by_id uuid not null references public.people(id) on delete cascade,
  who uuid not null references public.people(id) on delete cascade,
  primary key (by_id, who)
);
create index blocks_who on public.blocks (who);
create table public.statuses (
  id uuid primary key references public.people(id) on delete cascade,
  mood text not null default 'online' check (mood in ('online', 'idle', 'busy')),
  note text not null default '' check (char_length(note) <= 80),
  kind text check (kind in ('chat', 'code')),
  ai text check (char_length(ai) <= 60),
  project text check (char_length(project) <= 60),
  since timestamptz not null default now(),
  seen_at timestamptz not null default now()
);

alter table public.people enable row level security;
alter table public.friendships enable row level security;
alter table public.blocks enable row level security;
alter table public.statuses enable row level security;

-- A person reads and writes only their own rows. Everything about others goes through the functions below.
create policy own_person_read on public.people for select to authenticated using (id = (select auth.uid()));
create policy own_person_add on public.people for insert to authenticated with check (id = (select auth.uid()));
create policy own_person_change on public.people for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy own_person_delete on public.people for delete to authenticated using (id = (select auth.uid()));
create policy own_friendships_read on public.friendships for select to authenticated using ((select auth.uid()) in (a, b));
create policy own_blocks_read on public.blocks for select to authenticated using (by_id = (select auth.uid()));
create policy own_status_read on public.statuses for select to authenticated using (id = (select auth.uid()));
create policy own_status_add on public.statuses for insert to authenticated with check (id = (select auth.uid()));
create policy own_status_change on public.statuses for update to authenticated using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy own_status_delete on public.statuses for delete to authenticated using (id = (select auth.uid()));
revoke all on public.people, public.friendships, public.blocks, public.statuses from anon, authenticated;
grant select, insert, update, delete on public.people, public.statuses to authenticated;
grant select on public.friendships, public.blocks to authenticated;

-- Friends with their status, and open requests. A status is only given for accepted friends who were seen in the last two minutes.
create function public.friends_list() returns table (id uuid, handle text, name text, avatar text, state text, online boolean, mood text, note text, kind text, ai text, project text, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.id, p.handle, p.name, p.avatar,
    case when f.accepted then 'friend' when f.asked_by = auth.uid() then 'asked' else 'asks' end,
    coalesce(f.accepted and s.id is not null, false), s.mood, s.note, s.kind, s.ai, s.project, s.since
  from public.friendships f
  join public.people p on p.id = case when f.a = auth.uid() then f.b else f.a end
  left join public.statuses s on s.id = p.id and f.accepted and s.seen_at > now() - interval '2 minutes'
  where auth.uid() in (f.a, f.b)
  order by 6 desc, lower(p.name), p.handle
$$;

-- Asks someone by their exact username. The answer is the same whether they do not exist or have blocked the asker.
create function public.friend_ask(to_handle text) returns text
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); other uuid; f public.friendships;
begin
  if me is null or not exists (select 1 from public.people where people.id = me) then return 'no_profile'; end if;
  select p.id into other from public.people p where p.handle = lower(trim(leading '@' from trim(to_handle)));
  if other = me then return 'self'; end if;
  if other is null or exists (select 1 from public.blocks where by_id = other and who = me) then return 'not_found'; end if;
  delete from public.blocks where by_id = me and who = other;
  select * into f from public.friendships where friendships.a = least(me, other) and friendships.b = greatest(me, other);
  if found then
    if f.accepted then return 'already'; end if;
    if f.asked_by = me then return 'asked'; end if;
    update public.friendships set accepted = true where friendships.a = f.a and friendships.b = f.b;
    return 'friend';
  end if;
  if (select count(*) from public.friendships where asked_by = me and not accepted) >= 30 then return 'too_many'; end if;
  insert into public.friendships (a, b, asked_by) values (least(me, other), greatest(me, other), me) on conflict do nothing;
  return 'asked';
end $$;

create function public.friend_accept(other uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  update public.friendships set accepted = true where a = least(auth.uid(), other) and b = greatest(auth.uid(), other) and asked_by = other;
  return found;
end $$;

-- Ends a friendship, takes back a request or declines one; with block the other can not ask again.
create function public.friend_remove(other uuid, block boolean default false) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or other = auth.uid() then return; end if;
  delete from public.friendships where a = least(auth.uid(), other) and b = greatest(auth.uid(), other);
  if block then insert into public.blocks (by_id, who) values (auth.uid(), other) on conflict do nothing; end if;
end $$;

revoke execute on function public.friends_list(), public.friend_ask(text), public.friend_accept(uuid), public.friend_remove(uuid, boolean) from public, anon;
grant execute on function public.friends_list(), public.friend_ask(text), public.friend_accept(uuid), public.friend_remove(uuid, boolean) to authenticated;
