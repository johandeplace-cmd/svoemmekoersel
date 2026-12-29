-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 7: Push-beskeder på telefonen
--  Kør i Supabase → SQL Editor → ny fane → Run. Kan køres igen.
--  Kræver opdatering 6. Selve afsendelsen sker i Edge Function "push".
-- ═══════════════════════════════════════════════════════════════════

-- Hvilken slags notifikation det er, og om den er sendt som push.
alter table notifikationer add column if not exists type text not null default 'tur_taget';
alter table notifikationer add column if not exists pushet boolean not null default false;
update notifikationer set pushet = true where not pushet and oprettet < now() - interval '1 minute';

-- Hver forælders valg af push-beskeder.
alter table medlemmer add column if not exists push_typer text[] not null
  default array['tur_taget','tur_ledig','besked','frameldt'];

-- Telefoner (og browsere), der har slået push til. Én række pr. enhed.
create table if not exists push_abonnementer (
  endpoint   text primary key,
  email      text not null references medlemmer(email) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  enhed      text not null default '',
  oprettet   timestamptz not null default now()
);
alter table push_abonnementer enable row level security;
drop policy if exists laes on push_abonnementer;
create policy laes on push_abonnementer for select to authenticated using (email = min_email());
grant select on push_abonnementer to authenticated;
grant all on push_abonnementer to service_role;

-- Nøglerne til push. Laves af Edge Function første gang. Ingen andre kan læse dem.
create table if not exists push_noegle (
  id          int primary key check (id = 1),
  public_key  text not null,
  private_key text not null
);
alter table push_noegle enable row level security;
revoke all on push_noegle from anon, authenticated;
grant all on push_noegle to service_role;

create or replace function gem_push(p_endpoint text, p_p256dh text, p_auth text, p_enhed text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if min_email() is null or not exists (select 1 from medlemmer where email = min_email()) then raise exception 'Ikke logget ind'; end if;
  insert into push_abonnementer (endpoint, email, p256dh, auth, enhed) values (p_endpoint, min_email(), p_p256dh, p_auth, coalesce(p_enhed, ''))
  on conflict (endpoint) do update set email = excluded.email, p256dh = excluded.p256dh, auth = excluded.auth, enhed = excluded.enhed;
end $$;

create or replace function slet_push(p_endpoint text) returns void
language sql security definer set search_path = public as $$
  delete from push_abonnementer where endpoint = p_endpoint and email = min_email() $$;

create or replace function saet_push_typer(p_typer text[]) returns void
language sql security definer set search_path = public as $$
  update medlemmer set push_typer = coalesce(p_typer, '{}') where email = min_email() $$;

grant execute on function gem_push, slet_push, saet_push_typer to authenticated;

-- ── Tekster ──────────────────────────────────────────────────────────
create or replace function aktivitet_tekst(p_aid bigint) returns text
language sql stable security definer set search_path = public as $$
  select lower(navn) || ' ' || (array['mandag','tirsdag','onsdag','torsdag','fredag','lørdag','søndag'])[extract(isodow from start at time zone 'Europe/Copenhagen')::int]
         || ' ' || to_char(start at time zone 'Europe/Copenhagen', 'FMDD/FMMM "kl." HH24:MI')
    from aktiviteter where id = p_aid $$;

-- Familier med kørselsadgang, undtagen én.
create or replace function koersel_familier(p_undtagen smallint) returns setof smallint
language sql stable security definer set search_path = public as $$
  select f.id from familier f
   where f.id is distinct from p_undtagen
     and exists (select 1 from medlemmer m where m.familie_id = f.id and m.adgang_koersel) $$;

-- ── Ture: taget eller blevet ledig ───────────────────────────────────
create or replace function tur_taget_notifikation() returns trigger
language plpgsql security definer set search_path = public as $$
declare hvem text; hvad text;
begin
  hvad := case new.retning when 'ud' then 'udturen' when 'hjem' then 'hjemturen' else 'turen' end || ' til ' || aktivitet_tekst(new.aktivitet_id);
  if new.status = 'tildelt' and old.status in ('aaben','udbudt') then
    select barn || 's familie' into hvem from familier where id = new.familie_id;
    insert into notifikationer (familie_id, aktivitet_id, type, tekst)
    select f, new.aktivitet_id, 'tur_taget',
           case when f = old.udbudt_af then hvem || ' har taget ' || hvad || ', som I udbød.' else hvem || ' kører ' || hvad || '.' end
      from koersel_familier(new.familie_id) f;
  elsif new.status = 'udbudt' and old.status = 'tildelt' then
    select barn || 's familie' into hvem from familier where id = new.udbudt_af;
    insert into notifikationer (familie_id, aktivitet_id, type, tekst)
    select f, new.aktivitet_id, 'tur_ledig', hvem || ' har udbudt ' || hvad || '. Den er ledig.'
      from koersel_familier(new.udbudt_af) f;
  end if;
  delete from notifikationer where oprettet < now() - interval '60 days';
  return new;
end $$;

-- ── Nye beskeder i trådene ───────────────────────────────────────────
create or replace function besked_notifikation() returns trigger
language plpgsql security definer set search_path = public as $$
declare fam smallint;
begin
  if new.email = 'system' then return new; end if;
  select familie_id into fam from medlemmer where email = new.email;
  insert into notifikationer (familie_id, aktivitet_id, type, tekst)
  select f, new.aktivitet_id, 'besked',
         new.navn || ' skrev om ' || aktivitet_tekst(new.aktivitet_id) || ': ' ||
         case when length(new.tekst) > 90 then left(new.tekst, 87) || '…' else new.tekst end
    from koersel_familier(fam) f;
  return new;
end $$;
drop trigger if exists besked_ny on beskeder;
create trigger besked_ny after insert on beskeder for each row execute function besked_notifikation();

-- ── Et barn melder fra til en tur, som en anden familie kører ─────────
create or replace function frameldt_notifikation() returns trigger
language plpgsql security definer set search_path = public as $$
declare foer text; nu text; barn text;
begin
  nu := coalesce(new.koersel, case new.holdsport_status when 1 then 'med' when 2 then 'ikke_med' end);
  foer := case when tg_op = 'INSERT' then null else coalesce(old.koersel, case old.holdsport_status when 1 then 'med' when 2 then 'ikke_med' end) end;
  if nu is distinct from 'ikke_med' or foer = 'ikke_med' then return new; end if;
  if not exists (select 1 from aktiviteter where id = new.aktivitet_id and start > now() and not aflyst) then return new; end if;
  select f.barn into barn from familier f where f.id = new.familie_id;
  insert into notifikationer (familie_id, aktivitet_id, type, tekst)
  select distinct t.familie_id, new.aktivitet_id, 'frameldt', barn || ' er meldt fra til ' || aktivitet_tekst(new.aktivitet_id) || ', som I kører.'
    from ture t where t.aktivitet_id = new.aktivitet_id and t.status = 'tildelt'
     and t.familie_id is distinct from new.familie_id;
  return new;
end $$;
drop trigger if exists deltagelse_frameldt on deltagelse;
create trigger deltagelse_frameldt after insert or update on deltagelse for each row execute function frameldt_notifikation();

-- ── Send push, når der kommer en notifikation ────────────────────────
-- pg_net kalder Edge Function "push". Fejler det, påvirker det ikke resten.
do $$ begin
  begin create extension if not exists pg_net; exception when others then raise notice 'pg_net findes ikke her: %', sqlerrm; end;
end $$;

create or replace function send_push() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform net.http_post(
      url := 'https://xozuralslcmwxqgzagvz.supabase.co/functions/v1/push',
      body := jsonb_build_object('id', new.id),
      headers := '{"Content-Type": "application/json"}'::jsonb);
  exception when others then null;
  end;
  return new;
end $$;
drop trigger if exists notifikation_push on notifikationer;
create trigger notifikation_push after insert on notifikationer for each row execute function send_push();

grant usage, select on all sequences in schema public to authenticated, service_role;
