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
import base64
import json
import math
import os
import re
import csv
import hashlib
import io
import hmac
import re
import secrets
import string
import threading
import time
import unicodedata
import urllib.parse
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
ACCOUNTS = DATA_DIR / "accounts.enc"
ACCOUNTS_LEGACY_PLAINTEXT = DATA_DIR / "accounts.json"
ACCOUNTS_KEY_FILE = DATA_DIR / "accounts.key"
SYNC_MINUTES = int(os.environ.get("PUCKCLASH_SYNC_MINUTES", "30"))
PORT = int(os.environ.get("PUCKCLASH_PORT", "8920"))
VERSION = "1.2.4"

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


# Actual NHL salary cap. The ceiling and floor are the league's
# announced team payroll range for the season; each player's cap hit
# comes from the open nhl-contracts dataset (CC0), keyed by NHL
# player ID, refreshed on every sync.
CONTRACTS_CSV = ("https://github.com/ehlersio/nhl-contracts/releases/"
                 "download/contracts/contracts.csv")
SALARY_CAP_BY_SEASON = {
    "2025-26": {"ceiling": 95_500_000, "floor": 70_600_000},
    "2026-27": {"ceiling": 104_000_000, "floor": 76_900_000},
    "2027-28": {"ceiling": 113_500_000, "floor": 83_900_000},
}
LEAGUE_MINIMUM = 850_000


def season_label(season_id):
    text = str(season_id or "20262027")
    return "%s-%s" % (text[:4], text[6:8])


def fetch_cap_hits(season):
    """Actual current-season cap hit per NHL player ID."""
    req = urllib.request.Request(CONTRACTS_CSV, headers={
        "User-Agent": "PuckClash/%s (c12n Apps)" % VERSION})
    with urllib.request.urlopen(req, timeout=60) as resp:
        text = resp.read().decode("utf-8")
    hits = {}
    for row in csv.DictReader(io.StringIO(text)):
        if not (row["start_season"] <= season <= row["end_season"]):
            continue
        amount = row["cap_hit_usd"] or row["aav_usd"]
        if amount:
            hits[row["player_id"]] = int(float(amount))
    return hits


def estimated_cap_hit(rating):
    """Fallback when no contract is on file: league minimum for
    depth players, scaling up for stars. Always labelled estimated."""
    return int(LEAGUE_MINIMUM + max(0, rating - 62) ** 2 * 18_000)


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


def player_form(player, last5):
    """Recent real-game form from the player's last five NHL games.

    Returns a small, capped modifier that feeds the stat rolls:
    hot players crit and save more often, cold players less often.
    """
    if not last5:
        return {"label": "Steady", "games": 0, "modifier": 0.0,
                "summary": "No recent games"}
    if player.get("positionCode") == "G":
        saves = sum(g.get("shotsAgainst", 0) - g.get("goalsAgainst", 0)
                    for g in last5)
        shots = sum(g.get("shotsAgainst", 0) for g in last5)
        wins = sum(1 for g in last5 if g.get("decision") == "W")
        sv = saves / shots if shots else 0.900
        modifier = clamp((sv - 0.900) * 1.6, -0.05, 0.08)
        label = "Hot" if sv >= 0.925 else "Cold" if sv < 0.885 else "Steady"
        return {"label": label, "games": len(last5), "wins": wins,
                "savePercentage": round(sv, 3),
                "modifier": round(modifier, 3),
                "summary": "%dW in last %d, SV%% %.3f" % (wins, len(last5), sv)}
    points = sum(g.get("points", 0) for g in last5)
    goals = sum(g.get("goals", 0) for g in last5)
    ppg = points / len(last5)
    season_ppg = (player.get("points", 0) / player["gamesPlayed"]
                  if player.get("gamesPlayed") else 0)
    modifier = clamp((ppg - 0.6) * 0.03 + (ppg - season_ppg) * 0.02,
                     -0.04, 0.08)
    if points == 0:
        label = "Cold"
    elif ppg >= 1.2:
        label = "Hot"
    elif ppg >= 0.7:
        label = "Warm"
    else:
        label = "Steady"
    return {"label": label, "games": len(last5), "points": points,
            "goals": goals, "modifier": round(modifier, 3),
            "summary": "%d pts in last %d games" % (points, len(last5))}


def fetch_forms(players):
    """Last-five-games form for rostered players who have played."""
    targets = [p for p in players.values()
               if p.get("onRoster") and p.get("gamesPlayed", 0) >= 3
               and str(p["id"]).isdigit()]
    def one(player):
        try:
            landing = fetch_json("%s/player/%s/landing" % (NHL, player["id"]),
                                 timeout=12)
            return player["id"], player_form(player, landing.get("last5Games"))
        except Exception:
            return player["id"], None
    forms = {}
    with ThreadPoolExecutor(max_workers=6) as pool:
        for pid, form in pool.map(one, targets):
            if form:
                forms[pid] = form
    return forms


def parse_scoreboard(payload):
    """Real NHL games: recent finals, live games and upcoming games."""
    games = []
    for day in payload.get("gamesByDate", []):
        for g in day.get("games", []):
            period = g.get("periodDescriptor") or {}
            games.append({
                "id": g.get("id"), "date": day.get("date"),
                "startTimeUTC": g.get("startTimeUTC"),
                "state": g.get("gameState"),
                "period": period.get("number"),
                "periodType": period.get("periodType"),
                "away": g["awayTeam"]["abbrev"],
                "home": g["homeTeam"]["abbrev"],
                "awayScore": g["awayTeam"].get("score"),
                "homeScore": g["homeTeam"].get("score"),
                "venue": (g.get("venue") or {}).get("default", ""),
            })
    return games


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

    games = []
    try:
        games = parse_scoreboard(fetch_json(NHL + "/scoreboard/now"))
    except Exception as exc:
        errors.append("scoreboard: %s" % exc)
    forms = {}
    try:
        forms = fetch_forms(players)
    except Exception as exc:
        errors.append("form: %s" % exc)
    season = season_label(
        standings.get("standings", [{}])[0].get("seasonId"))
    cap_hits = {}
    try:
        cap_hits = fetch_cap_hits(season)
    except Exception as exc:
        errors.append("cap hits: %s" % exc)

    cards = []
    for p in players.values():
        status = injuries.get(norm_name(p["name"]))
        card = make_card(p, teams[p["team"]], status)
        card["form"] = forms.get(p["id"], {"label": "Steady", "games": 0,
                                           "modifier": 0.0,
                                           "summary": "No recent games"})
        actual = cap_hits.get(str(p["id"]))
        card["capHit"] = actual or estimated_cap_hit(card["rating"])
        card["capHitEstimated"] = actual is None
        cards.append(card)

    for abbrev, name in EBUGS:
        if any(c["team"] == abbrev and c["position"] == "G"
               and norm_name(c["name"]) == norm_name(name) for c in cards):
            continue  # already a real roster card for that team
        ebug = make_card({
            "id": "ebug-%s-%s" % (abbrev.lower(), norm_name(name)),
            "name": name, "positionCode": "G", "sweaterNumber": "00",
            "isEbug": True, "onRoster": True,
        }, teams[abbrev])
        ebug["form"] = {"label": "Steady", "games": 0, "modifier": 0.0,
                        "summary": "Emergency backup: no recent games"}
        ebug["capHit"] = LEAGUE_MINIMUM
        ebug["capHitEstimated"] = True
        cards.append(ebug)

    cap_range = SALARY_CAP_BY_SEASON.get(
        season, SALARY_CAP_BY_SEASON["2026-27"])
    for team in teams.values():
        roster = [c for c in cards
                  if c["team"] == team["abbrev"] and c["onRoster"]
                  and not c["isEbug"]]
        # A real NHL roster carries at most 23 players against the cap.
        roster.sort(key=lambda c: -c["capHit"])
        team["capHitTotal"] = sum(c["capHit"] for c in roster[:23])
        team["capSpace"] = cap_range["ceiling"] - team["capHitTotal"]
        team["capCeiling"] = cap_range["ceiling"]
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
        "games": games,
        "salaryCap": {
            "season": season,
            "ceiling": cap_range["ceiling"],
            "floor": cap_range["floor"],
            "leagueMinimum": LEAGUE_MINIMUM,
            "source": "NHL and NHLPA payroll range; player cap hits "
                      "from the open nhl-contracts dataset (CC0)",
            "actualCapHits": sum(1 for c in cards
                                 if not c["capHitEstimated"]),
        },
        "counts": {
            "teams": len(teams),
            "cards": len(cards),
            "ebugs": sum(1 for c in cards if c["isEbug"]),
            "injured": sum(1 for c in cards
                           if c["status"]["state"] == "injured"),
            "sick": sum(1 for c in cards if c["status"]["state"] == "sick"),
            "dayToDay": sum(1 for c in cards
                            if c["status"]["state"] == "dayToDay"),
            "liveGames": sum(1 for g in games if g["state"] == "LIVE"),
            "hotPlayers": sum(1 for c in cards
                              if c.get("form", {}).get("label") == "Hot"),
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


# --- Accounts ----------------------------------------------------------
# Username and password accounts with server-side saves, so a player's
# collection, Pucks, deck and fantasy league follow them across
# devices. The accounts file is encrypted at rest (accounts.enc,
# AES-256-GCM on the homelab); no plaintext account data is written
# to disk. Inside it, passwords are PBKDF2-HMAC-SHA256 hashes with a
# per-account salt and session tokens are stored only as hashes.
# Guest play needs no account.
ACCOUNTS_LOCK = threading.Lock()
SESSION_TTL_SECONDS = 90 * 24 * 60 * 60
LOGIN_ATTEMPTS = {}


def _accounts_key():
    """32-byte key for encrypting the accounts file at rest.

    PUCKCLASH_ACCOUNTS_KEY (base64) wins. Otherwise a key file next
    to the encrypted accounts file, created with mode 0600. The key
    is never stored inside the encrypted file.
    """
    env_key = os.environ.get("PUCKCLASH_ACCOUNTS_KEY")
    if env_key:
        key = base64.b64decode(env_key)
        if len(key) != 32:
            raise ValueError("PUCKCLASH_ACCOUNTS_KEY must be 32 bytes")
        return key
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if ACCOUNTS_KEY_FILE.exists():
        return bytes.fromhex(ACCOUNTS_KEY_FILE.read_text().strip())
    key = secrets.token_bytes(32)
    fd = os.open(str(ACCOUNTS_KEY_FILE),
                 os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as handle:
        handle.write(key.hex())
    return key


def _encrypt_accounts(plaintext):
    """Authenticated encryption of the whole accounts document.

    AES-256-GCM when the cryptography package is available (the
    homelab), otherwise an encrypt-then-MAC construction from
    HMAC-SHA256 so the server stays stdlib-only elsewhere. Either
    way the file on disk contains no plaintext account data.
    """
    key = _accounts_key()
    nonce = secrets.token_bytes(16)
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        ciphertext = AESGCM(key).encrypt(nonce[:12], plaintext,
                                         b"puckclash-accounts-v1")
        envelope = {"v": 1, "alg": "AES-256-GCM",
                    "nonce": base64.b64encode(nonce[:12]).decode(),
                    "ciphertext": base64.b64encode(ciphertext).decode()}
    except ImportError:
        enc_key = hmac.new(key, b"puckclash-enc", hashlib.sha256).digest()
        mac_key = hmac.new(key, b"puckclash-mac", hashlib.sha256).digest()
        stream = b""
        counter = 0
        while len(stream) < len(plaintext):
            stream += hmac.new(enc_key, nonce + counter.to_bytes(4, "big"),
                               hashlib.sha256).digest()
            counter += 1
        ciphertext = bytes(a ^ b for a, b in zip(plaintext, stream))
        tag = hmac.new(mac_key, nonce + ciphertext, hashlib.sha256).digest()
        envelope = {"v": 1, "alg": "HMAC-SHA256-CTR-ETM",
                    "nonce": base64.b64encode(nonce).decode(),
                    "ciphertext": base64.b64encode(ciphertext).decode(),
                    "tag": base64.b64encode(tag).decode()}
    return json.dumps(envelope).encode("utf-8")


def _decrypt_accounts(raw):
    envelope = json.loads(raw.decode("utf-8"))
    key = _accounts_key()
    nonce = base64.b64decode(envelope["nonce"])
    ciphertext = base64.b64decode(envelope["ciphertext"])
    if envelope["alg"] == "AES-256-GCM":
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        return AESGCM(key).decrypt(nonce, ciphertext,
                                   b"puckclash-accounts-v1")
    if envelope["alg"] == "HMAC-SHA256-CTR-ETM":
        mac_key = hmac.new(key, b"puckclash-mac", hashlib.sha256).digest()
        expected = hmac.new(mac_key, nonce + ciphertext,
                            hashlib.sha256).digest()
        if not hmac.compare_digest(expected,
                                   base64.b64decode(envelope["tag"])):
            raise ValueError("accounts file failed authentication")
        enc_key = hmac.new(key, b"puckclash-enc", hashlib.sha256).digest()
        stream = b""
        counter = 0
        while len(stream) < len(ciphertext):
            stream += hmac.new(enc_key, nonce + counter.to_bytes(4, "big"),
                               hashlib.sha256).digest()
            counter += 1
        return bytes(a ^ b for a, b in zip(ciphertext, stream))
    raise ValueError("unknown accounts encryption: %s" % envelope["alg"])


def _shred(path):
    """Overwrite then remove a plaintext file."""
    try:
        size = path.stat().st_size
        with open(path, "r+b") as handle:
            handle.write(secrets.token_bytes(size))
            handle.flush()
            os.fsync(handle.fileno())
    except Exception:
        pass
    try:
        path.unlink()
    except Exception:
        pass


def _load_accounts():
    if ACCOUNTS.exists():
        # Encrypted at rest. A decrypt failure fails closed: never
        # fall back to plaintext.
        return json.loads(_decrypt_accounts(ACCOUNTS.read_bytes()))
    if ACCOUNTS_LEGACY_PLAINTEXT.exists():
        # One-time migration: encrypt, then shred the plaintext.
        data = json.loads(ACCOUNTS_LEGACY_PLAINTEXT.read_text())
        _save_accounts(data)
        _shred(ACCOUNTS_LEGACY_PLAINTEXT)
        return data
    return {}


def _save_accounts(data):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = ACCOUNTS.with_suffix(".tmp")
    tmp.write_bytes(_encrypt_accounts(json.dumps(data).encode("utf-8")))
    try:
        os.chmod(tmp, 0o600)
    except Exception:
        pass
    tmp.replace(ACCOUNTS)
    if ACCOUNTS_LEGACY_PLAINTEXT.exists():
        _shred(ACCOUNTS_LEGACY_PLAINTEXT)


def _hash_password(password, salt_hex):
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"),
        bytes.fromhex(salt_hex), 200_000).hex()


def _new_session(account):
    token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    account.setdefault("sessions", {})[token_hash] = (
        time.time() + SESSION_TTL_SECONDS)
    return token


PASSWORD_POLICY_TEXT = ("Password must be at least 8 characters and "
                        "include at least 1 uppercase letter, 1 "
                        "lowercase letter, 1 number and 1 special "
                        "character.")


def password_policy_error(password):
    password = password or ""
    if len(password) < 8:
        return PASSWORD_POLICY_TEXT
    if not any(c.isupper() for c in password):
        return PASSWORD_POLICY_TEXT
    if not any(c.islower() for c in password):
        return PASSWORD_POLICY_TEXT
    if not any(c.isdigit() for c in password):
        return PASSWORD_POLICY_TEXT
    if not any(not c.isalnum() for c in password):
        return PASSWORD_POLICY_TEXT
    return None


def valid_email(email):
    return bool(re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+",
                             (email or "").strip()))


def _new_recovery_code(account):
    """One-time recovery code, shown once, stored only as a hash."""
    raw = secrets.token_hex(6).upper()
    code = "-".join(raw[i:i + 4] for i in range(0, len(raw), 4))
    account["recoveryCodeHash"] = hashlib.sha256(
        code.replace("-", "").encode()).hexdigest()
    return code


def register_account(username, email, password, password_confirm):
    username = (username or "").strip()
    email = (email or "").strip().lower()
    if not re.fullmatch(r"[A-Za-z0-9_.-]{3,24}", username):
        return None, ("Username must be 3 to 24 characters: letters, "
                      "numbers, dots, dashes or underscores.")
    if not valid_email(email):
        return None, "Enter a valid email address."
    error = password_policy_error(password)
    if error:
        return None, error
    if password != password_confirm:
        return None, "Passwords do not match. Re-enter your password."
    with ACCOUNTS_LOCK:
        data = _load_accounts()
        key = username.lower()
        if key in data:
            return None, "That username is taken."
        if any(a.get("email") == email for a in data.values()):
            return None, "That email is already used by an account."
        salt = secrets.token_hex(16)
        account = {
            "username": username, "email": email, "salt": salt,
            "passwordHash": _hash_password(password, salt),
            "createdAt": datetime.now(timezone.utc).isoformat(),
            "save": None, "saveVersion": 0, "sessions": {},
        }
        recovery_code = _new_recovery_code(account)
        token = _new_session(account)
        data[key] = account
        _save_accounts(data)
        return {"username": username, "email": email, "token": token,
                "save": None, "saveVersion": 0,
                "recoveryCode": recovery_code}, None


def recover_account(username, email, recovery_code, new_password,
                    new_password_confirm, client_ip):
    """Forgot-password recovery: username plus the email on the
    account plus the one-time recovery code shown at sign-up.
    A successful recovery sets a new password, issues a fresh
    recovery code, and signs out every existing session."""
    key = (username or "").strip().lower()
    email = (email or "").strip().lower()
    code = re.sub(r"[^A-Za-z0-9]", "", recovery_code or "").upper()
    now = time.time()
    attempts = [t for t in LOGIN_ATTEMPTS.get(client_ip, [])
                if now - t < 300]
    if len(attempts) >= 10:
        return None, "Too many recovery attempts. Wait five minutes."
    error = password_policy_error(new_password)
    if error:
        return None, error
    if new_password != new_password_confirm:
        return None, "Passwords do not match. Re-enter your password."
    with ACCOUNTS_LOCK:
        data = _load_accounts()
        account = data.get(key)
        ok = bool(account) and account.get("email") == email and \
            bool(account.get("recoveryCodeHash")) and \
            hmac.compare_digest(
                account["recoveryCodeHash"],
                hashlib.sha256(code.encode()).hexdigest())
        if not ok:
            attempts.append(now)
            LOGIN_ATTEMPTS[client_ip] = attempts
            return None, ("Recovery failed. Check your username, email "
                          "and recovery code.")
        salt = secrets.token_hex(16)
        account["salt"] = salt
        account["passwordHash"] = _hash_password(new_password, salt)
        account["sessions"] = {}
        new_code = _new_recovery_code(account)
        token = _new_session(account)
        _save_accounts(data)
        return {"username": account["username"], "email": email,
                "token": token, "save": account.get("save"),
                "saveVersion": account.get("saveVersion", 0),
                "recoveryCode": new_code}, None


def set_account_email(token, email):
    """Add or change the recovery email for a signed-in account
    (accounts created before email was required). Issues a fresh
    recovery code."""
    email = (email or "").strip().lower()
    if not valid_email(email):
        return None, "Enter a valid email address."
    with ACCOUNTS_LOCK:
        key, account, data = account_for_token(token)
        if account is None:
            return None, "Sign in first."
        if any(a.get("email") == email and k != key
               for k, a in data.items()):
            return None, "That email is already used by an account."
        account["email"] = email
        code = _new_recovery_code(account)
        _save_accounts(data)
        return {"username": account["username"], "email": email,
                "recoveryCode": code}, None


def login_account(username, password, client_ip):
    key = (username or "").strip().lower()
    now = time.time()
    attempts = [t for t in LOGIN_ATTEMPTS.get(client_ip, [])
                if now - t < 300]
    if len(attempts) >= 10:
        return None, "Too many sign-in attempts. Wait five minutes."
    with ACCOUNTS_LOCK:
        data = _load_accounts()
        account = data.get(key)
        ok = bool(account) and hmac.compare_digest(
            account["passwordHash"],
            _hash_password(password or "", account["salt"]))
        if not ok:
            attempts.append(now)
            LOGIN_ATTEMPTS[client_ip] = attempts
            return None, "Incorrect username or password."
        token = _new_session(account)
        _save_accounts(data)
        return {"username": account["username"],
                "email": account.get("email"), "token": token,
                "save": account.get("save"),
                "saveVersion": account.get("saveVersion", 0)}, None


def account_for_token(token):
    if not token:
        return None, None, None
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    data = _load_accounts()
    for key, account in data.items():
        expiry = account.get("sessions", {}).get(token_hash)
        if expiry and expiry > time.time():
            return key, account, data
    return None, None, None


# --- Sign in with Google ----------------------------------------------
# OAuth 2.0 authorization-code flow, hosted on this server. The
# Google client ID and secret live in data/google-oauth.json
# (mode 0600, never in the repo) or the PUCKCLASH_GOOGLE_CLIENT_ID
# and PUCKCLASH_GOOGLE_CLIENT_SECRET environment variables.
GOOGLE_CONFIG = DATA_DIR / "google-oauth.json"
GOOGLE_REDIRECT_URI = os.environ.get(
    "PUCKCLASH_GOOGLE_REDIRECT_URI",
    "https://puckclash.07051969.xyz/api/auth/google/callback")
GOOGLE_RETURN_URL = os.environ.get(
    "PUCKCLASH_GOOGLE_RETURN_URL", "https://puckclash.c12napps.com/")
GOOGLE_STATES = {}


def google_config():
    client_id = os.environ.get("PUCKCLASH_GOOGLE_CLIENT_ID")
    client_secret = os.environ.get("PUCKCLASH_GOOGLE_CLIENT_SECRET")
    if client_id and client_secret:
        return client_id, client_secret
    if GOOGLE_CONFIG.exists():
        try:
            cfg = json.loads(GOOGLE_CONFIG.read_text())
            if cfg.get("client_id") and cfg.get("client_secret"):
                return cfg["client_id"], cfg["client_secret"]
        except Exception:
            pass
    return None, None


def google_start_url():
    client_id, _ = google_config()
    if not client_id:
        return None
    state = secrets.token_urlsafe(24)
    GOOGLE_STATES[state] = time.time() + 600
    params = {
        "client_id": client_id,
        "redirect_uri": GOOGLE_REDIRECT_URI,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "prompt": "select_account",
    }
    return ("https://accounts.google.com/o/oauth2/v2/auth?" +
            urllib.parse.urlencode(params))


def google_callback(code, state):
    """Exchange the code, find or create the account, return a
    session. Accounts are matched by Google subject ID first, then
    by verified email, so Google sign-in lands in the same account
    as username sign-in."""
    expiry = GOOGLE_STATES.pop(state or "", None)
    if not expiry or expiry < time.time():
        return None, "Google sign-in expired. Try again."
    client_id, client_secret = google_config()
    if not client_id:
        return None, "Google sign-in is not set up on this server yet."
    token_body = urllib.parse.urlencode({
        "code": code, "client_id": client_id,
        "client_secret": client_secret,
        "redirect_uri": GOOGLE_REDIRECT_URI,
        "grant_type": "authorization_code",
    }).encode()
    req = urllib.request.Request(
        "https://oauth2.googleapis.com/token", data=token_body,
        headers={"Content-Type": "application/x-www-form-urlencoded"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        tokens = json.loads(resp.read().decode())
    req = urllib.request.Request(
        "https://openidconnect.googleapis.com/v1/userinfo",
        headers={"Authorization": "Bearer " + tokens["access_token"]})
    with urllib.request.urlopen(req, timeout=20) as resp:
        profile = json.loads(resp.read().decode())
    sub = profile.get("sub")
    email = (profile.get("email") or "").strip().lower()
    if not sub or not email or not profile.get("email_verified", True):
        return None, "Google did not return a verified email."
    with ACCOUNTS_LOCK:
        data = _load_accounts()
        account = None
        for candidate in data.values():
            if candidate.get("googleSub") == sub:
                account = candidate
                break
        if account is None:
            for candidate in data.values():
                if candidate.get("email") == email:
                    account = candidate
                    break
        if account is None:
            base = re.sub(r"[^A-Za-z0-9_.-]", "", email.split("@")[0])[:20] or "player"
            username = base
            suffix = 1
            while username.lower() in data:
                suffix += 1
                username = "%s%d" % (base, suffix)
            salt = secrets.token_hex(16)
            account = {
                "username": username, "email": email, "googleSub": sub,
                "salt": salt,
                "passwordHash": _hash_password(
                    secrets.token_urlsafe(32), salt),
                "createdAt": datetime.now(timezone.utc).isoformat(),
                "save": None, "saveVersion": 0, "sessions": {},
            }
            _new_recovery_code(account)
            data[username.lower()] = account
        else:
            account["googleSub"] = sub
            account.setdefault("email", email)
        token = _new_session(account)
        _save_accounts(data)
        return {"username": account["username"],
                "email": account.get("email"), "token": token}, None


def leaderboard():
    """Rank account players by results. Username and game stats
    only; nothing else from the encrypted accounts file is exposed.
    Points: 25 per win, minus 5 per loss, plus fantasy points,
    plus 1 per unique card owned."""
    rows = []
    with ACCOUNTS_LOCK:
        data = _load_accounts()
    for account in data.values():
        save = account.get("save") or {}
        wins = int(save.get("wins") or 0)
        losses = int(save.get("losses") or 0)
        games = wins + losses
        fantasy = save.get("fantasy") or {}
        fantasy_points = float(fantasy.get("myPoints") or 0)
        collection = save.get("collection") or {}
        unique_cards = len([k for k, v in collection.items() if v])
        points = round(wins * 25 - losses * 5 + fantasy_points +
                       unique_cards, 1)
        rows.append({
            "username": account.get("username"),
            "wins": wins, "losses": losses,
            "winRate": round(100 * wins / games, 1) if games else 0,
            "pucks": int(save.get("pucks") or 0),
            "uniqueCards": unique_cards,
            "fantasyPoints": round(fantasy_points, 1),
            "points": points,
        })
    rows.sort(key=lambda r: (-r["points"], -r["wins"], -r["winRate"],
                             r["username"] or ""))
    for i, row in enumerate(rows):
        row["rank"] = i + 1
    return rows


# --- Multiplayer rooms -------------------------------------------------
# Human against human over the internet. The server is a relay: each
# player uploads their deck, the host creates the battle, and after
# every action the player whose turn it is uploads the new battle
# state. The other player polls for it. Rooms live in memory and
# expire after two hours without activity.
ROOMS = {}
ROOMS_LOCK = threading.Lock()
ROOM_TTL_SECONDS = 2 * 60 * 60


def _room_view(room, side):
    return {
        "code": room["code"],
        "you": side,
        "players": [{"name": pl["name"], "ready": pl["deck"] is not None}
                    for pl in room["players"]],
        "state": room["state"],
        "version": room["version"],
        "started": room["state"] is not None,
    }


def _prune_rooms():
    cutoff = time.time() - ROOM_TTL_SECONDS
    for code in [c for c, r in ROOMS.items() if r["updatedAt"] < cutoff]:
        del ROOMS[code]


def create_room(name):
    with ROOMS_LOCK:
        _prune_rooms()
        alphabet = string.ascii_uppercase + string.digits
        code = "".join(secrets.choice(alphabet) for _ in range(6))
        while code in ROOMS:
            code = "".join(secrets.choice(alphabet) for _ in range(6))
        token = secrets.token_urlsafe(24)
        ROOMS[code] = {
            "code": code, "updatedAt": time.time(), "version": 0,
            "state": None,
            "players": [{"name": name or "Player 1", "token": token,
                         "deck": None}],
        }
        return code, token, 0


def join_room(code, name):
    with ROOMS_LOCK:
        room = ROOMS.get(code)
        if room is None:
            return None, None, "Room not found. Check the code."
        if len(room["players"]) >= 2:
            return None, None, "That room already has two players."
        token = secrets.token_urlsafe(24)
        room["players"].append({"name": name or "Player 2",
                                 "token": token, "deck": None})
        room["updatedAt"] = time.time()
        room["version"] += 1
        return room, token, None


def room_side(room, token):
    for i, pl in enumerate(room["players"]):
        if token and secrets.compare_digest(pl["token"], token):
            return i
    return None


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
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Room-Token, X-Auth-Token")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self._send(204, b"", "text/plain")

    def _json_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > 2_000_000:
            return {}
        try:
            return json.loads(self.rfile.read(length) or b"{}")
        except Exception:
            return {}

    def _room(self, code):
        room = ROOMS.get(code)
        if room is None:
            self._send(404, json.dumps({"error": "Room not found."}),
                       "application/json")
            return None, None
        side = room_side(room, self.headers.get("X-Room-Token", ""))
        if side is None:
            self._send(403, json.dumps({"error": "Bad room token."}),
                       "application/json")
            return None, None
        return room, side

    def do_POST(self):
        path = self.path.split("?")[0]
        body = self._json_body()
        if path == "/api/auth/register":
            result, error = register_account(
                body.get("username"), body.get("email"),
                body.get("password"), body.get("passwordConfirm"))
            if error:
                return self._send(400, json.dumps({"error": error}),
                                  "application/json")
            return self._send(200, json.dumps(result), "application/json")
        if path == "/api/auth/recover":
            result, error = recover_account(
                body.get("username"), body.get("email"),
                body.get("recoveryCode"), body.get("password"),
                body.get("passwordConfirm"), self.client_address[0])
            if error:
                return self._send(400, json.dumps({"error": error}),
                                  "application/json")
            return self._send(200, json.dumps(result), "application/json")
        if path == "/api/auth/email":
            result, error = set_account_email(
                self.headers.get("X-Auth-Token", ""), body.get("email"))
            if error:
                return self._send(400, json.dumps({"error": error}),
                                  "application/json")
            return self._send(200, json.dumps(result), "application/json")
        if path == "/api/auth/login":
            result, error = login_account(
                body.get("username"), body.get("password"),
                self.client_address[0])
            if error:
                return self._send(401, json.dumps({"error": error}),
                                  "application/json")
            return self._send(200, json.dumps(result), "application/json")
        if path in ("/api/auth/logout", "/api/save"):
            token = self.headers.get("X-Auth-Token", "")
            with ACCOUNTS_LOCK:
                key, account, data = account_for_token(token)
                if account is None:
                    return self._send(401, json.dumps(
                        {"error": "Sign in first."}), "application/json")
                if path == "/api/auth/logout":
                    token_hash = hashlib.sha256(token.encode()).hexdigest()
                    account.get("sessions", {}).pop(token_hash, None)
                    _save_accounts(data)
                    return self._send(200, json.dumps({"ok": True}),
                                      "application/json")
                save = body.get("save")
                if not isinstance(save, dict):
                    return self._send(400, json.dumps(
                        {"error": "Missing save data."}),
                        "application/json")
                account["save"] = save
                account["saveVersion"] = account.get("saveVersion", 0) + 1
                _save_accounts(data)
                return self._send(200, json.dumps(
                    {"ok": True, "saveVersion": account["saveVersion"]}),
                    "application/json")
        if path == "/api/rooms":
            code, token, side = create_room(body.get("name"))
            return self._send(200, json.dumps(
                {"code": code, "token": token, "side": side}),
                "application/json")
        parts = path.strip("/").split("/")
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "rooms":
            code, action = parts[2].upper(), parts[3]
            if action == "join":
                room, token, error = join_room(code, body.get("name"))
                if error:
                    return self._send(400, json.dumps({"error": error}),
                                      "application/json")
                return self._send(200, json.dumps(
                    {"code": code, "token": token, "side": 1}),
                    "application/json")
            room, side = self._room(code)
            if room is None:
                return
            with ROOMS_LOCK:
                if action == "deck":
                    room["players"][side]["deck"] = body.get("deck")
                elif action == "state":
                    state = body.get("state")
                    if state is None:
                        return self._send(400, json.dumps(
                            {"error": "Missing state."}), "application/json")
                    if body.get("baseVersion") != room["version"]:
                        return self._send(409, json.dumps(
                            {"error": "State changed. Refresh.",
                             "version": room["version"]}),
                            "application/json")
                    # Only the player whose turn just ended, or the host
                    # creating the battle, may upload a new state.
                    current = room["state"]["current"] if room["state"] else 0
                    if room["state"] is not None and current != side:
                        return self._send(403, json.dumps(
                            {"error": "It is not your turn."}),
                            "application/json")
                    room["state"] = state
                else:
                    return self._send(404, json.dumps(
                        {"error": "Unknown room action."}),
                        "application/json")
                room["version"] += 1
                room["updatedAt"] = time.time()
                view = _room_view(room, side)
                view["decks"] = [pl["deck"] for pl in room["players"]]
            return self._send(200, json.dumps(view), "application/json")
        return self._send(404, json.dumps({"error": "not found"}),
                          "application/json")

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
        parts = path.strip("/").split("/")
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "rooms":
            room, side = self._room(parts[2].upper())
            if room is None:
                return
            with ROOMS_LOCK:
                view = _room_view(room, side)
                view["decks"] = [pl["deck"] for pl in room["players"]]
            return self._send(200, json.dumps(view), "application/json")
        if path == "/api/me":
            key, account, data = account_for_token(
                self.headers.get("X-Auth-Token", ""))
            if account is None:
                return self._send(401, json.dumps(
                    {"error": "Sign in first."}), "application/json")
            return self._send(200, json.dumps({
                "username": account["username"],
                "email": account.get("email"),
                "save": account.get("save"),
                "saveVersion": account.get("saveVersion", 0)}),
                "application/json")
        if path == "/api/auth/google/start":
            url = google_start_url()
            if not url:
                return self._send(503,
                    "Sign in with Google is not set up on this server yet.",
                    "text/plain")
            self.send_response(302)
            self.send_header("Location", url)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path == "/api/auth/google/callback":
            query = urllib.parse.parse_qs(
                urllib.parse.urlparse(self.path).query)
            try:
                result, error = google_callback(
                    (query.get("code") or [""])[0],
                    (query.get("state") or [""])[0])
            except Exception as exc:
                result, error = None, "Google sign-in failed: %s" % exc
            if error:
                target = GOOGLE_RETURN_URL + "#google-error=" + \
                    urllib.parse.quote(error)
            else:
                target = GOOGLE_RETURN_URL + "#google-auth=" + \
                    urllib.parse.quote(json.dumps(result))
            self.send_response(302)
            self.send_header("Location", target)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if path == "/api/leaderboard":
            return self._send(200, json.dumps({
                "generatedAt": datetime.now(timezone.utc).isoformat(),
                "players": leaderboard()}), "application/json")
        if path == "/api/games":
            snap = STORE.snapshot or {}
            return self._send(200, json.dumps({
                "generatedAt": snap.get("generatedAt"),
                "games": snap.get("games", [])}), "application/json")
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
