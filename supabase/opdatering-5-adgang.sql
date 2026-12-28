-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 5: adgang pr. forælder
--  Kørsel (plan og ture), Stævne, Holdleder (afkrydsning ved stævner) og Camp.
--  En person kan nu tilføjes uden barn, fx en hjælper der kun skal bruge Camp.
--  Kør hele filen i Supabase → SQL Editor → New query → Run. Kræver opdatering 3 og 4.
-- ═══════════════════════════════════════════════════════════════════

alter table medlemmer add column if not exists adgang_koersel boolean not null default true;
alter table medlemmer add column if not exists adgang_staevne boolean not null default true;
alter table medlemmer add column if not exists adgang_camp    boolean not null default false;
alter table medlemmer alter column familie_id drop not null;

-- Holdledere, der allerede findes, beholder adgangen til Camp.
update medlemmer set adgang_camp = true where holdleder and not adgang_camp;

-- Er logget ind som en tilføjet person (uanset adgang).
create or replace function er_bruger() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from medlemmer where email = min_email()) $$;

-- Har adgang til kørslen. (Navnet er_medlem bruges af alle regler for kørsel.)
create or replace function er_medlem() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from medlemmer where email = min_email() and (admin or adgang_koersel)) $$;

create or replace function har_staevne() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from medlemmer where email = min_email() and (admin or adgang_staevne)) $$;

create or replace function har_camp() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from medlemmer where email = min_email() and (admin or adgang_camp)) $$;

-- Holdleder ved stævner kræver også adgang til Stævne.
create or replace function er_holdleder() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select admin or (holdleder and adgang_staevne) from medlemmer where email = min_email()), false) $$;

-- Alle kan se deres egen række (så appen ved, hvem de er).
drop policy if exists laes on medlemmer;
create policy laes on medlemmer for select to authenticated using (email = min_email() or er_medlem() or er_admin());

-- Stævner: kun med adgang til Stævne.
do $$ declare t text; begin
  foreach t in array array['staevner','staevne_svoemmere','staevne_loeb','staevne_tjek'] loop
    execute format('drop policy if exists laes on %I', t);
    execute format('create policy laes on %I for select to authenticated using (har_staevne())', t);
  end loop;
end $$;

-- Camp: kun med adgang til Camp.
do $$ declare t text; begin
  foreach t in array array['camps','camp_boern','camp_program','camp_taelling','camp_tjek','camp_pakkeliste','camp_pakket'] loop
    execute format('drop policy if exists holdleder on %I', t);
    execute format('create policy holdleder on %I for all to authenticated using (har_camp()) with check (har_camp())', t);
  end loop;
end $$;

-- Admin: tilføj eller ret en person med adgange. p_familie kan være tom.
drop function if exists gem_medlem(text, int, text, boolean);
create or replace function gem_medlem(p_email text, p_familie int, p_navn text, p_admin boolean default false,
  p_koersel boolean default true, p_staevne boolean default true, p_holdleder boolean default false, p_camp boolean default false)
returns medlemmer
language plpgsql security definer set search_path = public as $$
declare r medlemmer;
begin
  if not er_admin() then raise exception 'Kun admin'; end if;
  insert into medlemmer (email, familie_id, navn, admin, adgang_koersel, adgang_staevne, holdleder, adgang_camp)
  values (lower(trim(p_email)), p_familie, trim(p_navn), p_admin, p_koersel, p_staevne, p_holdleder, p_camp)
  on conflict (email) do update set familie_id = excluded.familie_id, navn = excluded.navn, admin = excluded.admin,
    adgang_koersel = excluded.adgang_koersel, adgang_staevne = excluded.adgang_staevne,
    holdleder = excluded.holdleder, adgang_camp = excluded.adgang_camp
  returning * into r;
  return r;
end $$;

-- Admin: slå én adgang til eller fra.
create or replace function saet_adgang(p_email text, p_hvad text, p_til boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not er_admin() then raise exception 'Kun admin'; end if;
  if p_hvad = 'koersel' then update medlemmer set adgang_koersel = p_til where email = lower(p_email);
  elsif p_hvad = 'staevne' then update medlemmer set adgang_staevne = p_til where email = lower(p_email);
  elsif p_hvad = 'holdleder' then update medlemmer set holdleder = p_til where email = lower(p_email);
  elsif p_hvad = 'camp' then update medlemmer set adgang_camp = p_til where email = lower(p_email);
  else raise exception 'Ukendt adgang'; end if;
end $$;

revoke execute on function er_bruger, har_staevne, har_camp, gem_medlem, saet_adgang from anon, public;
grant execute on function er_bruger, har_staevne, har_camp, gem_medlem, saet_adgang to authenticated;
