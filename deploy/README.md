# Puck Clash deployment

Production runs the stdlib-only Python server on a Mac mini, exposed
through a Cloudflare Tunnel, with the public name on the c12napps
domain.

- Server: `server/puckclash_server.py`, port 8920
- Sync: every 30 minutes (`PUCKCLASH_SYNC_MINUTES`)
- Data cache: `data/cards.json`, last good snapshot kept on failure
- Public game: https://puckclash.c12napps.com
- Live API: https://puckclash.07051969.xyz/api/cards

## Run it yourself

```bash
python3 server/puckclash_server.py --port 8920
```

## macOS launchd

`com.c12n.puckclash.plist` keeps the server running across reboots.
Copy it to `~/Library/LaunchAgents/`, adjust the paths, then:

```bash
launchctl load ~/Library/LaunchAgents/com.c12n.puckclash.plist
```
