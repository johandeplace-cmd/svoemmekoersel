-- ═══════════════════════════════════════════════════════════════════
--  Opdatering 12: Likes
--  1) Forældre kan like hinandens beskeder i kørselstrådene.
--  2) Sponsorer kan like opslag, resultater og mål på den delte sponsorside
--     (anonymt, ét like pr. telefon).
--  Kør i Supabase → SQL Editor → ny fane → Run. Kræver opdatering 8. Kan køres igen.
-- ═══════════════════════════════════════════════════════════════════

-- ── 1) Likes på beskeder ─────────────────────────────────────────────
create table if not exists besked_likes (
  besked_id bigint not null references beskeder(id) on delete cascade,
  email     text not null,
  navn      text not null default '',
  oprettet  timestamptz not null default now(),
  primary key (besked_id, email)
);
alter table besked_likes enable row level security;
drop policy if exists laes on besked_likes;
create policy laes on besked_likes for select to authenticated using (er_medlem());
grant select on besked_likes to authenticated;
grant all on besked_likes to service_role;

-- Slå et like til eller fra. Man kan ikke like sin egen besked eller systemets.
create or replace function like_besked(p_besked bigint) returns boolean
language plpgsql security definer set search_path = public as $$
declare b beskeder; m medlemmer;
begin
  if not er_medlem() then raise exception 'Ingen adgang'; end if;
  select * into b from beskeder where id = p_besked;
  if b.id is null then raise exception 'Beskeden findes ikke'; end if;
  if b.email = min_email() or b.email = 'system' then raise exception 'Du kan kun like andres beskeder'; end if;
  select * into m from medlemmer where email = min_email();
  if exists (select 1 from besked_likes where besked_id = p_besked and email = min_email()) then
    delete from besked_likes where besked_id = p_besked and email = min_email();
    return false;
  end if;
  insert into besked_likes (besked_id, email, navn) values (p_besked, min_email(), coalesce(m.navn, ''));
  return true;
end $$;
grant execute on function like_besked(bigint) to authenticated;

-- ── 2) Likes fra sponsorer ───────────────────────────────────────────
create table if not exists sponsor_likes (
  familie_id smallint not null references familier(id) on delete cascade,
  emne       text not null check (emne in ('opslag','resultat','maal')),
  emne_id    bigint not null,
  enhed      text not null,              -- tilfældig nøgle gemt på sponsorens telefon
  oprettet   timestamptz not null default now(),
  primary key (emne, emne_id, enhed)
);
alter table sponsor_likes enable row level security;
drop policy if exists laes on sponsor_likes;
create policy laes on sponsor_likes for select to authenticated using (familie_id = min_familie());
grant select on sponsor_likes to authenticated;
grant all on sponsor_likes to service_role;

create or replace function like_sponsor(p_token text, p_emne text, p_id bigint, p_enhed text) returns int
language plpgsql security definer set search_path = public as $$
declare fam smallint; findes boolean;
begin
  select familie_id into fam from sponsor_sider where token = p_token and aktiv and length(p_token) >= 20;
  if fam is null or length(coalesce(p_enhed, '')) < 16 then return null; end if;
  findes := case p_emne
    when 'opslag'   then exists (select 1 from sponsor_opslag where id = p_id and familie_id = fam)
    when 'resultat' then exists (select 1 from sponsor_resultater where id = p_id and familie_id = fam)
    when 'maal'     then exists (select 1 from sponsor_maal where id = p_id and familie_id = fam)
    else false end;
  if not findes then return null; end if;
  if exists (select 1 from sponsor_likes where emne = p_emne and emne_id = p_id and enhed = p_enhed) then
    delete from sponsor_likes where emne = p_emne and emne_id = p_id and enhed = p_enhed;
  else
    insert into sponsor_likes (familie_id, emne, emne_id, enhed) values (fam, p_emne, p_id, p_enhed);
  end if;
  return (select count(*) from sponsor_likes where emne = p_emne and emne_id = p_id);
end $$;
grant execute on function like_sponsor(text, text, bigint, text) to anon, authenticated;

-- Den delte side får id og antal likes med, så sponsorerne kan like.
create or replace function sponsor_side(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when s.familie_id is null then null else jsonb_build_object(
    'barn', split_part(f.barn, ' ', 1),
    'overskrift', s.overskrift,
    'intro', s.intro,
    'maal', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'tekst', m.tekst, 'naaet', m.naaet,
        'likes', (select count(*) from sponsor_likes l where l.emne = 'maal' and l.emne_id = m.id)) order by m.naaet, m.id)
      from sponsor_maal m where m.familie_id = s.familie_id), '[]'),
    'resultater', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'dato', r.dato, 'staevne', r.staevne, 'disciplin', r.disciplin, 'tid', r.tid, 'placering', r.placering, 'note', r.note,
        'likes', (select count(*) from sponsor_likes l where l.emne = 'resultat' and l.emne_id = r.id)) order by r.dato desc, r.id desc)
      from sponsor_resultater r where r.familie_id = s.familie_id), '[]'),
    'opslag', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'dato', o.dato, 'tekst', o.tekst, 'billede', o.billede,
        'likes', (select count(*) from sponsor_likes l where l.emne = 'opslag' and l.emne_id = o.id)) order by o.dato desc, o.id desc)
      from (select * from sponsor_opslag where familie_id = s.familie_id order by dato desc, id desc limit 30) o), '[]'),
    'kommende', coalesce((select jsonb_agg(jsonb_build_object('navn', a.navn, 'start', a.start, 'sted', a.sted) order by a.start)
        from aktiviteter a
       where a.start > now() and not a.aflyst
         and exists (select 1 from staevner st where st.aktivitet_id = a.id)
         and exists (select 1 from deltagelse d where d.aktivitet_id = a.id and d.familie_id = s.familie_id
                       and coalesce(d.koersel, case d.holdsport_status when 1 then 'med' when 2 then 'ikke_med' end) = 'med')), '[]')
  ) end
  from (select 1) x
  left join sponsor_sider s on s.token = p_token and s.aktiv and length(p_token) >= 20
  left join familier f on f.id = s.familie_id $$;
grant execute on function sponsor_side(text) to anon, authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table besked_likes; exception when duplicate_object then null; end;
  end if;
end $$;
