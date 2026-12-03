# Plan: a local homeserver for testing calls

Calls cannot be tested against matrix.org: you need a homeserver that runs a
LiveKit media server, and two accounts. This plan sets one up on this computer
with Docker, in one folder (`dev/calls/`) that anyone can start with one
command. **Status: set up and running** (see `dev/calls/README.md`). The server
side passes the checks in step 3; nothing has been tested with a real call yet.
The configs follow the docs of [lk-jwt-service](https://github.com/element-hq/lk-jwt-service/blob/main/docs/deployment.md)
and [Element Call](https://github.com/element-hq/element-call/blob/main/docs/self_hosting.md).
Two things differed from the plan: the docs describe lk-jwt-service's `main`
branch (application service mode), but its latest release (0.10.0) still wants
the old settings, so the compose file uses the `latest-ci` image; and port 8080
was taken on this PC, so lk-jwt-service is published on 8090.

## What runs

```
 Hearth (alice)  ──┐                         ┌─ Synapse :8008 ──► lk-jwt-service :8080
                   ├── http://localhost ─────┤        (homeserver, app service)  │ makes tokens,
 Element Web (bob) ┘   :8008 / :8081         └─ LiveKit :7880 (signalling)       │ checks rooms
                                                      :7882/udp, :7881/tcp media ◄┘
```

| Container | Image | Port on this PC | Job |
| --- | --- | --- | --- |
| `synapse` | `matrixdotorg/synapse` | 8008 | The homeserver (`localhost`), SQLite, no federation |
| `livekit` | `livekit/livekit-server` | 7880, 7881/tcp, 7882/udp | Media server (SFU) |
| `lk-jwt-service` | `ghcr.io/element-hq/lk-jwt-service` | 8090 (for older clients) | Gives call tokens to room members |
| `element-web` | `vectorim/element-web` | 8081 | The second participant, a known-good client |

`localhost` is a trusted origin for browsers and WebView2, so microphone and
camera work without HTTPS and we need no certificates, domain or reverse proxy.

## Files (`dev/calls/`)

- `docker-compose.yml`: the four containers above on one network.
- `setup.ps1`: first run only. Generates the secrets, writes the config files
  from templates, generates Synapse's base config, starts everything, creates
  `alice` and `bob`. Safe to re-run.
- `livekit.yaml`, `registration.yaml`, `element-config.json`: templates; the
  secrets are filled in by `setup.ps1` into `dev/calls/.data/` (git-ignored).
- `README.md`: start, stop, reset, and the manual test steps below.

### Settings that matter

**Synapse** (`homeserver.yaml`, appended to the generated file):

```yaml
server_name: localhost          # chosen when generating; users are @alice:localhost
app_service_config_files: [/data/registration.yaml]
experimental_features:
  msc3266_enabled: true
  msc4143_enabled: true         # the /rtc/transports endpoint
  msc4222_enabled: true         # state_after in sync
  msc4502_enabled: true
  msc4512_enabled: true
max_event_delay_duration: 24h   # delayed events, so crashed calls end
rc_message: { per_second: 0.5, burst_count: 30 }
rc_delayed_event_mgmt: { per_second: 1, burst_count: 20 }
matrix_rtc:
  transports:
    - type: m.livekit
      url: ws://localhost:7880
    - type: livekit
      url: ws://localhost:7880
      livekit_service_url: http://localhost:8090   # older clients; publish port 8080 too
  advertise_msc4195_stable: true
```

**LiveKit** (`livekit.yaml`): `port: 7880`; media on a single UDP port
(`rtc.udp_port: 7882`) and TCP fallback (`tcp_port: 7881`) so Docker only maps
three ports; `rtc.use_external_ip: false` and `rtc.node_ip: 127.0.0.1`, because
the only clients are on this PC; `room.auto_create: false`; the API key and
webhook pointing at `http://lk-jwt-service:8080/sfu_webhook`.

**lk-jwt-service**: `LIVEKIT_URL=ws://localhost:7880` (must equal Synapse's
transport `url` exactly), `LIVEKIT_HS_SERVER_NAME=localhost`,
`LIVEKIT_CS_API_URL_OVERRIDES=localhost=http://synapse:8008` (there is no
`.well-known` to discover), the registration file mounted, key and secret from
the same generated values as LiveKit.

**Element Web**: `default_server_config` pointing at `http://localhost:8008`,
and the call feature on (checked in step 4).

## Steps

1. **Check Docker.** Docker Desktop 29.9.3 is installed and the daemon answers.
   Ports 8008, 8090, 8081, 7880, 7881 and 7882 must be free.
2. **Write `dev/calls/`** as listed above, and add `dev/calls/.data/` to
   `.gitignore`. One commit.
3. **Pull the images** (about 1 GB, one time) and run `setup.ps1`. Check the
   four things the docs list under "Verify":
   - `curl http://localhost:8090/healthz` is 200;
   - `GET /_matrix/client/v1/rtc/transports` with alice's token returns the
     LiveKit transport;
   - `GET /_matrix/client/v1/rtc/livekit/get_token` shows up in the
     lk-jwt-service log;
   - in Element Web, bob and alice can chat in a room.
4. **Prove the server with a known client first.** Alice in a second browser
   profile (or Element Web in a private window) and bob in Element Web start a
   call and hear each other. If this fails, the problem is the server setup,
   not Hearth. Fix that before testing Hearth.
5. **Then Hearth.** Sign in to Hearth as alice at `http://localhost:8008`, open
   a room bob is in, click the video button, and run the phase 0 checks:
   - the frame loads and `call: asked for` is logged;
   - what `call: refused` lists, if anything;
   - the microphone and camera prompts;
   - audio both ways with bob in Element Web;
   - the frame cannot call Tauri commands;
   - end the call from each side; kill Hearth mid-call and check bob sees alice
     leave (delayed leave event).

## Risks

| Risk | What it looks like | Plan |
| --- | --- | --- |
| Docker Desktop and UDP | A call connects but has no audio | Use TCP 7881 as the fallback; LiveKit supports it. Test with the UDP port first, then without |
| Config drift | A flag or key renamed since the docs I read | The first run is expected to need fixes; the README records the final working state |
| Synapse too old | `rtc/livekit` endpoints missing | The `latest` image is newer than the 1.167 requirement; check the version in step 3 |
| Element Web has no call button | Cannot test the other side | Check its config for the group-call feature, or use Element Call's own standalone page |
| Port already used | Container fails to start | Change the left side of the port mapping in the compose file |

## Effort

About half a day, most of it waiting for images and fixing the first-run
config. After that it is one command to start and one to reset.

## What is left

Step 4 (a call between two Element Web sessions) and step 5 (Hearth), which
need a person with a microphone.
