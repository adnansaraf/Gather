begin;
create schema if not exists gather_private;
create table if not exists gather_private.members (
 user_id uuid primary key references auth.users(id) on delete cascade
);
revoke all on gather_private.members from public, anon, authenticated;
create or replace function public.gather_member() returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from gather_private.members where user_id=auth.uid());
$$;
revoke all on function public.gather_member() from public,anon;
grant execute on function public.gather_member() to authenticated;

create table if not exists public.households (
 id uuid primary key,
 name text not null check(length(trim(name)) between 1 and 120),
 count integer not null check(count between 1 and 999),
 phone text not null check(length(phone)<=120),
 area text not null check(length(area)<=120),
 status integer not null check(status between 0 and 2),
 version integer not null default 1 check(version>0),
 created_at timestamptz not null default now()
);
alter table public.households enable row level security;
revoke all on public.households from public,anon,authenticated;
grant select,insert,update,delete on public.households to authenticated;
drop policy if exists family on public.households;
create policy family on public.households for all to authenticated
 using ((select public.gather_member())) with check ((select public.gather_member()));

create or replace function public.gather_import(items jsonb) returns integer
language plpgsql security invoker set search_path='' as $$
declare n integer;
begin
 if not public.gather_member() then raise exception 'Member access required'; end if;
 lock table public.households in share row exclusive mode;
 if exists(select 1 from public.households) then raise exception 'List must be empty'; end if;
 insert into public.households(id,name,count,phone,area,status)
 select id,name,count,phone,area,status from jsonb_to_recordset(items)
 as x(id uuid,name text,count integer,phone text,area text,status integer);
 get diagnostics n=row_count;
 return n;
end;
$$;
revoke all on function public.gather_import(jsonb) from public,anon;
grant execute on function public.gather_import(jsonb) to authenticated;
commit;

-- After creating each family account, run the next statement separately
-- without the leading comment marks and with the actual user UUID.
-- insert into gather_private.members(user_id) values ('USER-UUID-HERE') on conflict do nothing;
