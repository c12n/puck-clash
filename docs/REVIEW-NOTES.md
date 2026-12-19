# Design review notes

## Gemini 4 Neon (High) - 2026-12-19
Chat: https://gemini.google.com/app/18385faf659c1784
Picker showed Neon with High thinking selected (no literal "Gemini 4 Neon" label).

Adopted:
- 4 Prize Pucks in a 40-card deck, not 6 (deck-out and buried-star problem).
- Player 1 cannot attack on turn 1 (first-turn snowball).
- Max 2 Goalies per deck, Goalie retreat 3, goalie damage reduction
  always lets at least 10 damage through (stall-wall trap).
- No Energy cards in booster packs. Packs are Players, Plays and
  Multiplier attachments only.
- Injured cards stay playable: small HP penalty in battle, 0 fantasy
  points, free injury replacement swap in fantasy. Sick/day-to-day is
  a removable fatigue penalty, not a permanent nerf.
- Loss reward always paid, so the Puck economy cannot soft-lock.
- Fantasy scoring weights: goal 4, assist 2.5, shot 0.5, plus/minus
  0.5; goalie win 4, save 0.2, goal against -1.5, shutout +4.
- AI difficulty from deck quality and decision depth only. No peeking,
  no rigged draws, same salary cap.
- Bayesian shrinkage on small samples (already in the rating formula).
- Saved decks keep a grace buffer if live values move.

Adapted to our value scale (card values run about 10 to 605 Pucks):
deck salary cap and fantasy cap are set from live card values and
checked by the balance simulator instead of copying Gemini's numbers.

## Claude Opus 5.5 Extra
Pending at time of writing.

## Claude Opus 5.5 Extra - 2026-12-19
Chat: https://claude.ai/chat/427a8de8-f583-3a8a-9318-68c8dd353fec
Footer showed "Opus 5.5 Extra".

Adopted:
- Pucks means currency only. Knockouts score Goals, first to 4 Goals.
  Salary is labelled Cap Hit so deck building does not look like spending.
- A Legendary star gives up 2 Goals when Knocked Out, which checks
  star-stacked decks on top of the salary cap.
- Match clock: after 24 rounds, most Goals wins, then most damage dealt.
  No stall wins.
- Goalie fatigue: after 3 straight turns Active, a goalie loses the
  Last Line damage reduction until it retreats.
- Card stats are snapshotted at match start; live updates never change
  a match in progress.
- Fantasy: 1 free trade per round, then Pucks per trade, injury swaps
  always free, lineup locks when a round is simulated.
- No real-money Pucks. Pack odds are disclosed in the app.
- Licensing disclaimer in the README: fan-made, not affiliated, player
  names and stats are factual data, no league or team logos bundled.

Not adopted, with reasons:
- Claude suggested deterministic statuses with no coin flips. Youssef
  asked for random chance mechanics and NHL stats as the RNG, so rolls
  stay, weighted by real percentages and shown in the log.
- Claude's slower pack economy (about a pack per 30 minutes) conflicts
  with Youssef's loop: win Pucks, buy more packs. A Rookie win buys a
  3-card pack.
- Cap Hit in dollars: kept in Pucks at Youssef's direction, labelled
  Cap Hit to avoid the confusion Claude flagged.

Where Claude and Gemini agreed: 4 to 5 prizes/goals not 6, flat
weakness/resistance, no Energy in packs, injured cards stay playable,
small-sample shrinkage, AI difficulty from decisions and deck quality
only, first player cannot attack on turn 1.
