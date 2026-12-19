<p align="center"><img src="web/icon.svg" width="120" alt="Puck Clash icon"></p>

<h1 align="center">Puck Clash</h1>

<p align="center">Hockey trading card game | Fantasy hockey league | Live NHL stats, trades, injuries and sickness</p>

<p align="center">
  <img src="https://img.shields.io/badge/platform-Web%20%7C%20iOS%20%7C%20Android-blue" alt="Platform">
  <img src="https://img.shields.io/github/v/release/c12n/puck-clash" alt="Latest release">
  <img src="https://img.shields.io/github/downloads/c12n/puck-clash/total" alt="Downloads">
  <img src="https://img.shields.io/badge/license-MIT-green" alt="License">
</p>

<p align="center">
  🏒 <a href="https://puckclash.c12napps.com">Play in your browser</a> |
  📥 <a href="https://github.com/c12n/puck-clash/releases">Download IPA and APK</a> |
  🐛 <a href="https://github.com/c12n/puck-clash/issues">Report an issue</a>
</p>

**Version 1.2.4** | Every player on all 32 NHL teams, plus all 33 emergency backup goalies

Win matches to earn **Pucks**. Spend Pucks on random **3, 5 and 7 card packs** and see what you pulled. Build a deck under the salary cap, attach Multiplier cards, and play a fantasy hockey league scored from real NHL stats. Card stats, teams after trades, injury and sickness status all auto-update from live NHL data.

| Feature | What it does |
|---|---|
| **Live NHL cards** | Every player on all 32 teams, generated from live NHL stats. Ratings, HP, attacks and Cap Hit move as the season moves. |
| **Emergency backup goalies** | All 33 designated EBUGs, wearing No. 00. Montreal has two. An EBUG in your deck gets an Emergency Call-Up when your goalie is Knocked Out. |
| **Trades, injuries, sickness** | A traded player's card moves to his new team on the next sync. Injured players stay playable at -10 HP and score 0 in fantasy. Sick and day-to-day players take a first-attack penalty and may be scratched. |
| **Card packs** | Random 3, 5 and 7 card packs bought with Pucks you win. Tap each card to reveal it. Odds are disclosed in the game, with a pity guarantee for All-Star or better. |
| **Multiplier cards** | Attachable cards: Double Shift, Hat Trick Multiplier, Save Multiplier, Fantasy Multiplier and Puck Multiplier. One per player, never stacking. |
| **Balanced battles** | 40-card decks, 4 Goals to win, Legendary stars worth 2 Goals, salary cap, flat weakness and resistance, goalie fatigue, and a match clock. CPU players use the same rules and cap with no rigged draws. |
| **Advanced RNG** | Crypto-secure unbiased rolls for packs, shuffles and flips. Pack openings commit a hash of the roll seed before the reveal and show the seed after. |
| **NHL stats as RNG** | Crit chance comes from shooting percentage, save chance from save percentage, faceoff draws from faceoff percentage. Every Stat Roll is shown in the battle log. |
| **Play people and CPU players** | Rookie, Pro and All-Star CPU opponents, pass and play for two people on one device, and online rooms with a shareable code. |
| **Practice and auto play** | Training matches explain every turn and can play the best move for you. Auto play lets the AI pick the best card and play your turns. |
| **Real games and form** | Live scores, recent finals and each player's last five real games feed the RNG. Hot players crit and save more often; cold players do so less often. |
| **Accounts** | Optional accounts with username, email and password, Sign in with Google, or Play as guest. Saves follow you on every device, stored encrypted on the server. Leaderboard ranks account players. |
| **Liquid Glass and Material 3 Expressive** | Glass surfaces with backdrop blur throughout, native Liquid Glass on iOS 26 and later, and a Material 3 Expressive theme with dynamic colour on Android. |
| **Fantasy hockey league** | Draft 3 forwards, 2 defensemen and 1 goalie under a salary cap. Score from real NHL stats against 7 CPU managers. First trade each round is free, injured swaps are always free. |

## Play

Open [puckclash.c12napps.com](https://puckclash.c12napps.com) in any browser. No account is needed to play. Guests save on their device; with an account, your collection, Pucks, deck and fantasy league save to the self-hosted homelab backend and follow you across devices.

## Installation

### iOS (sideload IPA)

1. Download `PuckClash-1.2.4.ipa` from [Releases](https://github.com/c12n/puck-clash/releases).
2. Sideload it with Feather, AltStore, SideStore or your signing tool of choice.
3. Requires iOS 17 or later. The game is bundled for offline play and fetches live NHL data when online.

### Android (APK)

1. Download `PuckClash-1.2.4.apk` from [Releases](https://github.com/c12n/puck-clash/releases).
2. Install it, allowing installs from your browser or file manager if asked.
3. Requires Android 8.0 or later.

## How to play

1. **Win Pucks.** Beat the Rookie, Pro and All-Star CPU players to earn Pucks. Even a loss pays, so you can never get stuck.
2. **Open packs.** 3 cards for 60 Pucks, 5 for 100, 7 for 140. Tap each card to reveal what you pulled.
3. **Build your deck.** 16 players, 14 Shift Energy, up to 10 Play or Multiplier cards, under a 2,600 Puck Cap Hit. Max 2 goalies, one copy of each player.
4. **Battle.** One Active player, up to 5 on the Bench. Attach 1 Energy per turn, play 1 Play card, then attack. Knock Out opposing players to score Goals. First to 4 Goals wins.
5. **Fantasy.** Draft under the 1,500 Puck cap and play rounds against 7 CPU managers, scored from real NHL per-game rates.
6. **Play people.** Pass and play on one device, or create an online room and share the code. New to the game? Start with practice mode, and turn on auto play any time to watch the AI pick the best card.

Full rules and a step-by-step guide are in the game on the How to play tab, and in [docs/RULES.md](docs/RULES.md).

## Live data

The self-hosted server syncs every 30 minutes:

| Data | Source |
|---|---|
| Teams, standings, rosters, player stats | NHL web API (`api-web.nhle.com`) |
| Injury, sickness and day-to-day status | ESPN public NHL injuries feed |
| Transactions and trades | ESPN public NHL transactions feed, plus roster changes from the NHL API |
| Emergency backup goalies | NHL.com published EBUG list for the season |
| Real games, live scores and player form | NHL web API scoreboard and each player's last five games |

A failed sync keeps the last good snapshot, so the game never loses its card pool.

## Self-hosting

The server is one Python file with no dependencies:

```bash
python3 server/puckclash_server.py --port 8920
```

Then open `http://localhost:8920`. Useful endpoints: `/api/health`, `/api/cards`, `/api/games`, `/api/transactions`, `/api/history`, plus account and online-room endpoints under `/api/auth` and `/api/rooms`. Set `PUCKCLASH_SYNC_MINUTES` to change the sync interval and `PUCKCLASH_DATA` to choose where snapshots and accounts are stored. Production runs on a ZimaOS homelab; see [deploy/README.md](deploy/README.md).

## Building from source

| Part | Command |
|---|---|
| Tests and balance sim | `node tests/test_game.mjs 1000` |
| iOS | Open `ios/PuckClash.xcodeproj` in Xcode, or build unsigned for sideloading |
| Android | `cd android && gradle :app:assembleRelease` |
| Web | Serve `web/` with the Python server above |

The web game, iOS app and Android app all share one game core in `web/game.js`, so rules and balance are identical everywhere.

## Privacy

No tracking and no ads. Guest saves live in your browser or app storage on your device. If you create an account, the server stores your username, a salted password hash (never the password), and your saved game. Accounts are stored encrypted at rest on the server (AES-256-GCM), never as plaintext. Forgot your password? Recover with your username, email and the recovery code shown at sign-up. Pucks are earned in the game only and cannot be bought with real money.

## FAQ

**Is this affiliated with the NHL or Pokémon?**
No. Puck Clash is a fan-made game. It is not affiliated with the NHL, any NHL team, the NHLPA, Nintendo, Creatures Inc. or GAME FREAK. Player names and statistics are factual data. No league or team logos are bundled.

**Why did my player's team or rating change?**
Because the real NHL changed. Trades, injuries, sickness and hot or cold streaks auto-update on every sync. Card stats are snapshotted when a match starts, so a live update never changes a match in progress.

**Can I buy Pucks?**
No. Pucks are won in matches and fantasy rounds, then spent on packs and trades.

**How do I know pack rolls are fair?**
Odds are printed in the game. Each pack is rolled from one crypto-secure seed. The app shows a SHA-256 hash commitment of the seed before you reveal, and the seed itself after, so the exact rolls can be reproduced.

## License

MIT. Copyright (c) 2026 c12n Apps. See [LICENSE](LICENSE).
