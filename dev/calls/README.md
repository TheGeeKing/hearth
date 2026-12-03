# Local call-testing server

Synapse + LiveKit + lk-jwt-service + Element Web in Docker, on `localhost`, for
trying Hearth's calls. Plan and background: [docs/calls-test-setup.md](../../docs/calls-test-setup.md).

```powershell
pwsh dev/calls/setup.ps1        # first run, and to start again
docker compose -f dev/calls/docker-compose.yml down       # stop
docker compose -f dev/calls/docker-compose.yml down -v    # stop, then delete dev/calls/.data to start over
```

| What | Where |
| --- | --- |
| Homeserver (`@alice:localhost`, `@bob:localhost`) | http://localhost:8008 |
| Element Web, for the other side of a call | http://localhost:8081 |
| Passwords | `dev/calls/.data/secrets.json` (not committed) |

Ports used on this PC: 8008, 8081, 8090, 7880, 7881, 7882/udp.
