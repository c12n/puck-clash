#!/usr/bin/env python3
"""Puck Clash server.

Stdlib only, so it runs unchanged on the M2 Mac mini (Python 3.9),
the ZimaOS box, or any Linux host.

What it does:
  * Syncs live NHL data from api-web.nhle.com (standings, every team's
    roster and club stats) so every player on all 32 teams gets a card,
    and a traded player's card moves to his new team automatically.
  * Syncs injury / sickness status and transactions (trades, waivers,
    recalls, IR moves) from ESPN's public NHL endpoints, because the
    NHL web API does not publish an injury report.
  * Adds the 33 designated emergency backup goalies (EBUGs), who are
    not in the NHL roster feed. Montreal carries two.
  * Turns each player into a balanced trading card (see make_card).
  * Serves the web game and a small JSON API, with CORS so the iOS and
    Android apps can use the same live data.
  * Re-syncs automatically every SYNC_MINUTES minutes and keeps the
    last good snapshot on disk, so a failed sync never empties the game.

Copyright (c) 2026 c12n Apps. MIT licensed. Not affiliated with the
NHL, any NHL team, Nintendo, Creatures Inc. or GAME FREAK.
"""
import argparse
import json
import math
import os
import re
import threading
import time
import unicodedata
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT / "web"
DATA_DIR = Path(os.environ.get("PUCKCLASH_DATA", ROOT / "data"))
SNAPSHOT = DATA_DIR / "cards.json"
HISTORY = DATA_DIR / "history.json"
SYNC_MINUTES = int(os.environ.get("PUCKCLASH_SYNC_MINUTES", "30"))
PORT = int(os.environ.get("PUCKCLASH_PORT", "8920"))
VERSION = "1.0.0"

NHL = "https://api-web.nhle.com/v1"
ESPN = "https://site.api.espn.com/apis/site/v2/sports/hockey/nhl"

# Designated emergency backup goalies for 2026-27, per NHL.com's list
# (Oct 2, 2026) plus Montreal's second EBUG and Vancouver's, announced
# after that list. They wear No. 00 and are not in the NHL roster feed.
EBUGS = [
    ("ANA", "Devon Bobak"), ("BOS", "Kyle Chauvette"),
    ("BUF", "Jack McNaughton"), ("CGY", "Dusty Nickel"),
    ("CAR", "Jorge Alves"), ("CHI", "Jackson Bernard"),
    ("COL", "Will Slohm"), ("CBJ", "Reid Robertson"),
    ("DAL", "Jack Williams"), ("DET", "Mason Kucenski"),
    ("EDM", "Brett Epp"), ("FLA", "Noah Altman"),
    ("LAK", "Sean Maguire"), ("MIN", "Peter Thome"),
    ("MTL", "Daniel Harvey"), ("MTL", "Nicolas Ruccia"),
    ("NSH", "Dillon Caffrey"), ("NJD", "Kyle Shapiro"),
    ("NYI", "Thomas Sullivan"), ("NYR", "Remington Keopple"),
    ("OTT", "Bradley Mitchell"), ("PHI", "Daniel Spencer"),
    ("PIT", "Mike Chiasson"), ("SJS", "Nathan Airey"),
    ("SEA", "Dolan Gilbert"), ("STL", "Jack Caruso"),
    ("TBL", "Kyle Konin"), ("TOR", "Brandon Bonello"),
    ("UTA", "Colten McIntyre"), ("VAN", "Alex Trinca"),
    ("VGK", "Daren Millard"), ("WSH", "Connor Leslie"),
    ("WPG", "Cole Kehler"),
]

# ESPN uses a few different team abbreviations than the NHL feed.
ESPN_TO_NHL = {"LA": "LAK", "NJ": "NJD", "SJ": "SJS", "TB": "TBL",
               "WAS": "WSH", "MON": "MTL", "NAS": "NSH", "CLB": "CBJ",
               "PHX": "UTA", "ARI": "UTA", "WIN": "WPG", "CAL": "CGY",
               "EDM": "EDM", "VAN": "VAN", "OTT": "OTT", "TOR": "TOR"}


def fetch_json(url, timeout=25):
    req = urllib.request.Request(url, headers={
        "User-Agent": "PuckClash/%s (c12n Apps)" % VERSION,
        "Accept": "application/json",
    })
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def norm_name(name):
    """Accent/case/punctuation-insensitive key for matching ESPN names
    to NHL names (e.g. 'Tim Stützle' vs 'Tim Stutzle')."""
    text = unicodedata.normalize("NFKD", name or "")
    text = "".join(c for c in text if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]", "", text.lower())


def clamp(value, low, high):
    return max(low, min(high, value))


def rarity_for(rating, is_ebug=False):
    if is_ebug:
        return "EBUG"
    if rating >= 90:
        return "Legendary"
    if rating >= 85:
        return "All-Star"
    if rating >= 78:
        return "Rare"
    if rating >= 70:
        return "Uncommon"
    return "Common"


def style_for(position, stats):
    """Battle style, used for weakness/resistance (+20 / -20 damage)."""
    if position == "G":
        return "Goalie"
    if position == "D":
        return "Defense"
    shots = stats.get("shotsPerGame", 0)
    if position == "C":
        return "Skill"
    if shots >= 2.6:
        return "Speed"
    return "Power"


# Weakness cycle: Skill beats Defense beats Power beats Speed beats Skill.
WEAK_TO = {"Skill": "Speed", "Defense": "Skill", "Power": "Defense",
           "Speed": "Power", "Goalie": "Skill"}
RESISTS = {"Skill": "Defense", "Defense": "Power", "Power": "Speed",
           "Speed": "Skill", "Goalie": "Power"}


def skater_rating(s):
    gp = max(s.get("gamesPlayed", 0), 0)
    if gp == 0:
        return 58  # rostered but has not dressed yet
    ppg = s.get("points", 0) / gp
    gpg = s.get("goals", 0) / gp
    toi = s.get("avgTimeOnIcePerGame", 0) / 60.0  # minutes
    pm = s.get("plusMinus", 0) / gp
    # Shrink small samples toward the middle so a 3-game hot streak
    # does not mint a Legendary card.
    trust = gp / (gp + 4.0)
    raw = (50
           + 46 * math.log1p(ppg * 1.4) / math.log1p(3.2)
           + 5 * clamp(gpg, 0, 0.8)
           + clamp((toi - 12) * 0.45, -3, 5)
           + clamp(pm * 2.2, -3, 3))
    rating = 60 + (raw - 60) * trust
    if s.get("positionCode") == "D":
        # Defensemen score less; credit ice time more so elite D
        # are not all Commons.
        rating += clamp((toi - 20) * 0.7, 0, 6)
    return int(round(clamp(rating, 52, 99)))


def goalie_rating(g):
    gp = max(g.get("gamesPlayed", 0), 0)
    if gp == 0:
        return 60
    sv = g.get("savePercentage", 0.900)
    gaa = g.get("goalsAgainstAverage", 3.0)
    win_pct = g.get("wins", 0) / gp
    trust = gp / (gp + 8.0)
    raw = 72 + (sv - 0.900) * 750 + clamp((3.0 - gaa) * 5, -7, 7) \
        + clamp((win_pct - 0.45) * 14, -6, 7)
    rating = 68 + (raw - 68) * trust
    return int(round(clamp(rating, 55, 97)))


def attacks_for(position, rating, style):
    """Damage is capped by energy cost so no card one-shots a healthy
    Active player: 1 Energy tops out at 40, 2 at 70, 3 at 100, and
    effects are paid for with damage."""
    tier = clamp((rating - 55) // 9, 0, 4)  # 0..4
    if position == "G":
        return [
            {"name": "Pad Stack", "cost": 1, "damage": 10,
             "effect": "shield20",
             "text": "Reduce the next damage done to this card by 20."},
            {"name": "Glove Save", "cost": 2, "damage": 30,
             "effect": "heal30",
             "text": "Heal 30 damage from this card."},
        ]
    one = 30 + tier * 3
    two = 50 + tier * 6
    moves = []
    if position == "C":
        moves.append({"name": "Faceoff Win", "cost": 1, "damage": one,
                      "effect": "draw1",
                      "text": "Draw a card."})
        moves.append({"name": "Saucer Pass", "cost": 2,
                      "damage": two - 10, "effect": "benchHeal20",
                      "text": "Heal 20 damage from one of your Benched players."})
    elif position == "D":
        moves.append({"name": "Body Check", "cost": 1, "damage": one,
                      "effect": "coinStun",
                      "text": "Flip a coin. If heads, the Defending player is Shaken and cannot attack next turn."})
        moves.append({"name": "Point Shot", "cost": 2, "damage": two,
                      "effect": "splash10",
                      "text": "Also does 10 damage to one Benched player."})
    else:  # wingers
        moves.append({"name": "Wrist Shot", "cost": 1, "damage": one,
                      "effect": "coinBonus20",
                      "text": "Flip a coin. If heads, this attack does 20 more damage."})
        moves.append({"name": "Breakaway", "cost": 2, "damage": two,
                      "effect": "recoil10",
                      "text": "This card takes 10 damage."})
    if rating >= 85:
        moves.append({"name": "Highlight Reel", "cost": 3,
                      "damage": 80 + tier * 5, "effect": "discardEnergy1",
                      "text": "Discard 1 Shift Energy from this card."})
    return moves


def make_card(player, team, status=None):
    """player: merged roster+stats dict. team: standings team dict."""
    position = player.get("positionCode") or player.get("position") or "F"
    is_ebug = bool(player.get("isEbug"))
    if is_ebug:
        rating = 62
    elif position == "G":
        rating = goalie_rating(player)
    else:
        rating = skater_rating(player)
    gp = player.get("gamesPlayed", 0)
    stats = {
        "gamesPlayed": gp,
        "goals": player.get("goals", 0),
        "assists": player.get("assists", 0),
        "points": player.get("points", 0),
        "plusMinus": player.get("plusMinus", 0),
        "shots": player.get("shots", 0),
        "penaltyMinutes": player.get("penaltyMinutes", 0),
        "powerPlayGoals": player.get("powerPlayGoals", 0),
        "shorthandedGoals": player.get("shorthandedGoals", 0),
        "gameWinningGoals": player.get("gameWinningGoals", 0),
        "shotsPerGame": round(player.get("shots", 0) / gp, 2) if gp else 0,
        "pointsPerGame": round(player.get("points", 0) / gp, 2) if gp else 0,
        "avgTimeOnIce": round(player.get("avgTimeOnIcePerGame", 0) / 60, 1),
        "faceoffWinPctg": round(player.get("faceoffWinPctg", 0), 3),
    }
    if position == "G":
        stats.update({
            "wins": player.get("wins", 0),
            "losses": player.get("losses", 0),
            "overtimeLosses": player.get("overtimeLosses", 0),
            "saves": player.get("saves", 0),
            "shutouts": player.get("shutouts", 0),
            "savePercentage": round(player.get("savePercentage", 0), 4),
            "goalsAgainstAverage": round(player.get("goalsAgainstAverage", 0), 2),
        })
    style = style_for(position, stats)
    if position == "G":
        hp = 130 + clamp((rating - 60) * 1, 0, 30)
    elif position == "D":
        hp = 80 + clamp((rating - 55) * 1.2, 0, 40)
    else:
        hp = 60 + clamp((rating - 55) * 1.2, 0, 40)
    hp = int(round(hp / 10.0) * 10)
    # Salary in Pucks. Quadratic so stars are a real deck-building
    # choice under the cap, not an automatic include.
    value = int(round(5 + ((rating - 50) ** 2) / 4.0))
    if is_ebug:
        value = 25
    card = {
        "id": str(player["id"]),
        "name": player["name"],
        "team": team["abbrev"],
        "teamName": team["name"],
        "division": team.get("division", ""),
        "conference": team.get("conference", ""),
        "position": position,
        "number": player.get("sweaterNumber"),
        "headshot": player.get("headshot", ""),
        "rating": rating,
        "rarity": rarity_for(rating, is_ebug),
        "style": style,
        "hp": hp,
        "retreat": 3 if position == "G" else (2 if style in ("Power", "Defense") else 1),
        "weakness": WEAK_TO[style],
        "resistance": RESISTS[style],
        "value": value,
        "attacks": attacks_for(position, rating, style),
        "stats": stats,
        "status": status or {"state": "healthy", "label": "Healthy"},
        "isEbug": is_ebug,
        "onRoster": bool(player.get("onRoster")),
    }
    if is_ebug:
        card["ability"] = {
            "name": "Emergency Call-Up",
            "text": ("If your Active Goalie is Knocked Out, you may put "
                     "this card into the Active spot from your hand or "
                     "Bench for free, with 1 Shift Energy attached."),
        }
    elif position == "G":
        card["ability"] = {
            "name": "Last Line",
            "text": "This card takes 20 less damage from attacks.",
        }
    return card


def parse_injuries(payload):
    """Return {normalized name: status dict}. Illness is split out as
    'sick' so the game can treat it differently from an injury."""
    out = {}
    for team in payload.get("injuries", []):
        for entry in team.get("injuries", []):
            athlete = entry.get("athlete") or {}
            name = athlete.get("displayName")
            if not name:
                continue
            details = entry.get("details") or {}
            kind = (details.get("type") or "").strip()
            status = (entry.get("status") or "").strip()
            if kind.lower() == "illness":
                state, label = "sick", "Sick"
            elif status.lower() == "day-to-day":
                state, label = "dayToDay", "Day-to-day"
            elif status.lower() in ("out", "injured reserve"):
                state, label = "injured", status
            else:
                state, label = "injured", status or "Injured"
            out[norm_name(name)] = {
                "state": state,
                "label": label,
                "detail": kind,
                "returnDate": details.get("returnDate"),
                "note": (entry.get("shortComment") or "")[:240],
            }
    return out


def parse_transactions(payload, limit=60):
    out = []
    for t in payload.get("transactions", [])[:limit]:
        team = t.get("team") or {}
        abbrev = ESPN_TO_NHL.get(team.get("abbreviation"),
                                 team.get("abbreviation", ""))
        desc = t.get("description", "")
        low = desc.lower()
        if "trad" in low:
            kind = "trade"
        elif "injured reserve" in low or "activated" in low:
            kind = "injury"
        elif "waiver" in low:
            kind = "waivers"
        elif "recalled" in low or "assigned" in low:
            kind = "assignment"
        elif "signed" in low or "contract" in low:
            kind = "signing"
        else:
            kind = "move"
        out.append({"date": t.get("date"), "team": abbrev,
                    "kind": kind, "description": desc})
    return out


def sync():
    """Fetch everything and build a fresh snapshot dict."""
    standings = fetch_json(NHL + "/standings/now")
    teams = {}
    for row in standings.get("standings", []):
        abbrev = row["teamAbbrev"]["default"]
        teams[abbrev] = {
            "abbrev": abbrev,
            "name": row["teamName"]["default"],
            "place": row.get("placeName", {}).get("default", ""),
            "division": row.get("divisionName", ""),
            "conference": row.get("conferenceName", ""),
            "wins": row.get("wins", 0), "losses": row.get("losses", 0),
            "otLosses": row.get("otLosses", 0),
            "points": row.get("points", 0),
            "gamesPlayed": row.get("gamesPlayed", 0),
            "goalFor": row.get("goalFor", 0),
            "goalAgainst": row.get("goalAgainst", 0),
            "logo": row.get("teamLogo", ""),
        }
    if len(teams) != 32:
        raise RuntimeError("expected 32 teams, got %d" % len(teams))

    def team_data(abbrev):
        roster = fetch_json("%s/roster/%s/current" % (NHL, abbrev))
        stats = fetch_json("%s/club-stats/%s/now" % (NHL, abbrev))
        return abbrev, roster, stats

    players = {}  # id -> merged player dict

    def merge(pid, fields, team_abbrev, on_roster):
        p = players.setdefault(pid, {"id": pid})
        for k, v in fields.items():
            if v not in (None, "", 0) or k not in p:
                p[k] = v
        if on_roster:
            # Current roster wins: this is how a traded player's card
            # moves to his new team on the next sync.
            p["team"] = team_abbrev
            p["onRoster"] = True
        elif "team" not in p:
            p["team"] = team_abbrev
        return p

    with ThreadPoolExecutor(max_workers=8) as pool:
        for abbrev, roster, stats in pool.map(team_data, sorted(teams)):
            for group, pos in (("forwards", None), ("defensemen", "D"),
                               ("goalies", "G")):
                for r in roster.get(group, []):
                    name = "%s %s" % (r["firstName"]["default"],
                                      r["lastName"]["default"])
                    merge(r["id"], {
                        "name": name,
                        "positionCode": r.get("positionCode") or pos,
                        "sweaterNumber": r.get("sweaterNumber"),
                        "headshot": r.get("headshot", ""),
                    }, abbrev, on_roster=True)
            for s in stats.get("skaters", []):
                name = "%s %s" % (s["firstName"]["default"],
                                  s["lastName"]["default"])
                fields = dict(s)
                fields.pop("playerId", None)
                fields.pop("firstName", None)
                fields.pop("lastName", None)
                fields["name"] = name
                merge(s["playerId"], fields, abbrev, on_roster=False)
            for g in stats.get("goalies", []):
                name = "%s %s" % (g["firstName"]["default"],
                                  g["lastName"]["default"])
                fields = dict(g)
                fields.pop("playerId", None)
                fields.pop("firstName", None)
                fields.pop("lastName", None)
                fields["name"] = name
                fields["positionCode"] = "G"
                merge(g["playerId"], fields, abbrev, on_roster=False)

    injuries = {}
    transactions = []
    errors = []
    try:
        injuries = parse_injuries(fetch_json(ESPN + "/injuries"))
    except Exception as exc:  # injury feed is best-effort
        errors.append("injuries: %s" % exc)
    try:
        transactions = parse_transactions(
            fetch_json(ESPN + "/transactions?limit=80"))
    except Exception as exc:
        errors.append("transactions: %s" % exc)

    cards = []
    for p in players.values():
        status = injuries.get(norm_name(p["name"]))
        cards.append(make_card(p, teams[p["team"]], status))

    for abbrev, name in EBUGS:
        if any(c["team"] == abbrev and c["position"] == "G"
               and norm_name(c["name"]) == norm_name(name) for c in cards):
            continue  # already a real roster card for that team
        cards.append(make_card({
            "id": "ebug-%s-%s" % (abbrev.lower(), norm_name(name)),
            "name": name, "positionCode": "G", "sweaterNumber": "00",
            "isEbug": True, "onRoster": True,
        }, teams[abbrev]))

    cards.sort(key=lambda c: (-c["rating"], c["name"]))
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "version": VERSION,
        "generatedAt": now,
        "season": standings.get("standings", [{}])[0].get("seasonId")
        or "20262027",
        "teams": sorted(teams.values(), key=lambda t: t["name"]),
        "cards": cards,
        "transactions": transactions,
        "counts": {
            "teams": len(teams),
            "cards": len(cards),
            "ebugs": sum(1 for c in cards if c["isEbug"]),
            "injured": sum(1 for c in cards
                           if c["status"]["state"] == "injured"),
            "sick": sum(1 for c in cards if c["status"]["state"] == "sick"),
            "dayToDay": sum(1 for c in cards
                            if c["status"]["state"] == "dayToDay"),
        },
        "syncErrors": errors,
    }


class Store:
    def __init__(self):
        self.lock = threading.Lock()
        self.snapshot = None
        self.last_error = None
        if SNAPSHOT.exists():
            try:
                self.snapshot = json.loads(SNAPSHOT.read_text())
            except Exception:
                self.snapshot = None

    def refresh(self):
        try:
            snap = sync()
        except Exception as exc:
            self.last_error = str(exc)
            return False
        with self.lock:
            old = self.snapshot
            self.snapshot = snap
            self.last_error = None
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        tmp = SNAPSHOT.with_suffix(".tmp")
        tmp.write_text(json.dumps(snap))
        tmp.replace(SNAPSHOT)
        self._record_history(snap, old)
        return True

    def _record_history(self, snap, old):
        """Keep a small daily history so fantasy live scoring and the
        change log (trades, new injuries) have something to diff."""
        try:
            history = json.loads(HISTORY.read_text()) \
                if HISTORY.exists() else []
        except Exception:
            history = []
        changes = []
        if old:
            before = {c["id"]: c for c in old.get("cards", [])}
            for c in snap["cards"]:
                prev = before.get(c["id"])
                if not prev:
                    changes.append({"kind": "newCard", "name": c["name"],
                                    "team": c["team"]})
                elif prev["team"] != c["team"]:
                    changes.append({"kind": "trade", "name": c["name"],
                                    "from": prev["team"], "to": c["team"]})
                elif prev["status"]["state"] != c["status"]["state"]:
                    changes.append({
                        "kind": "status", "name": c["name"],
                        "from": prev["status"]["label"],
                        "to": c["status"]["label"]})
        history.append({"at": snap["generatedAt"],
                        "counts": snap["counts"],
                        "changes": changes[:200]})
        HISTORY.write_text(json.dumps(history[-60:]))


STORE = Store()


def sync_loop():
    while True:
        STORE.refresh()
        time.sleep(SYNC_MINUTES * 60)


MIME = {".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".json": "application/json",
        ".png": "image/png", ".svg": "image/svg+xml",
        ".ico": "image/x-icon", ".webmanifest": "application/manifest+json"}


class Handler(BaseHTTPRequestHandler):
    server_version = "PuckClash/" + VERSION

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, body, content_type):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204, b"", "text/plain")

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/health":
            snap = STORE.snapshot
            return self._send(200, json.dumps({
                "ok": snap is not None, "version": VERSION,
                "generatedAt": snap["generatedAt"] if snap else None,
                "counts": snap["counts"] if snap else None,
                "lastError": STORE.last_error,
                "syncMinutes": SYNC_MINUTES,
            }), "application/json")
        if path in ("/api/cards", "/api/snapshot"):
            if STORE.snapshot is None:
                return self._send(503, json.dumps(
                    {"error": "first sync has not finished yet"}),
                    "application/json")
            return self._send(200, json.dumps(STORE.snapshot),
                              "application/json")
        if path == "/api/transactions":
            snap = STORE.snapshot or {}
            return self._send(200, json.dumps({
                "generatedAt": snap.get("generatedAt"),
                "transactions": snap.get("transactions", [])}),
                "application/json")
        if path == "/api/history":
            body = HISTORY.read_text() if HISTORY.exists() else "[]"
            return self._send(200, body, "application/json")
        if path == "/":
            path = "/index.html"
        target = (WEB_DIR / path.lstrip("/")).resolve()
        if WEB_DIR.resolve() not in target.parents and \
                target != WEB_DIR.resolve():
            return self._send(403, "forbidden", "text/plain")
        if not target.is_file():
            return self._send(404, "not found", "text/plain")
        return self._send(200, target.read_bytes(),
                          MIME.get(target.suffix, "application/octet-stream"))


def main():
    parser = argparse.ArgumentParser(description="Puck Clash server")
    parser.add_argument("--sync-once", action="store_true",
                        help="sync NHL data once, write data/cards.json, exit")
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--host", default="0.0.0.0")
    args = parser.parse_args()
    if args.sync_once:
        ok = STORE.refresh()
        snap = STORE.snapshot
        print(json.dumps({"ok": ok,
                          "counts": snap["counts"] if snap else None,
                          "generatedAt": snap["generatedAt"] if snap else None,
                          "error": STORE.last_error}, indent=2))
        return 0 if ok else 1
    threading.Thread(target=sync_loop, daemon=True).start()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print("Puck Clash %s on http://%s:%d (sync every %d min)"
          % (VERSION, args.host, args.port, SYNC_MINUTES))
    server.serve_forever()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
