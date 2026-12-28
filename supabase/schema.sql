-- ═══════════════════════════════════════════════════════════════════
--  Svømmekørsel – database til Supabase
--  Kør hele filen én gang i Supabase: SQL Editor → New query → Run.
--  Kan køres igen uden at miste data.
-- ═══════════════════════════════════════════════════════════════════

-- ── Tabeller ──────────────────────────────────────────────────────────

-- En familie = ét barn på holdet og dets forældre.
create table if not exists familier (
  id               smallint primary key,
  barn             text not null,                 -- fornavn som vises i appen
  foraeldre        text not null default '',      -- fx "Mor og Far"
  holdsport_navn   text not null,                 -- barnets navn som i Holdsport (fornavn er nok)
  holdsport_id     bigint,                        -- udfyldes af synkroniseringen
  fast_dag         smallint check (fast_dag between 0 and 6)  -- 0 = mandag … 6 = søndag, null = ingen fast dag
);

-- Forældre der må logge ind. Login sker med et link på mail.
create table if not exists medlemmer (
  email      text primary key check (email = lower(email)),
  familie_id smallint not null references familier(id) on delete cascade,
  navn       text not null,
  admin      boolean not null default false,
  inviteret  timestamptz,
  holdleder  boolean not null default false
);

-- Aktiviteter hentet fra Holdsport.
create table if not exists aktiviteter (
  id          bigint primary key,                 -- Holdsports id
  navn        text not null,
  start       timestamptz not null,
  slut        timestamptz not null,
  sted        text not null default '',
  kommentar   text not null default '',
  fast        boolean not null default false,     -- almindelig træning (ellers ekstra aktivitet)
  aflyst      boolean not null default false,
  opdateret   timestamptz not null default now()
);
create index if not exists aktiviteter_start on aktiviteter(start);

-- Ture: én tur "begge" veje, eller delt i "ud" og "hjem".
create table if not exists ture (
  id            bigserial primary key,
  aktivitet_id  bigint not null references aktiviteter(id) on delete cascade,
  retning       text not null check (retning in ('begge','ud','hjem')),
  familie_id    smallint references familier(id),
  status        text not null check (status in ('tildelt','udbudt','aaben')),
  udbudt_af     smallint references familier(id),
  hentes_kl     time,          -- forventet afhentning i området
  klar_kl       time,          -- børnene står klar
  note          text not null default '',
  opdateret     timestamptz not null default now(),
  unique (aktivitet_id, retning),
  check ((status = 'tildelt') = (familie_id is not null))
);

-- Deltagelse pr. barn: status fra Holdsport + forældrenes eget valg til kørslen.
create table if not exists deltagelse (
  aktivitet_id     bigint not null references aktiviteter(id) on delete cascade,
  familie_id       smallint not null references familier(id) on delete cascade,
  holdsport_status smallint,          -- 1 tilmeldt, 2 frameldt, andet/null = ukendt
  koersel          text check (koersel in ('med','ikke_med')),  -- null = følger Holdsport
  opdateret        timestamptz not null default now(),
  primary key (aktivitet_id, familie_id)
);

-- Beskedtråd pr. aktivitet.
create table if not exists beskeder (
  id            bigserial primary key,
  aktivitet_id  bigint not null references aktiviteter(id) on delete cascade,
  email         text not null,
  navn          text not null,
  tekst         text not null check (length(tekst) between 1 and 2000),
  oprettet      timestamptz not null default now()
);
create index if not exists beskeder_akt on beskeder(aktivitet_id, oprettet);

-- ── Hjælpefunktioner ─────────────────────────────────────────────────

create or replace function min_email() returns text
language sql stable as $$ select lower(coalesce(auth.jwt() ->> 'email', '')) $$;

create or replace function er_medlem() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from medlemmer where email = min_email()) $$;

create or replace function er_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select admin from medlemmer where email = min_email()), false) $$;

create or replace function min_familie() returns smallint
language sql stable security definer set search_path = public as $$
  select familie_id from medlemmer where email = min_email() $$;

-- ── Adgang (Row Level Security) ─────────────────────────────────────
-- Kun medlemmer kan læse. Ændringer sker gennem funktionerne nedenfor.

alter table familier    enable row level security;
alter table medlemmer   enable row level security;
alter table aktiviteter enable row level security;
alter table ture        enable row level security;
alter table deltagelse  enable row level security;
alter table beskeder    enable row level security;

do $$ declare t text; begin
  foreach t in array array['familier','medlemmer','aktiviteter','ture','deltagelse','beskeder'] loop
    execute format('drop policy if exists laes on %I', t);
    execute format('create policy laes on %I for select to authenticated using (er_medlem())', t);
  end loop;
end $$;

drop policy if exists skriv on beskeder;
create policy skriv on beskeder for insert to authenticated
  with check (er_medlem() and email = min_email());
drop policy if exists slet on beskeder;
create policy slet on beskeder for delete to authenticated
  using (email = min_email() or er_admin());

revoke all on familier, medlemmer, aktiviteter, ture, deltagelse, beskeder from anon;
revoke insert, update, delete on familier, medlemmer, aktiviteter, ture, deltagelse from authenticated;
grant select on familier, medlemmer, aktiviteter, ture, deltagelse, beskeder to authenticated;
grant insert, delete on beskeder to authenticated;
grant usage on sequence beskeder_id_seq to authenticated;
-- Synkroniseringen fra GitHub bruger service_role-nøglen.
grant all on familier, medlemmer, aktiviteter, ture, deltagelse, beskeder to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ── Handlinger ──────────────────────────────────────────────────────

-- Tag en ledig eller udbudt tur. Først til mølle.
create or replace function tag_tur(p_tur bigint) returns ture
language plpgsql security definer set search_path = public as $$
declare r ture;
begin
  if not er_medlem() then raise exception 'Ikke logget ind som forælder'; end if;
  update ture set familie_id = min_familie(), status = 'tildelt', udbudt_af = null,
                  hentes_kl = null, klar_kl = null, note = '', opdateret = now()
   where id = p_tur and status in ('aaben','udbudt')
  returning * into r;
  if r.id is null then raise exception 'Turen er allerede taget'; end if;
  return r;
end $$;

-- Meld fra og udbyd sin tur.
create or replace function udbyd_tur(p_tur bigint) returns ture
language plpgsql security definer set search_path = public as $$
declare r ture;
begin
  update ture set udbudt_af = familie_id, familie_id = null, status = 'udbudt',
                  hentes_kl = null, klar_kl = null, note = '', opdateret = now()
   where id = p_tur and status = 'tildelt' and (familie_id = min_familie() or er_admin())
  returning * into r;
  if r.id is null then raise exception 'Du kan kun udbyde din egen tur'; end if;
  return r;
end $$;

-- Tildel en tur til en bestemt familie, fx efter en aftale i tråden.
-- Må bruges af admin, af den der har turen, og af alle når turen er ledig.
create or replace function tildel_tur(p_tur bigint, p_familie int) returns ture
language plpgsql security definer set search_path = public as $$
declare r ture;
begin
  if not er_medlem() then raise exception 'Ikke logget ind som forælder'; end if;
  update ture set familie_id = p_familie, status = 'tildelt', udbudt_af = null,
                  hentes_kl = null, klar_kl = null, note = '', opdateret = now()
   where id = p_tur
     and (er_admin() or status in ('aaben','udbudt') or familie_id = min_familie())
  returning * into r;
  if r.id is null then raise exception 'Du kan ikke ændre den tur'; end if;
  return r;
end $$;

-- Del "begge veje" op i ud og hjem. Begge beholdes af samme familie,
-- og p_udbyd ('ud' eller 'hjem') kan straks udbydes.
create or replace function del_tur(p_aktivitet bigint, p_udbyd text default null) returns setof ture
language plpgsql security definer set search_path = public as $$
declare b ture;
begin
  select * into b from ture where aktivitet_id = p_aktivitet and retning = 'begge' for update;
  if b.id is null then raise exception 'Turen er allerede delt'; end if;
  if not (er_admin() or b.familie_id = min_familie() or (b.status <> 'tildelt' and er_medlem())) then
    raise exception 'Du kan ikke dele den tur';
  end if;
  delete from ture where id = b.id;
  insert into ture (aktivitet_id, retning, familie_id, status, udbudt_af, hentes_kl, klar_kl, note)
  values (p_aktivitet, 'ud',   b.familie_id, b.status, b.udbudt_af, b.hentes_kl, b.klar_kl, b.note),
         (p_aktivitet, 'hjem', b.familie_id, b.status, b.udbudt_af, null, null, '');
  if p_udbyd in ('ud','hjem') and b.status = 'tildelt' then
    update ture set udbudt_af = familie_id, familie_id = null, status = 'udbudt'
     where aktivitet_id = p_aktivitet and retning = p_udbyd;
  end if;
  return query select * from ture where aktivitet_id = p_aktivitet order by retning desc;
end $$;

-- Saml ud og hjem igen, når samme familie har begge.
create or replace function saml_tur(p_aktivitet bigint) returns ture
language plpgsql security definer set search_path = public as $$
declare u ture; h ture; r ture;
begin
  select * into u from ture where aktivitet_id = p_aktivitet and retning = 'ud';
  select * into h from ture where aktivitet_id = p_aktivitet and retning = 'hjem';
  if u.id is null or h.id is null then raise exception 'Turen er ikke delt'; end if;
  if u.status <> h.status or u.familie_id is distinct from h.familie_id then
    raise exception 'Ud og hjem skal have samme status for at blive samlet';
  end if;
  if not (er_admin() or u.familie_id = min_familie() or (u.status <> 'tildelt' and er_medlem())) then
    raise exception 'Du kan ikke samle den tur';
  end if;
  delete from ture where aktivitet_id = p_aktivitet;
  insert into ture (aktivitet_id, retning, familie_id, status, udbudt_af, hentes_kl, klar_kl, note)
  values (p_aktivitet, 'begge', u.familie_id, u.status, u.udbudt_af, u.hentes_kl, u.klar_kl, u.note)
  returning * into r;
  return r;
end $$;

-- Chaufførens note: hvornår der hentes i området, og hvornår børnene skal stå klar.
create or replace function saet_note(p_tur bigint, p_hentes time, p_klar time, p_note text) returns ture
language plpgsql security definer set search_path = public as $$
declare r ture;
begin
  update ture set hentes_kl = p_hentes, klar_kl = p_klar, note = left(coalesce(p_note, ''), 500), opdateret = now()
   where id = p_tur and status = 'tildelt' and (familie_id = min_familie() or er_admin())
  returning * into r;
  if r.id is null then raise exception 'Kun den der kører, kan skrive noten'; end if;
  return r;
end $$;

-- Tilmeld/frameld sit eget barn til kørslen (null = følg Holdsport).
create or replace function saet_koersel(p_aktivitet bigint, p_valg text) returns deltagelse
language plpgsql security definer set search_path = public as $$
declare r deltagelse; f smallint := min_familie();
begin
  if f is null then raise exception 'Ikke logget ind som forælder'; end if;
  if p_valg is not null and p_valg not in ('med','ikke_med') then raise exception 'Ugyldigt valg'; end if;
  insert into deltagelse (aktivitet_id, familie_id, koersel) values (p_aktivitet, f, p_valg)
  on conflict (aktivitet_id, familie_id) do update set koersel = excluded.koersel, opdateret = now()
  returning * into r;
  return r;
end $$;

-- Admin: tilføj eller fjern forældre.
create or replace function gem_medlem(p_email text, p_familie int, p_navn text, p_admin boolean default false) returns medlemmer
language plpgsql security definer set search_path = public as $$
declare r medlemmer;
begin
  if not er_admin() then raise exception 'Kun admin'; end if;
  insert into medlemmer (email, familie_id, navn, admin) values (lower(trim(p_email)), p_familie, trim(p_navn), p_admin)
  on conflict (email) do update set familie_id = excluded.familie_id, navn = excluded.navn, admin = excluded.admin
  returning * into r;
  return r;
end $$;

create or replace function fjern_medlem(p_email text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not er_admin() then raise exception 'Kun admin'; end if;
  if lower(p_email) = min_email() then raise exception 'Du kan ikke fjerne dig selv'; end if;
  delete from medlemmer where email = lower(p_email);
end $$;

revoke execute on all functions in schema public from anon, public;
grant execute on function tag_tur, udbyd_tur, tildel_tur, del_tur, saml_tur, saet_note,
  saet_koersel, gem_medlem, fjern_medlem, er_medlem, er_admin, min_familie, min_email to authenticated;

-- ── Invitationer (admin) ─────────────────────────────────────────
alter table medlemmer add column if not exists inviteret timestamptz;

-- Admin markerer, at der er sendt en invitation.
create or replace function marker_inviteret(p_email text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not er_admin() then raise exception 'Kun admin'; end if;
  update medlemmer set inviteret = now() where email = lower(trim(p_email));
end $$;

-- Admin ser for hver forælder: hvornår der sidst er sendt en login-mail,
-- og hvornår de sidst har været logget ind.
create or replace function medlem_status()
returns table (email text, navn text, familie_id smallint, admin boolean,
               inviteret timestamptz, mail_sendt timestamptz, sidst_inde timestamptz)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not er_admin() then raise exception 'Kun admin'; end if;
  return query
    select m.email, m.navn, m.familie_id, m.admin, m.inviteret,
           greatest(u.confirmation_sent_at, u.recovery_sent_at),
           u.last_sign_in_at
      from medlemmer m
      left join auth.users u on lower(u.email) = m.email
     order by m.familie_id, m.navn;
end $$;

-- Admin ser, hvem der har prøvet at logge ind uden at være tilføjet.
create or replace function adgangsanmodninger()
returns table (email text, foerste timestamptz, seneste timestamptz)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not er_admin() then raise exception 'Kun admin'; end if;
  return query
    select lower(u.email)::text, u.created_at,
           greatest(u.created_at, u.confirmation_sent_at, u.recovery_sent_at, u.last_sign_in_at)
      from auth.users u
     where u.email is not null
       and not exists (select 1 from medlemmer m where m.email = lower(u.email))
     order by 3 desc;
end $$;

revoke execute on function marker_inviteret, medlem_status, adgangsanmodninger from anon, public;
grant execute on function marker_inviteret, medlem_status, adgangsanmodninger to authenticated;

-- ── Frameldte børn ────────────────────────────────────────────────
alter table ture add column if not exists auto_udbudt boolean not null default false;

-- Barnets status til kørslen: forældrenes eget valg, ellers Holdsport.
create or replace function skal_med(p_aktivitet bigint, p_familie int) returns text
language sql stable security definer set search_path = public as $$
  select case
    when d.koersel is not null then d.koersel
    when d.holdsport_status = 1 then 'med'
    when d.holdsport_status = 2 then 'ikke_med'
  end
  from deltagelse d where d.aktivitet_id = p_aktivitet and d.familie_id = p_familie $$;

-- Kaldes hver gang en deltagelse ændres (fra appen eller Holdsport).
create or replace function deltagelse_aendret() returns trigger
language plpgsql security definer set search_path = public as $$
declare st text := skal_med(new.aktivitet_id, new.familie_id); t ture; barn text;
begin
  select f.barn into barn from familier f where f.id = new.familie_id;
  if st = 'ikke_med' then
    for t in select * from ture where aktivitet_id = new.aktivitet_id and familie_id = new.familie_id and status = 'tildelt' loop
      update ture set status = 'udbudt', udbudt_af = familie_id, familie_id = null, auto_udbudt = true,
                      hentes_kl = null, klar_kl = null, note = '', opdateret = now()
       where id = t.id;
      insert into beskeder (aktivitet_id, email, navn, tekst)
      values (new.aktivitet_id, 'system', 'Svømmekørsel',
              barn || ' er meldt fra, så ' || case t.retning when 'begge' then 'turen' when 'ud' then 'udturen' else 'hjemturen' end
              || ' er udbudt. Den første der trykker Tag turen, får den.');
    end loop;
  elsif st = 'med' then
    for t in select * from ture where aktivitet_id = new.aktivitet_id and udbudt_af = new.familie_id and status = 'udbudt' and auto_udbudt loop
      update ture set status = 'tildelt', familie_id = udbudt_af, udbudt_af = null, auto_udbudt = false, opdateret = now()
       where id = t.id;
      insert into beskeder (aktivitet_id, email, navn, tekst)
      values (new.aktivitet_id, 'system', 'Svømmekørsel',
              barn || ' er meldt til igen, så ' || case t.retning when 'begge' then 'turen' when 'ud' then 'udturen' else 'hjemturen' end
              || ' går tilbage til ' || barn || 's familie.');
    end loop;
  end if;
  return new;
end $$;

drop trigger if exists deltagelse_aendret on deltagelse;
create trigger deltagelse_aendret after insert or update of koersel, holdsport_status on deltagelse
  for each row execute function deltagelse_aendret();

-- En tur der tages eller tildeles, er ikke længere automatisk udbudt.
create or replace function ture_nulstil_auto() returns trigger
language plpgsql as $$
begin
  if new.status = 'tildelt' and new.familie_id is distinct from old.udbudt_af then new.auto_udbudt := false; end if;
  if new.status <> 'udbudt' then new.auto_udbudt := false; end if;
  return new;
end $$;
drop trigger if exists ture_nulstil_auto on ture;
create trigger ture_nulstil_auto before update on ture for each row execute function ture_nulstil_auto();

-- En familie med et frameldt barn kan ikke tage eller få tildelt turen.
create or replace function tag_tur(p_tur bigint) returns ture
language plpgsql security definer set search_path = public as $$
declare r ture; a bigint;
begin
  if not er_medlem() then raise exception 'Ikke logget ind som forælder'; end if;
  select aktivitet_id into a from ture where id = p_tur;
  if skal_med(a, min_familie()) = 'ikke_med' then raise exception 'Jeres barn er meldt fra den dag, så I kan ikke tage turen'; end if;
  update ture set familie_id = min_familie(), status = 'tildelt', udbudt_af = null,
                  hentes_kl = null, klar_kl = null, note = '', opdateret = now()
   where id = p_tur and status in ('aaben','udbudt')
  returning * into r;
  if r.id is null then raise exception 'Turen er allerede taget'; end if;
  return r;
end $$;

create or replace function tildel_tur(p_tur bigint, p_familie int) returns ture
language plpgsql security definer set search_path = public as $$
declare r ture; a bigint; b text;
begin
  if not er_medlem() then raise exception 'Ikke logget ind som forælder'; end if;
  select aktivitet_id into a from ture where id = p_tur;
  if skal_med(a, p_familie) = 'ikke_med' then
    select barn into b from familier where id = p_familie;
    raise exception '% er meldt fra den dag, så familien kan ikke få turen', b;
  end if;
  update ture set familie_id = p_familie, status = 'tildelt', udbudt_af = null,
                  hentes_kl = null, klar_kl = null, note = '', opdateret = now()
   where id = p_tur
     and (er_admin() or status in ('aaben','udbudt') or familie_id = min_familie())
  returning * into r;
  if r.id is null then raise exception 'Du kan ikke ændre den tur'; end if;
  return r;
end $$;

revoke execute on function skal_med from anon, public;
grant execute on function skal_med to authenticated;

-- ── Stævner (holdledere) ──────────────────────────────────────────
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

-- ── Camp og løbsprogram ───────────────────────────────────────────
create table if not exists camps (
  id            bigserial primary key,
  aktivitet_id  bigint unique references aktiviteter(id) on delete set null,
  navn          text not null,
  start         timestamptz,
  slut          timestamptz,
  sted          text not null default '',
  info          text not null default '',
  opdateret     timestamptz not null default now()
);

create table if not exists camp_boern (
  id              bigserial primary key,
  camp_id         bigint not null references camps(id) on delete cascade,
  navn            text not null,
  holdsport_id    bigint,
  status          smallint,                   -- 1 tilmeldt, 2 frameldt, null ukendt
  foraelder_navn  text not null default '',
  foraelder_tlf   text not null default '',
  allergier       text not null default '',
  medicin         text not null default '',
  hensyn          text not null default '',
  vaerelse        text not null default '',
  unique (camp_id, navn)
);

create table if not exists camp_program (
  id       bigserial primary key,
  camp_id  bigint not null references camps(id) on delete cascade,
  start    timestamptz not null,
  slut     timestamptz,
  titel    text not null,
  sted     text not null default '',
  note     text not null default ''
);

create table if not exists camp_taelling (
  id        bigserial primary key,
  camp_id   bigint not null references camps(id) on delete cascade,
  navn      text not null,
  oprettet  timestamptz not null default now(),
  af        text not null default ''
);

create table if not exists camp_tjek (
  taelling_id  bigint not null references camp_taelling(id) on delete cascade,
  barn_id      bigint not null references camp_boern(id) on delete cascade,
  af           text not null default '',
  tid          timestamptz not null default now(),
  primary key (taelling_id, barn_id)
);

create table if not exists camp_pakkeliste (
  id        bigserial primary key,
  camp_id   bigint not null references camps(id) on delete cascade,
  tekst     text not null,
  sortering int not null default 0
);

create table if not exists camp_pakket (
  punkt_id  bigint not null references camp_pakkeliste(id) on delete cascade,
  barn_id   bigint not null references camp_boern(id) on delete cascade,
  primary key (punkt_id, barn_id)
);

-- Kun holdledere (og admin) kan se og ændre noget om campen.
do $$ declare t text; begin
  foreach t in array array['camps','camp_boern','camp_program','camp_taelling','camp_tjek','camp_pakkeliste','camp_pakket'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists holdleder on %I', t);
    execute format('create policy holdleder on %I for all to authenticated using (er_holdleder()) with check (er_holdleder())', t);
    execute format('revoke all on %I from anon', t);
    execute format('grant select, insert, update, delete on %I to authenticated', t);
    execute format('grant all on %I to service_role', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to authenticated, service_role;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table camp_tjek; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table camp_pakket; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table camp_taelling; exception when duplicate_object then null; end;
  end if;
end $$;

-- ── Løbsprogram fra stævnets invitation ─────────────────────────
alter table staevner add column if not exists program jsonb not null default '[]';

create or replace function gem_program(p_staevne bigint, p_program jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not er_holdleder() then raise exception 'Kun holdledere'; end if;
  update staevner set program = coalesce(p_program, '[]'), opdateret = now() where id = p_staevne;
  -- Udfyld disciplin på løb, der mangler den.
  update staevne_loeb l set disciplin = p.d
    from (select (x->>'nr')::int nr, x->>'disciplin' d from jsonb_array_elements(p_program) x) p
   where l.staevne_id = p_staevne and l.loeb_nr = p.nr and coalesce(l.disciplin,'') = '';
end $$;
revoke execute on function gem_program from anon, public;
grant execute on function gem_program to authenticated;

-- ── Adgang pr. person ─────────────────────────────────────────────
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

-- ── Live-opdatering i appen ─────────────────────────────────────────
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table ture, deltagelse, beskeder;
    exception when duplicate_object then null; end;
  end if;
end $$;
