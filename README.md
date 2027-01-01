# Svømmekørsel

Fælles kørsel til svømning for en lille gruppe forældre. Holdets aktiviteter og
børnenes til- og frameldinger hentes fra Holdsport. Forældrene logger ind med et
link på mail og kan:

- se hvem der kører, og hvilke børn der skal med
- melde fra og udbyde deres tur, eller tage en ledig tur (først til mølle)
- dele en tur op, så én kører ud og en anden hjem
- skrive hvornår de henter i området, og hvornår børnene skal stå klar
- tilmelde eller framelde deres barn kørslen, hvis Holdsport ikke siger det
- skrive i en tråd ved hver aktivitet

**Stævne-fanen** (holdledere): holdets tilmeldte svømmere hentes fra Holdsport. Heatlisten indlæses som PDF, og appen viser hvem der skal i vandet næst, med en fælles tjekliste pr. løb. Stævnets invitation kan indlæses, så disciplinen udfyldes ud fra løbsnummeret (spist, varmet op, tisset af, hætte og briller, ved skamlen) og mulighed for at rette tiderne, hvis stævnet er forsinket.

Træninger på en familie med fast dag tildeles den familie. Alt andet står som
ledigt, til nogen tager det.

## Sådan hænger det sammen

| Del | Hvor |
|---|---|
| Appen (HTML, CSS, JS) | `docs/`, vist med GitHub Pages |
| Database, login og regler | Supabase, `supabase/schema.sql` |
| Hentning fra Holdsport | GitHub Actions, `scripts/synk.py`, hvert kvarter kl. 5–23 |

Der ligger ingen navne, mails eller planer i repoet. De ligger i databasen bag login.

## Opsætning

### 1. Supabase
1. Opret et gratis projekt på [supabase.com](https://supabase.com) (region: Frankfurt eller Stockholm).
2. **SQL Editor → New query**: indsæt hele `supabase/schema.sql` og tryk **Run**.
3. Ny query: indsæt dine familier (skabelon i `supabase/familier.eksempel.sql`) med din egen mail som admin, og tryk **Run**.
4. **Authentication → URL Configuration**: sæt *Site URL* til appens adresse, fx `https://BRUGER.github.io/svoemmekoersel/`.

### 2. GitHub
1. **Settings → Secrets and variables → Actions**, tilføj:
   - `SUPABASE_URL`: fra Supabase **Project Settings → API**
   - `SUPABASE_SERVICE_KEY`: *service_role*-nøglen samme sted. Den er hemmelig og må kun ligge her.
   - `HOLDSPORT_BRUGER` og `HOLDSPORT_KODE`
2. Skriv projektets URL og *anon*-nøglen i `docs/config.js`. Anon-nøglen er offentlig.
3. **Actions → Hent fra Holdsport → Run workflow**.
4. **Settings → Pages**: *Deploy from a branch*, `main`, mappe `/docs`.

### 3. Forældre
Log ind i appen med din mail, gå til **Forældre** og tilføj de andre med navn, mail og barn.

## Test uden database

Med tomme felter i `docs/config.js` kører appen med eksempeldata, og man kan skifte
mellem forældre øverst for at se det fra deres side.

```bash
python -m http.server -d docs
```

## Camp (kun holdledere)

Én camp ad gangen, hentet fra Holdsport (aktivitet med "camp" eller "lejr" i navnet) eller oprettet i appen.
Tælling af børn (afgang, bus, sengetid), program dag for dag, børneoplysninger (forælder, telefon, allergier,
medicin, hensyn), værelsesfordeling og pakkeliste med tjek af hvert barns taske. Kun holdledere kan se data.

## Sponsorkonto og notifikationer (opdatering 6)

Kør `supabase/opdatering-6-sponsor-notifikationer.sql` i Supabase.

- **Sponsor**: admin taster ind- og udbetalinger pr. barn. Hver familie ser kun sit eget barns saldo.
- **Notifikationer**: når nogen tager en ledig eller udbudt tur, får de andre familier med kørselsadgang en notifikation i appen. Den familie, der udbød turen, får sin egen tekst.

## Push-beskeder (opdatering 7)

1. Kør `supabase/opdatering-7-push.sql` i Supabase.
2. Supabase → Edge Functions → Deploy a new function → Via editor. Navn: `push`. Indsæt `supabase/functions/push/index.ts` og tryk Deploy. Slå "Verify JWT" fra under funktionens indstillinger.
3. Supabase → Authentication → Emails → Magic Link: tilføj `{{ .Token }}` i mailen, så forældrene kan logge ind med en kode i appen på hjemmeskærmen.

Hver forælder slår push til under Indstillinger og vælger, hvilke beskeder de vil have. På iPhone skal appen være lagt på hjemmeskærmen (iOS 16.4 eller nyere). Nøglerne til push laves automatisk første gang og ligger kun i databasen.

Når appen ændres: opdater `VERSION` i `docs/app.js` og `docs/version.json` til samme værdi. Så får alle en "Opdater nu"-knap.

## Sponsorvisning (opdatering 8)

Kør `supabase/opdatering-8-sponsorvisning.sql` i Supabase. Den laver også mappen `sponsor` i Storage til billeder.

- Hver familie har en fane, der hedder Sponsorvisning, om sit eget barn: mål, resultater, opslag med billeder, beviser og medaljer og en sponsorliste.
- Siden kan deles med et link (`side.html?l=...`) uden login, når familien slår deling til. Linket kan skiftes ud.
- Den delte side viser barnets fornavn, mål, kommende stævner, resultater og opslag.
- Sponsorliste og beviser/medaljer er kun synlige for familien selv, heller ikke for admin.

## Sponsorbevis (opdatering 9)

Kør `supabase/opdatering-9-sponsorbevis.sql`. Under Sponsorvisning skriver familien oplysningerne til beviset én gang (navn, fødselsdato, klub, yndlingsdisciplin, tekst og billede). Hver sponsor har sit eget link (`bevis.html?b=...`) til et bevis, der kan udskrives på A4. Beviset viser årstal og antal år som fast støtte, men aldrig beløb eller andre sponsorer.

## Kalender (opdatering 10)

1. Kør `supabase/opdatering-10-kalender.sql`.
2. Opret Edge Function `Kalender` (adressen slutter på /Kalender med stort K) med `supabase/functions/kalender/index.ts` og slå "Verify JWT" fra.

Fanen Kalender kan ses af alle med login, i uge- og månedsvisning med filtre for træning, stævner, camp, andet og egne kørsler. Kørsler vises kun for dem med kørselsadgang. Hver forælder har et personligt abonnementslink til Google Kalender, Outlook og iPhone, og kan også hente en .ics-fil.

## Sponsorer får besked om nyt (opdatering 11)

1. Kør `supabase/opdatering-11-sponsor-push.sql`.
2. Opdater Edge Function `push` med den nye `supabase/functions/push/index.ts`.

På den delte sponsorside kan sponsorer trykke "Få besked om nyt". De får en push-besked ved nye opslag, resultater og mål, og når et mål er nået. På iPhone skal siden lægges på hjemmeskærmen først. Hver sponsor kan også have sit logo på sponsorbeviset (Sponsorvisning → Sponsorer → Tilføj logo).
