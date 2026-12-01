# SimDashRelay: Assetto Corsa Rally telemetry

AC Rally does not send UDP telemetry. SimDashRelay reads the shared memory of AC Rally on the gaming PC
and sends it to Sim-Dash over UDP. The packet is the same as the packet of the SimDashUDP Assetto Corsa plugin.

SimDashRelay runs in the background. It has no window.

## Installation

1. Copy `dist/SimDashRelay.exe` to a folder on the gaming PC, for example `C:\SimDashRelay`.
2. Start `SimDashRelay.exe` one time. It writes `SimDashRelay.ini` in the same folder.
3. Make sure that `ip` and `port` in `SimDashRelay.ini` are the address of the Sim-Dash server and its UDP port.
   Then stop the relay in Task Manager and start it again.
4. To start the relay with Windows, open a command prompt in the folder and type:
   `SimDashRelay.exe -autostart on`
   To stop this, type `SimDashRelay.exe -autostart off`.
5. In Sim-Dash, select **Assetto Corsa > Assetto Corsa Rally**.

The relay sends data only while AC Rally drives (not in menus and not when paused).

## Troubleshooting

`SimDashRelay.log` in the same folder shows the status. To get more data, start the relay with `-debug`:

- The log shows RPM, gear, speed, timer and pedal values every second.
- The relay writes the raw memory pages to `SimDashRelay-physics.bin`, `-graphics.bin` and `-static.bin` one time.

Only one relay can run at a time.

## Build

`./build.sh` (needs Go). The output is `dist/SimDashRelay.exe`.
