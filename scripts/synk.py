#!/usr/bin/env python3
"""Henter aktiviteter og til-/frameldinger fra Holdsport og gemmer dem i Supabase.

  python scripts/synk.py               hent fra Holdsport og opdater databasen
  python scripts/synk.py --vis-hold    list dine Holdsport-hold og deres id
  python scripts/synk.py --demo FIL    brug en JSON-fil i stedet for Holdsport (test)

Miljøvariabler (GitHub → Settings → Secrets and variables → Actions):
  HOLDSPORT_BRUGER, HOLDSPORT_KODE     dit Holdsport-login
  SUPABASE_URL, SUPABASE_SERVICE_KEY   fra Supabase → Project Settings → API

Regler:
  * Alle aktiviteter på holdet kommer med.
  * En træning på en familie med fast dag (fx mandag) tildeles den familie.
  * Alle andre aktiviteter (søndage, ekstra træninger, stævner, fester) står som ledige,
    så forældrene kan tage dem: først til mølle eller efter aftale i tråden.
  * En tur der allerede findes, røres aldrig – heller ikke hvis den er byttet.
  * Børnenes til-/framelding hentes fra Holdsport. Forældrenes eget valg til
    kørslen overskrives ikke.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import yaml

ROD = Path(__file__).resolve().parent.parent
TZ = ZoneInfo("Europe/Copenhagen")
HS = "https://api.holdsport.dk/v1"
DAGE = ["man", "tir", "ons", "tor", "fre", "lør", "søn"]


def miljoe(navn: str) -> str:
    v = os.environ.get(navn, "").strip()
    if not v:
        sys.exit(f"Mangler {navn}. Læg den ind under Settings → Secrets and variables → Actions.")
    return v


# ── Holdsport ────────────────────────────────────────────────────────────────
def hs(sti: str, params: dict | None = None):
    token = base64.b64encode(f"{miljoe('HOLDSPORT_BRUGER')}:{miljoe('HOLDSPORT_KODE')}".encode()).decode()
    url = HS + sti + ("?" + urllib.parse.urlencode(params) if params else "")
    req = urllib.request.Request(url, headers={"Authorization": f"Basic {token}", "Accept": "application/json",
                                               "User-Agent": "svoemmekoersel/2.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit("Holdsport afviste login (401). Tjek HOLDSPORT_BRUGER og HOLDSPORT_KODE." if e.code == 401
                 else f"Holdsport svarede {e.code} på {sti}")


def hent_aktiviteter(hold_id: int, fra: date, til: date) -> list[dict]:
    alle, side = [], 1
    while side <= 20:
        data = hs(f"/teams/{hold_id}/activities", {"date": fra.isoformat(), "page": side, "per_page": 50})
        if not data:
            break
        alle.extend(data)
        sidste = tid(data[-1].get("starttime"))
        if len(data) < 50 or (sidste and sidste.date() > til):
            break
        side += 1
    return alle


# ── Supabase (PostgREST) ─────────────────────────────────────────────────────
class DbFejl(Exception):
    pass


def db(metode: str, sti: str, data=None, prefer: str = ""):
    url = miljoe("SUPABASE_URL").rstrip("/") + "/rest/v1/" + sti
    nøgle = miljoe("SUPABASE_SERVICE_KEY")
    h = {"apikey": nøgle, "Content-Type": "application/json"}
    if not nøgle.startswith("sb_"):          # gammel service_role-nøgle (JWT) skal også i Authorization
        h["Authorization"] = f"Bearer {nøgle}"
    if prefer:
        h["Prefer"] = prefer
    body = json.dumps(data).encode() if data is not None else None
    req = urllib.request.Request(url, data=body, method=metode, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            txt = r.read()
            return json.loads(txt) if txt else None
    except urllib.error.HTTPError as e:
        raise DbFejl(f"Supabase svarede {e.code} på {metode} {sti}: {e.read().decode()[:400]}")


# ── Hjælpere ─────────────────────────────────────────────────────────────────
def tid(v) -> datetime | None:
    if not v:
        return None
    try:
        t = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    except ValueError:
        return None
    return (t if t.tzinfo else t.replace(tzinfo=TZ)).astimezone(TZ)


def dag(v: str) -> int:
    v = str(v).strip().lower()[:3]
    if v not in DAGE:
        sys.exit(f"Ukendt dag {v!r} i config.yml (brug {', '.join(DAGE)})")
    return DAGE.index(v)


def match_barn(fam: dict, brugere: list[dict]) -> dict | None:
    """Finder barnet på aktivitetens deltagerliste: først på Holdsport-id, ellers på navn."""
    if fam.get("holdsport_id"):
        for u in brugere:
            if u.get("user_id") == fam["holdsport_id"]:
                return u
    navn = fam["holdsport_navn"].strip().lower()
    hits = [u for u in brugere if str(u.get("name", "")).strip().lower() == navn] or \
           [u for u in brugere if str(u.get("name", "")).strip().lower().split(" ")[0] == navn.split(" ")[0]]
    if len(hits) > 1:
        match_barn.flere = getattr(match_barn, "flere", 0) + 1
    return hits[0] if len(hits) == 1 else None


# ── Synkronisering ───────────────────────────────────────────────────────────
def synk(akt: list[dict], cfg: dict, idag: date):
    familier = db("GET", "familier?select=*&order=id")
    if not familier:
        sys.exit("Ingen familier i databasen. Kør supabase/familier.sql først.")
    koeredage = {dag(d) for d in cfg.get("koeredage", [])}
    fast_ord = [o.lower() for o in cfg.get("fast_ord", ["træning"])]
    spring = [o.lower() for o in cfg.get("spring_over", [])]

    staevne_ord = [o.lower() for o in cfg.get("staevne_ord", ["stævne"])]
    staevner = []                                       # (aktivitet, deltagerliste)
    camp_ord = [o.lower() for o in cfg.get("camp_ord", ["camp", "lejr"])]
    camps = []
    rækker, deltagelse, ids = [], [], set()
    fundet = {f["id"]: [0, 0, 0] for f in familier}   # fundet, ikke fundet, flere med samme navn
    for a in akt:
        start, slut = tid(a.get("starttime")), tid(a.get("endtime"))
        if not start or start.date() < idag:
            continue
        navn = (a.get("name") or "Aktivitet").strip()
        if any(o in navn.lower() for o in spring):
            continue
        aid = int(a["id"])
        ids.add(aid)
        fast = start.weekday() in koeredage and any(o in navn.lower() for o in fast_ord)
        rækker.append({"id": aid, "navn": navn, "start": start.isoformat(),
                       "slut": (slut or start + timedelta(hours=1)).isoformat(),
                       "sted": a.get("place") or "", "kommentar": (a.get("comment") or "").strip(),
                       "fast": fast, "aflyst": False, "opdateret": datetime.now(TZ).isoformat()})
        brugere = a.get("activities_users") or []
        if any(o in navn.lower() for o in staevne_ord):
            staevner.append((rækker[-1], brugere))
        elif any(o in navn.lower() for o in camp_ord):
            camps.append((rækker[-1], brugere))
        for f in familier:
            u = match_barn(f, brugere)
            if u and not f.get("holdsport_id") and u.get("user_id"):
                db("PATCH", f"familier?id=eq.{f['id']}", {"holdsport_id": u["user_id"]})
                f["holdsport_id"] = u["user_id"]
            status = u.get("status_code") if u else None
            if brugere:
                fundet[f["id"]][0 if u else 1] += 1
            deltagelse.append({"aktivitet_id": aid, "familie_id": f["id"],
                               "holdsport_status": status if status in (1, 2) else None,
                               "opdateret": datetime.now(TZ).isoformat()})

    if rækker:
        db("POST", "aktiviteter?on_conflict=id", rækker, "resolution=merge-duplicates,return=minimal")
        db("POST", "deltagelse?on_conflict=aktivitet_id,familie_id", deltagelse,
           "resolution=merge-duplicates,return=minimal")

    # Stævner og camps er ekstra dele: fejler de (fx før databasen er opdateret), fortsætter resten.
    try:
        synk_staevner(staevner)
    except DbFejl as e:
        print(f"⚠ Stævner blev ikke gemt: {e}")
    try:
        synk_camps(camps)
    except DbFejl as e:
        print(f"⚠ Camps blev ikke gemt: {e}")

    # Nye ture: kun for aktiviteter der ikke har nogen endnu.
    nye_ture(rækker, familier, ids, idag, fundet)


def synk_staevner(staevner):
    # Stævner og deres svømmere (forsinkelse og løb, som holdlederne har sat, røres ikke).
    for r, brugere in staevner:
        st = db("POST", "staevner?on_conflict=aktivitet_id",
                [{"aktivitet_id": r["id"], "navn": r["navn"], "start": r["start"], "slut": r["slut"],
                  "sted": r["sted"], "info": r["kommentar"], "opdateret": r["opdateret"]}],
                "resolution=merge-duplicates,return=representation")[0]
        svømmere = {}
        for u in brugere:
            n = str(u.get("name") or "").strip()
            if n:
                svømmere[n] = {"staevne_id": st["id"], "navn": n, "holdsport_id": u.get("user_id"),
                               "status": u.get("status_code") if u.get("status_code") in (1, 2) else None}
        if svømmere:
            db("POST", "staevne_svoemmere?on_conflict=staevne_id,navn", list(svømmere.values()),
               "resolution=merge-duplicates,return=minimal")
        tilm = sum(1 for x in svømmere.values() if x["status"] == 1)
        print(f"Stævne {r['start'][:10]}: {tilm} tilmeldte af {len(svømmere)} på listen")



def synk_camps(camps):
    # Camps og deres børn (oplysninger, værelser osv. som holdlederne har skrevet, røres ikke).
    for r, brugere in camps:
        # En camp, som holdlederne har oprettet selv samme dag, kobles til Holdsport-aktiviteten i stedet for at lave en ny.
        dag = r["start"][:10]
        egen = db("GET", f"camps?select=id&aktivitet_id=is.null&start=gte.{dag}T00:00:00&start=lte.{dag}T23:59:59&limit=1")
        if egen:
            db("PATCH", f"camps?id=eq.{egen[0]['id']}", {"aktivitet_id": r["id"]}, "return=minimal")
        c = db("POST", "camps?on_conflict=aktivitet_id",
               [{"aktivitet_id": r["id"], "navn": r["navn"], "start": r["start"], "slut": r["slut"],
                 "opdateret": r["opdateret"]} if not egen else
                {"aktivitet_id": r["id"], "start": r["start"], "slut": r["slut"], "opdateret": r["opdateret"]}],
               "resolution=merge-duplicates,return=representation")[0]
        børn = {}
        for u in brugere:
            n = str(u.get("name") or "").strip()
            if n:
                børn[n] = {"camp_id": c["id"], "navn": n, "holdsport_id": u.get("user_id"),
                           "status": u.get("status_code") if u.get("status_code") in (1, 2) else None}
        if børn:
            db("POST", "camp_boern?on_conflict=camp_id,navn", list(børn.values()),
               "resolution=merge-duplicates,return=minimal")
        print(f"Camp {r['start'][:10]}: {sum(1 for x in børn.values() if x['status'] == 1)} tilmeldte")


def nye_ture(rækker, familier, ids, idag, fundet):
    # Nye ture: kun for aktiviteter der ikke har nogen endnu.
    har = {t["aktivitet_id"] for t in db("GET", "ture?select=aktivitet_id&aktivitet_id=in.(" +
                                          ",".join(str(i) for i in ids) + ")")} if ids else set()
    fast_fam = {f["fast_dag"]: f["id"] for f in familier if f.get("fast_dag") is not None}
    nye = []
    for r in rækker:
        if r["id"] in har:
            continue
        wd = tid(r["start"]).weekday()
        fam = fast_fam.get(wd) if r["fast"] else None
        nye.append({"aktivitet_id": r["id"], "retning": "begge", "familie_id": fam,
                    "status": "tildelt" if fam else "aaben"})
    if nye:
        db("POST", "ture", nye, "return=minimal")

    # Fremtidige aktiviteter der er forsvundet fra Holdsport markeres som aflyst.
    fremtid = db("GET", f"aktiviteter?select=id&aflyst=is.false&start=gte.{idag.isoformat()}")
    væk = [str(x["id"]) for x in fremtid if x["id"] not in ids]
    if væk:
        db("PATCH", f"aktiviteter?id=in.({','.join(væk)})", {"aflyst": True}, "return=minimal")

    if getattr(match_barn, "flere", 0):
        print(f"⚠ {match_barn.flere} gange var der flere børn med samme fornavn – skriv det fulde navn i holdsport_navn")
    print(f"Aktiviteter: {len(rækker)} opdateret, {len(nye)} nye ture, {len(væk)} aflyst")
    for fid, (ja, nej, _) in fundet.items():
        if nej:
            print(f"⚠ Familie {fid}: barnet fundet på {ja} af {ja + nej} deltagerlister"
                  f"{' (har Holdsport-id)' if any(f['id'] == fid and f.get('holdsport_id') for f in familier) else ''}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--vis-hold", action="store_true")
    ap.add_argument("--demo", help="JSON-fil med aktiviteter i Holdsports format")
    ap.add_argument("--idag", help="testdato ÅÅÅÅ-MM-DD")
    args = ap.parse_args()

    if args.vis_hold:
        for h in hs("/teams"):
            print(f"{h.get('id'):>10}  {h.get('name')}")
        return

    cfg = yaml.safe_load((ROD / "config.yml").read_text(encoding="utf-8"))
    idag = date.fromisoformat(args.idag) if args.idag else datetime.now(TZ).date()
    if args.demo:
        akt = json.loads(Path(args.demo).read_text(encoding="utf-8"))
    else:
        hold = int(cfg.get("hold_id") or 0)
        if not hold:
            sys.exit("Sæt hold_id i config.yml (kør med --vis-hold for at finde det).")
        akt = hent_aktiviteter(hold, idag, idag + timedelta(days=int(cfg.get("dage_frem", 60))))
    print(f"Hentet {len(akt)} aktiviteter fra {'demo-fil' if args.demo else 'Holdsport'}")
    synk(akt, cfg, idag)


if __name__ == "__main__":
    main()
