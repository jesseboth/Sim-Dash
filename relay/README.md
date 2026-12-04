# SimDashRelay: the Sim-Dash helper on the gaming PC

SimDashRelay runs on the gaming PC, in the background. It has no window. It does jobs for Sim-Dash that
must run on the gaming PC. Each job has its own section in `SimDashRelay.ini` and can be on or off.

| Job | Section | What it does |
|---|---|---|
| AC Rally telemetry | `[acrally]` | AC Rally does not send UDP telemetry. The relay reads the shared memory of AC Rally and sends it to Sim-Dash over UDP. The packet is the same as the packet of the SimDashUDP Assetto Corsa plugin. |
| Run video upload | (none) | Sim-Dash controls OBS. After the runs, the relay uploads each OBS recording to the Sim-Dash server and deletes it from the gaming PC. |

## Installation

1. Copy `dist/SimDashRelay.exe` to a folder on the gaming PC, for example `C:\SimDashRelay`.
2. Start `SimDashRelay.exe`. It writes `SimDashRelay.ini` in the same folder and finds the Sim-Dash server
   on the network.
3. On the Sim-Dash autocross page, tap ⚙ next to 🎥 Video. The SimDashRelay line shows "Connected" with the
   name of the gaming PC.
4. To start the relay with Windows, open a command prompt in the folder and type:
   `SimDashRelay.exe -autostart on`
   To stop this, type `SimDashRelay.exe -autostart off`.

## How the relay finds Sim-Dash

The relay uses the first item that gives a server:

1. `address` in the `[server]` section of `SimDashRelay.ini`.
2. A network search: the relay sends `SIMDASH-DISCOVER 1` as a UDP broadcast to port 9998 on each network
   adapter. The Sim-Dash server answers with its web port and name.
3. The last server that it found (`SimDashRelay-server.txt`).

When no server answers, the relay tries again every 10 s. Then every 10 s the relay sends its status to
`POST /relay/heartbeat`. The answer holds the relay settings from Sim-Dash. A change on the page applies in
10 s or less, without a restart. After three failed heartbeats, the relay searches for the server again.
When the server is not available, the relay keeps the last settings.

## Settings

Sim-Dash sends the relay settings with each heartbeat (`relay-settings.json` on the server; the defaults
when it does not exist). Use `SimDashRelay.ini` only to override them: a setting in the ini is always
used. The file that the relay writes sets nothing:

```ini
[server]
; Sim-Dash server: ip or ip:port (web port, default 3000). Empty: the relay finds the server.
address =

[acrally]
; enabled = true
; Address and UDP port of Sim-Dash telemetry. Default: the Sim-Dash server, port 20778.
; ip = 192.168.4.199
; port = 20778
; rate_hz = 60
```

A `SimDashRelay.ini` from an earlier relay has no sections. Its keys are the `[acrally]` keys, so it
continues to work. Remove the keys that Sim-Dash must set.

### AC Rally telemetry

- In Sim-Dash, select **Assetto Corsa > Assetto Corsa Rally**.
- The relay sends data only while AC Rally drives (not in menus and not when paused).
- The log shows the job status, for example "AC Rally: sending to 192.168.4.199:20778 at 60 Hz".

### Run video upload

- Sim-Dash tells the relay which OBS files to upload (files with runs) and which to delete (files without
  runs). The relay gets the list with each heartbeat.
- The relay deletes a file only after the server confirms that it has the full file. When the upload
  fails, or the server has no video drive, the file stays and the relay tries again after 30 s.
- The relay reads and deletes only video files (`.mp4`, `.mkv`, `.mov`, `.flv`).
- The log shows each upload, for example "Video: uploaded C:\SimDashVideo\2026-12-05 10-00-00.mkv
  (120.5 MB in 3s) and deleted it".

## Troubleshooting

`SimDashRelay.log` in the same folder shows the status. To get more data, start the relay with `-debug`:

- AC Rally: the log shows RPM, gear, speed, timer and pedal values every second.
- AC Rally: the relay writes the raw memory pages to `SimDashRelay-physics.bin`, `-graphics.bin` and
  `-static.bin` one time.

- No server found: make sure that the Sim-Dash server accepts UDP port 9998 (firewall), or set `address`
  in `[server]`.

Only one relay can run at a time.

## Build

`./build.sh` (needs Go). It runs the tests, then makes `dist/SimDashRelay.exe`.

## Code

- `main_windows.go`: start, settings file, start with Windows, one relay at a time. It starts the jobs.
- `config.go`: reads `SimDashRelay.ini`.
- `state.go`: the settings in use (ini, else Sim-Dash, else default) and the job status.
- `discovery.go`: the network search for the server.
- `link.go`: finds the server and sends the heartbeat.
- `acrally_windows.go`: the AC Rally job (shared memory pages, send loop).
- `packet.go`: the AC packet from the AC Rally pages.
