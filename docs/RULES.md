# Puck Clash rules and balance

Design reviewed by Claude Opus 5.5 Extra and Gemini 4 Neon (High) on
2026-12-19. See REVIEW-NOTES.md for what was adopted and why.

## Core loop
Win matches to earn Pucks. Buy random 3, 5 and 7 card packs. Reveal
the cards, improve the deck under the salary cap, win harder matches.

## Battle
- 40-card deck: 16 players, 14 Shift Energy, up to 10 Play or
  Multiplier cards. Max 2 goalies, one copy of each unique player.
- Cap Hit cap: 2,600 Pucks, players only.
- Opening hand 7, free mulligan with no player. 1 Active, 5 Bench.
- No attacking in the opening round.
- Attach 1 Energy per turn, play 1 Play card per turn, then attack.
- Knock Outs score Goals. First to 4 Goals wins. A Legendary star is
  worth 2 Goals when Knocked Out.
- Weakness and resistance are flat +20 and -20 damage.
- Goalies take 20 less damage (Last Line), always at least 10 gets
  through, and lose the reduction when Fatigued after 3 straight
  turns Active.
- Retreat costs Energy: forwards 1, power and defense 2, goalies 3.
- Match clock: 24 rounds, then most Goals, then most damage dealt.
- Injured: -10 HP, still playable. Sick or day-to-day: first attack
  -10 damage.

## Randomness
- Crypto-secure RNG with rejection sampling for packs, shuffles and
  flips. No modulo bias.
- Pack seed hash is committed before reveal, seed shown after.
- NHL stats set the odds: crit from shooting percentage, save chance
  from save percentage, faceoff draw from faceoff percentage.
  Every Stat Roll is printed in the battle log.
- Fantasy rounds draw goals, assists, shots and saves from real
  per-game rates with Poisson sampling.

## Packs and economy
- 3 cards 60 Pucks, 5 cards 100, 7 cards 140.
- Slot odds: Common 52%, Uncommon 26%, Rare 13%, All-Star 4.5%,
  Legendary 1.5%, EBUG 1%, Multiplier 1.2%, Play 0.8%.
- 5 and 7 card packs guarantee the last slot is Rare or better.
- Pity: All-Star or Legendary guaranteed within 10 packs.
- Rewards: Rookie win 70, Pro 110, All-Star 160, loss 25, daily 50.
- Duplicates sell back for 10% of Cap Hit. Pucks cannot be bought.

## Multiplier cards
One per player, never stacking, discarded after use.
Double Shift 1.5x next attack. Hat Trick Multiplier 2x next attack
on a 50% Stat Roll. Save Multiplier halves next damage taken.
Fantasy Multiplier 1.25x fantasy points for a round. Puck Multiplier
1.5x Pucks on a win.

## Fantasy hockey league
- 3 forwards, 2 defensemen, 1 goalie, 1,500 Puck salary cap.
- Scoring: goal 4, assist 2.5, shot 0.5, plus/minus 0.5. Goalie:
  win 4, save 0.2, goal against -1.5, shutout +4.
- Injured scores 0. Sick or day-to-day may be scratched. EBUG scores 0
  unless he actually plays.
- First trade each round free, then 35 Pucks. Injured swaps free.
- League table against 7 AI managers, same cap and rules.

## Balance evidence
`node tests/test_game.mjs 1000` simulates AI against AI with the live
card pool. At the 2026-12-19 sync: mirror matches split about
57/43 for the first player, a Rookie-salary deck won about 45%
against a Pro deck going first, and a Pro deck won about 54%
against an All-Star deck going first, over about 16 rounds a match.
Difficulty comes from deck quality and AI decisions only.

## Modes (1.1.0)
- Against the CPU: Rookie, Pro and All-Star opponents under the same
  rules and salary cap.
- Practice and training: gentle CPU opponent, a hint on every turn
  from the same best-move logic auto play uses, and a Play Best Move
  button. No Pucks are won or lost.
- Pass and play: two people alternate turns on one device.
- Online: a six-character room code. Each player submits their own
  deck; the host creates the battle; after every action the player
  whose turn it is uploads the new state and the other player polls
  for it. Rooms expire after two hours without activity. An online
  win pays 120 Pucks.
- Auto play: the AI picks the best card and plays your turns at
  All-Star decision quality. It can be turned off mid-match.

## Real games and form RNG (1.1.0)
- The server syncs the NHL scoreboard (recent finals, live games,
  upcoming games) and every rostered player's last five real games.
- Form is Hot, Warm, Steady or Cold, with a capped modifier that
  shifts crit chance for skaters and save chance for goalies.
  The battle log prints the roll, the odds and the form summary.

## Accounts (1.1.0)
- Optional username and password accounts. Passwords are stored as
  PBKDF2-HMAC-SHA256 hashes with per-account salts; session tokens
  are stored only as hashes and expire after 90 days.
- The saved game (Pucks, collection, deck, fantasy league) syncs to
  the server, so it follows the player across devices.
- Guest play needs no account and saves on the device only.
- There is no password recovery.

## 3 on 3 and the actual salary cap (1.2.0)

Matches are 3 on 3. Each side ices 2 forwards, 1 defenseman and
1 goalie, with reserves on the Bench. A deck is 9 forwards,
5 defensemen and 2 goalies. Knocked Out players are replaced from
the Bench by position group; with no replacement, that spot stays
empty. The lone defenseman blocks 10 damage from shots aimed at
the forwards. Line changes swap an on-ice player with a Bench
player from the same position group.

The salary cap is the actual NHL ceiling for the season, controlled
by the server API sync: $104.0M for 2026-27, with a $76.9M floor.
Card cap hits are the players' real contract cap hits in dollars
from the open nhl-contracts dataset (CC0), keyed by NHL player ID
and refreshed every sync. Players with no contract on file get an
estimated cap hit, labelled estimated in the game. The Live NHL tab
shows every team's cap hit total (top 23 contracts) and cap space
against the ceiling. Fantasy uses a $52.0M cap, half the ceiling.

Dark mode and light mode toggle from the header. The choice is
saved on the device.
