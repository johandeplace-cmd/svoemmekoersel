-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 9: Sponsorbevis
--  Hver sponsor får sit eget link til et bevis, der kan udskrives:
--  barnets navn, alder, klub, billede, tekst, yndlingsdisciplin,
--  årstal og hvor mange år sponsoren har været fast støtte.
--  Kør i Supabase → SQL Editor → ny fane → Run. Kræver opdatering 8. Kan køres igen.
-- ═══════════════════════════════════════════════════════════════════

-- Oplysninger til beviset. Skrives én gang pr. barn.
alter table sponsor_sider add column if not exists fulde_navn text not null default '';
alter table sponsor_sider add column if not exists foedselsdato date;          -- kun alderen vises
alter table sponsor_sider add column if not exists klub text not null default '';
alter table sponsor_sider add column if not exists yndlingsdisciplin text not null default '';
alter table sponsor_sider add column if not exists bevis_tekst text not null default '';
alter table sponsor_sider add column if not exists bevis_billede text not null default '';

-- Pr. sponsor: eget link og første år som støtte.
alter table sponsorer add column if not exists siden_aar int not null default extract(year from now())::int;
alter table sponsorer add column if not exists token text;
update sponsorer set token = replace(gen_random_uuid()::text, '-', '') where token is null;
alter table sponsorer alter column token set default replace(gen_random_uuid()::text, '-', '');
alter table sponsorer alter column token set not null;
create unique index if not exists sponsorer_token on sponsorer (token);

-- Beviset. Kan læses uden login, men kun med sponsorens eget link.
-- Viser aldrig beløb, kontakt, note eller andre sponsorer.
create or replace function sponsor_bevis(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'sponsor', sp.navn,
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

-- Nyt link til én sponsor (det gamle holder op med at virke).
create or replace function nyt_bevis_link(p_id bigint) returns void
language sql security definer set search_path = public as $$
  update sponsorer set token = replace(gen_random_uuid()::text, '-', '') where id = p_id and familie_id = min_familie() $$;
grant execute on function nyt_bevis_link(bigint) to authenticated;
