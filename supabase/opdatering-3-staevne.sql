-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 3: stævner for holdledere
--  Kør hele filen i Supabase → SQL Editor → New query → Run.
--  Kan køres igen uden at miste data.
-- ═══════════════════════════════════════════════════════════════════

alter table medlemmer add column if not exists holdleder boolean not null default false;

create or replace function er_holdleder() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select admin or holdleder from medlemmer where email = min_email()), false) $$;

-- Et stævne (hentes fra Holdsport, når aktivitetens navn indeholder "stævne").
create table if not exists staevner (
  id               bigserial primary key,
  aktivitet_id     bigint unique references aktiviteter(id) on delete set null,
  navn             text not null,
  start            timestamptz,
  slut             timestamptz,
  sted             text not null default '',
  info             text not null default '',
  forsinkelse_min  int not null default 0,
  opdateret        timestamptz not null default now()
);

-- Holdets svømmere til stævnet (fra Holdsports deltagerliste, eller tilføjet i appen).
create table if not exists staevne_svoemmere (
  id            bigserial primary key,
  staevne_id    bigint not null references staevner(id) on delete cascade,
  navn          text not null,
  holdsport_id  bigint,
  status        smallint,           -- 1 tilmeldt, 2 frameldt, null ukendt
  unique (staevne_id, navn)
);

-- Et løb for én svømmer: løbsnummer, disciplin, heat, bane og starttid.
create table if not exists staevne_loeb (
  id            bigserial primary key,
  staevne_id    bigint not null references staevner(id) on delete cascade,
  svoemmer_id   bigint not null references staevne_svoemmere(id) on delete cascade,
  loeb_nr       int,
  disciplin     text not null default '',
  heat          int,
  bane          int,
  starttid      timestamptz,
  tilmeldt_tid  text not null default '',
  opdateret     timestamptz not null default now(),
  unique (svoemmer_id, loeb_nr)
);

-- Tjekliste før løbet. Én række pr. punkt, der er krydset af.
create table if not exists staevne_tjek (
  loeb_id  bigint not null references staevne_loeb(id) on delete cascade,
  punkt    text not null check (punkt in ('mad','tis','opvarmning','udstyr','skammel')),
  af       text not null,
  tid      timestamptz not null default now(),
  primary key (loeb_id, punkt)
);

alter table staevner          enable row level security;
alter table staevne_svoemmere enable row level security;
alter table staevne_loeb      enable row level security;
alter table staevne_tjek      enable row level security;

do $$ declare t text; begin
  foreach t in array array['staevner','staevne_svoemmere','staevne_loeb','staevne_tjek'] loop
    execute format('drop policy if exists laes on %I', t);
    execute format('create policy laes on %I for select to authenticated using (er_medlem())', t);
  end loop;
end $$;

revoke all on staevner, staevne_svoemmere, staevne_loeb, staevne_tjek from anon;
revoke insert, update, delete on staevner, staevne_svoemmere, staevne_loeb, staevne_tjek from authenticated;
grant select on staevner, staevne_svoemmere, staevne_loeb, staevne_tjek to authenticated;
grant all on staevner, staevne_svoemmere, staevne_loeb, staevne_tjek to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ── Handlinger for holdledere ───────────────────────────────────

create or replace function tjek_punkt(p_loeb bigint, p_punkt text, p_til boolean) returns void
language plpgsql security definer set search_path = public as $$
declare n text;
begin
  if not er_holdleder() then raise exception 'Kun holdledere kan krydse af'; end if;
  select navn into n from medlemmer where email = min_email();
  if p_til then
    insert into staevne_tjek (loeb_id, punkt, af) values (p_loeb, p_punkt, n)
    on conflict (loeb_id, punkt) do update set af = excluded.af, tid = now();
  else
    delete from staevne_tjek where loeb_id = p_loeb and punkt = p_punkt;
  end if;
end $$;

create or replace function saet_forsinkelse(p_staevne bigint, p_min int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not er_holdleder() then raise exception 'Kun holdledere'; end if;
  update staevner set forsinkelse_min = greatest(-60, least(180, p_min)), opdateret = now() where id = p_staevne;
end $$;

-- Gem en række løb på én gang (fra PDF eller indtastet). p_loeb er en liste af
-- {svoemmer_id, loeb_nr, disciplin, heat, bane, starttid, tilmeldt_tid}.
create or replace function gem_loeb(p_staevne bigint, p_loeb jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare x jsonb; n int := 0;
begin
  if not er_holdleder() then raise exception 'Kun holdledere'; end if;
  for x in select * from jsonb_array_elements(p_loeb) loop
    insert into staevne_loeb (staevne_id, svoemmer_id, loeb_nr, disciplin, heat, bane, starttid, tilmeldt_tid)
    values (p_staevne, (x->>'svoemmer_id')::bigint, nullif(x->>'loeb_nr','')::int, coalesce(x->>'disciplin',''),
            nullif(x->>'heat','')::int, nullif(x->>'bane','')::int, nullif(x->>'starttid','')::timestamptz,
            coalesce(x->>'tilmeldt_tid',''))
    on conflict (svoemmer_id, loeb_nr) do update set disciplin = excluded.disciplin, heat = excluded.heat,
      bane = excluded.bane, starttid = excluded.starttid, tilmeldt_tid = excluded.tilmeldt_tid, opdateret = now();
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function slet_loeb(p_loeb bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not er_holdleder() then raise exception 'Kun holdledere'; end if;
  delete from staevne_loeb where id = p_loeb;
end $$;

create or replace function tilfoej_svoemmer(p_staevne bigint, p_navn text) returns staevne_svoemmere
language plpgsql security definer set search_path = public as $$
declare r staevne_svoemmere;
begin
  if not er_holdleder() then raise exception 'Kun holdledere'; end if;
  insert into staevne_svoemmere (staevne_id, navn, status) values (p_staevne, trim(p_navn), 1)
  on conflict (staevne_id, navn) do update set status = 1 returning * into r;
  return r;
end $$;

create or replace function opret_staevne(p_navn text, p_start timestamptz, p_sted text) returns staevner
language plpgsql security definer set search_path = public as $$
declare r staevner;
begin
  if not er_holdleder() then raise exception 'Kun holdledere'; end if;
  insert into staevner (navn, start, sted) values (trim(p_navn), p_start, coalesce(p_sted,'')) returning * into r;
  return r;
end $$;

-- Admin gør en forælder til holdleder (eller fjerner det).
create or replace function saet_holdleder(p_email text, p_til boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not er_admin() then raise exception 'Kun admin'; end if;
  update medlemmer set holdleder = p_til where email = lower(p_email);
end $$;

revoke execute on function er_holdleder, tjek_punkt, saet_forsinkelse, gem_loeb, slet_loeb,
  tilfoej_svoemmer, opret_staevne, saet_holdleder from anon, public;
grant execute on function er_holdleder, tjek_punkt, saet_forsinkelse, gem_loeb, slet_loeb,
  tilfoej_svoemmer, opret_staevne, saet_holdleder to authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table staevne_tjek; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table staevne_loeb; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table staevner; exception when duplicate_object then null; end;
  end if;
end $$;

-- Johan (admin) er også holdleder.
update medlemmer set holdleder = true where admin;
