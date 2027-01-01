-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 10: Kalender
--  Alle med login kan se kalenderen (træning, stævner, camps og andet).
--  Kørsler vises kun for dem med kørselsadgang.
--  Hver forælder får et personligt link, så kalenderen kan abonneres på
--  i Google Kalender, Outlook og iPhone (via Edge Function "kalender").
--  Kør i Supabase → SQL Editor → ny fane → Run. Kan køres igen.
-- ═══════════════════════════════════════════════════════════════════

alter table medlemmer add column if not exists kalender_token text;
update medlemmer set kalender_token = replace(gen_random_uuid()::text, '-', '') where kalender_token is null;
alter table medlemmer alter column kalender_token set default replace(gen_random_uuid()::text, '-', '');
create unique index if not exists medlemmer_kalender_token on medlemmer (kalender_token);

-- Kalenderen for én forælder. Bruges af appen (via kalender) og af abonnementet (via Edge Function).
create or replace function kalender_for(p_email text, p_fra timestamptz, p_til timestamptz)
returns table (id text, navn text, start timestamptz, slut timestamptz, sted text, aflyst boolean, type text, koersel text, min_tur boolean)
language sql stable security definer set search_path = public as $$
  with m as (select * from medlemmer where email = p_email),
  k as (select exists (select 1 from m where admin or adgang_koersel) as ja, (select familie_id from m) as fam)
  select 'a' || a.id, a.navn, a.start, a.slut, coalesce(a.sted, ''), a.aflyst,
    case when exists (select 1 from staevner st where st.aktivitet_id = a.id) or a.navn ~* '(stævne|mesterskab|cup)' then 'staevne'
         when exists (select 1 from camps c where c.aktivitet_id = a.id) or a.navn ~* '(camp|lejr)' then 'camp'
         when a.navn ~* 'træning' then 'traening' else 'andet' end,
    case when (select ja from k) then (
      select string_agg(case t.retning when 'ud' then 'Ud: ' when 'hjem' then 'Hjem: ' else '' end
               || case when t.status = 'tildelt' then coalesce(f.barn || 's familie', '?') else 'Ledig' end, ', ' order by t.retning)
        from ture t left join familier f on f.id = t.familie_id where t.aktivitet_id = a.id) end,
    coalesce((select ja from k) and exists (select 1 from ture t where t.aktivitet_id = a.id and t.status = 'tildelt' and t.familie_id = (select fam from k)), false)
  from aktiviteter a
  where exists (select 1 from m) and a.start >= p_fra and a.start < p_til
  union all
  select 'c' || c.id, c.navn, c.start, coalesce(c.slut, c.start), c.sted, false, 'camp', null, false
  from camps c where exists (select 1 from m) and c.aktivitet_id is null and c.start >= p_fra and c.start < p_til
  union all
  select 's' || s.id, s.navn, s.start, coalesce(s.slut, s.start), s.sted, false, 'staevne', null, false
  from staevner s where exists (select 1 from m) and s.aktivitet_id is null and s.start >= p_fra and s.start < p_til
  order by 3 $$;
revoke all on function kalender_for(text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function kalender_for(text, timestamptz, timestamptz) to service_role;

-- Appens egen visning.
create or replace function kalender(p_fra timestamptz, p_til timestamptz)
returns table (id text, navn text, start timestamptz, slut timestamptz, sted text, aflyst boolean, type text, koersel text, min_tur boolean)
language sql stable security definer set search_path = public as $$
  select * from kalender_for(min_email(), p_fra, p_til) $$;
grant execute on function kalender(timestamptz, timestamptz) to authenticated;

-- Eget abonnementslink, og et nyt hvis det gamle er delt ved en fejl.
create or replace function mit_kalender_token() returns text
language sql stable security definer set search_path = public as $$
  select kalender_token from medlemmer where email = min_email() $$;
create or replace function nyt_kalender_token() returns text
language sql security definer set search_path = public as $$
  update medlemmer set kalender_token = replace(gen_random_uuid()::text, '-', '') where email = min_email() returning kalender_token $$;
grant execute on function mit_kalender_token, nyt_kalender_token to authenticated;
