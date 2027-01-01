-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 11: Push-beskeder til sponsorer og sponsorlogo på beviset
--  Sponsorer kan slå beskeder til på den delte sponsorside (uden login).
--  De får besked ved nye opslag, nye resultater, nye mål og nåede mål.
--  Kør i Supabase → SQL Editor → ny fane → Run. Kræver opdatering 7 og 8. Kan køres igen.
-- ═══════════════════════════════════════════════════════════════════

create table if not exists sponsor_push (
  endpoint   text primary key,
  familie_id smallint not null references familier(id) on delete cascade,
  p256dh     text not null,
  auth       text not null,
  oprettet   timestamptz not null default now()
);
alter table sponsor_push enable row level security;      -- ingen kan læse den direkte
revoke all on sponsor_push from anon, authenticated;
grant all on sponsor_push to service_role;

create table if not exists sponsor_nyt (
  id         bigserial primary key,
  familie_id smallint not null references familier(id) on delete cascade,
  tekst      text not null,
  pushet     boolean not null default false,
  oprettet   timestamptz not null default now()
);
alter table sponsor_nyt enable row level security;
revoke all on sponsor_nyt from anon, authenticated;
grant all on sponsor_nyt to service_role;
grant usage, select on all sequences in schema public to service_role;

-- Tilmelding fra den delte side. Virker kun med et gyldigt link til en delt side.
create or replace function gem_sponsor_push(p_token text, p_endpoint text, p_p256dh text, p_auth text) returns boolean
language plpgsql security definer set search_path = public as $$
declare fam smallint;
begin
  select familie_id into fam from sponsor_sider where token = p_token and aktiv and length(p_token) >= 20;
  if fam is null then return false; end if;
  insert into sponsor_push (endpoint, familie_id, p256dh, auth) values (p_endpoint, fam, p_p256dh, p_auth)
  on conflict (endpoint) do update set familie_id = excluded.familie_id, p256dh = excluded.p256dh, auth = excluded.auth;
  return true;
end $$;
create or replace function slet_sponsor_push(p_endpoint text) returns void
language sql security definer set search_path = public as $$ delete from sponsor_push where endpoint = p_endpoint $$;
grant execute on function gem_sponsor_push(text, text, text, text), slet_sponsor_push(text) to anon, authenticated;

-- Nyt på siden → en besked til sponsorerne (kun når siden er delt).
create or replace function sponsor_nyt_fra() returns trigger
language plpgsql security definer set search_path = public as $$
declare navn text; t text;
begin
  if not exists (select 1 from sponsor_sider where familie_id = new.familie_id and aktiv) then return new; end if;
  select split_part(barn, ' ', 1) into navn from familier where id = new.familie_id;
  if tg_table_name = 'sponsor_opslag' then
    t := 'Nyt fra ' || navn || coalesce(': ' || nullif(case when length(new.tekst) > 90 then left(new.tekst, 87) || '…' else new.tekst end, ''), ' – se billedet');
  elsif tg_table_name = 'sponsor_resultater' then
    t := navn || ' har et nyt resultat: ' || new.disciplin || coalesce(' på ' || nullif(new.tid, ''), '') || coalesce(', nr. ' || nullif(new.placering, ''), '') || coalesce(' (' || nullif(new.staevne, '') || ')', '');
  elsif tg_table_name = 'sponsor_maal' and tg_op = 'INSERT' then
    t := navn || ' har sat et nyt mål: ' || new.tekst;
  elsif tg_table_name = 'sponsor_maal' and tg_op = 'UPDATE' and new.naaet and not old.naaet then
    t := navn || ' har nået et mål: ' || new.tekst || ' 🎉';
  else
    return new;
  end if;
  insert into sponsor_nyt (familie_id, tekst) values (new.familie_id, t);
  delete from sponsor_nyt where oprettet < now() - interval '60 days';
  return new;
end $$;
drop trigger if exists sponsor_nyt_opslag on sponsor_opslag;
create trigger sponsor_nyt_opslag after insert on sponsor_opslag for each row execute function sponsor_nyt_fra();
drop trigger if exists sponsor_nyt_res on sponsor_resultater;
create trigger sponsor_nyt_res after insert on sponsor_resultater for each row execute function sponsor_nyt_fra();
drop trigger if exists sponsor_nyt_maal on sponsor_maal;
create trigger sponsor_nyt_maal after insert or update on sponsor_maal for each row execute function sponsor_nyt_fra();

-- Send via Edge Function "push".
create or replace function send_sponsor_push() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    perform net.http_post(
      url := 'https://xozuralslcmwxqgzagvz.supabase.co/functions/v1/push',
      body := jsonb_build_object('sponsor_nyt', new.id),
      headers := '{"Content-Type": "application/json"}'::jsonb);
  exception when others then null;
  end;
  return new;
end $$;
drop trigger if exists sponsor_nyt_push on sponsor_nyt;
create trigger sponsor_nyt_push after insert on sponsor_nyt for each row execute function send_sponsor_push();

-- ── Sponsorens logo på sponsorbeviset ───────────────────────────────
alter table sponsorer add column if not exists logo text not null default '';

create or replace function sponsor_bevis(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'sponsor', sp.navn,
    'logo', sp.logo,
    'aar', extract(year from now() at time zone 'Europe/Copenhagen')::int,
    'aar_som_stoette', greatest(1, extract(year from now() at time zone 'Europe/Copenhagen')::int - sp.siden_aar + 1),
    'siden_aar', sp.siden_aar,
    'navn', coalesce(nullif(s.fulde_navn, ''), f.barn),
    'fornavn', split_part(coalesce(nullif(s.fulde_navn, ''), f.barn), ' ', 1),
    'alder', case when s.foedselsdato is not null then date_part('year', age(current_date, s.foedselsdato))::int end,
    'klub', s.klub,
    'disciplin', s.yndlingsdisciplin,
    'tekst', s.bevis_tekst,
    'billede', s.bevis_billede)
  from sponsorer sp
  join familier f on f.id = sp.familie_id
  left join sponsor_sider s on s.familie_id = sp.familie_id
  where sp.token = p_token and length(p_token) >= 20 $$;
grant execute on function sponsor_bevis(text) to anon, authenticated;
