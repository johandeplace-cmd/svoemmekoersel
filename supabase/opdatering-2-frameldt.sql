-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 2: når et barn er meldt fra, udbydes familiens tur
--  Kør hele filen i Supabase → SQL Editor → New query → Run.
--  Kan køres igen uden at miste data.
-- ═══════════════════════════════════════════════════════════════════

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

-- Ryd op i ture der allerede ligger hos en familie med frameldt barn.
update deltagelse set holdsport_status = holdsport_status
 where (aktivitet_id, familie_id) in (
   select t.aktivitet_id, t.familie_id from ture t join aktiviteter a on a.id = t.aktivitet_id
    where t.status = 'tildelt' and a.start >= now() and skal_med(t.aktivitet_id, t.familie_id) = 'ikke_med');
