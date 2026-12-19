# Puck Clash deployment

Production runs the stdlib-only Python server on the ZimaOS homelab,
exposed through a Cloudflare Tunnel. The public game name is on the
c12napps domain; the live API and accounts live on the homelab.

- Server: `server/puckclash_server.py`, port 8920
- Homelab path: `/media/ZimaOS-HD/AppData/puck-clash`
- Start and watchdog: `run.sh` in that folder, run at boot and every
  5 minutes by cron; it starts the server only if the health check
  fails
- Sync: every 30 minutes (`PUCKCLASH_SYNC_MINUTES`), including real
  games, live scores and each player's last-five-games form
- Data: `data/cards.json` (last good snapshot kept on failure) and
  `data/accounts.json` (usernames, salted password hashes, saves)
- Public game: https://puckclash.c12napps.com
- Live API: https://puckclash.07051969.xyz/api/cards

## Run it yourself

```bash
python3 server/puckclash_server.py --port 8920
```

Set `PUCKCLASH_DATA` to store snapshots and accounts somewhere else.

## macOS launchd (alternative)

`com.c12n.puckclash.plist` keeps the server running across reboots
on a Mac. Copy it to `~/Library/LaunchAgents/`, adjust the paths,
then:

```bash
launchctl load ~/Library/LaunchAgents/com.c12n.puckclash.plist
```
