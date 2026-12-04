# Autocross Analyzer - Reference

This document gives the design rules of the autocross analyzer. Read it before you change the recorder, the run format or the analyzer pages. Keep it up to date when you change a rule.

The analyzer is modelled on SoloStorm. The user operates it on an Android tablet in Chrome, often as an installed app.

## 1. Parts

| Part | Location | Function |
|---|---|---|
| AC plugin | `ac-plugin/SimDashUDP/SimDashUDP.py` | Sends one UDP packet per send interval from Assetto Corsa (default 40 Hz). |
| SimDashRelay | `relay/` | Helper program on the gaming PC. It finds the server (UDP broadcast to port 9998) and gets its settings from `POST /relay/heartbeat`. Jobs: AC Rally shared memory to the AC packet over UDP. |
| Recorder | `telemetry/src/game/recorder.go` | Finds the start and the finish of a run. Saves the run as JSON. The same recorder is used for all games. |
| Game parsers | `telemetry/src/game/assetto.go`, `dirt.go`, `forza.go`, `default.go` | Each parser changes its packet into a `Frame` (timer, last lap, stage progress, IDs, sample) for the recorder. |
| Recorder API | `telemetry/src/util/autocross-api.go` | Port 8888: `/autocross/recording/start`, `/stop`, `/status`, `/driver`. |
| Web server | `web-server/server.js`, `web-server/lib/autocross-*.js` | Port 3000. File storage and the `/api/autocross` actions. |
| Analyzer | `web-server/views/autocross.html`, `web-server/src/autocross-*.js` | Map, charts, scrubber, sectors, align mode, live splits. |

Data is in `telemetry/data/autocross/`:

- `courses.json` - the course list. The server keeps `runCount`, `bestTime`, `lastRunAt` (time of the newest run) and `game` (game of the newest run) current from the run files.
- `{courseId}/runs/{runId}.json` - one file for each run.
- `{courseId}/sectors.json` - the sector gates of the course.
- `{courseId}/top10.json` - written by the recorder. The analyzer does not show it.
- `car-names.json`, `track-names.json` - names for the game car and track IDs.
- `drivers.json` - the driver list. The first time, the web server makes it from the drivers of all runs.
- `armed.json` - the recorder state: armed, course, driver, car, class and game.

The class lists of the games are in `web-server/data/games.json` (`classes` of each game). Do not put class names in the code.

## 2. Run format

### 2.1 Time

- Time 0 is the point where the game timer starts (the start line).
- The launch is in the run. Launch samples have negative times. Thus the user can compare a good launch with a bad launch.
- The last sample is the finish. The finish is where the game timer stops.
- `lapTime` is the scratch time from the game. The recorder uses `LastLap` when it is less than 0.25 s from the last timer value. Else it uses the last timer value. Cone penalties are not in `lapTime`.
- The adjusted time is `lapTime + cones × 2 s` (`CONE_PENALTY`).
- A run that did not finish (DNF) has `isValid: false`. Its samples stop where the run stopped, and `lapTime` is the time at that point. The pages show "DNF" as its time and sort it last. It is not in the best times, the top 10 or the live reference. The user can compare its samples with other runs, or delete it.
- In AC, `cones` comes from the cone counter of the plugin (see `ac-plugin/README.md`). The plugin count stops at the finish. The recorder uses the last count that it gets in the run. The user can change the count on the run card.

### 2.2 Fields

The top level has `runId`, `courseId`, `timestamp`, `game`, `lapTime`, `carId`, `trackId`, `cones`, `isValid`, `telemetry` and `statistics`.

`startedAt` is the wall clock at time 0 (RFC 3339, UTC, with ms). The video recording uses it to find the run in the OBS file. Runs from before this field have no `startedAt`.

`video` is optional: `zero` and `finish` (see 5.6), and `state` (`pending` while the video is in OBS or in upload, `ready`, or `error` with `message`).

`dash` is optional: `name` is the dash page that was active when the run started (for example `rally`, the file `views/rally-dash.html`). `data` is the live `/telemetry` JSON of the last packet of the run. It is not the JSON at the run start, because some values grow while the car drives: when the game sends no max RPM, the max RPM comes from the limiter. The video overlay uses `data` for the values that the run samples do not hold, for example the maximum RPM for the shift lights. Runs from before this field have no `dash`.

The user details are optional: `name`, `driver`, `car`, `carClass` and `notes`. The `updateRun` action sets them. An empty value removes the field.

`telemetry` has one array for each channel. All arrays have the same length as `timestamps`.

| Field | Unit | Note |
|---|---|---|
| `timestamps` | s | Negative during the launch. |
| `speed` | mph | `Speed` (m/s) from the packet × 2.23694, for all games. |
| `accel`, `brake`, `clutch` | 0-1 | |
| `handbrake` | 0-1 | Only for the games that send it: Forza (`HandBrake` ÷ 255) and EA WRC (`Handbrake`). DiRT Rally 2.0 and AC do not send it, and their runs have no `handbrake`. |
| `steer` | | |
| `accelX`, `accelY` | g | Lateral and longitudinal. DiRT: `GForceLat`, `GForceLon`. Forza: `AccelerationX`, `AccelerationZ` ÷ 9.81. EA WRC: the world acceleration on the car left and forward directions ÷ 9.81. In DiRT Rally 2.0 and AC runs, `accelX` is positive in a right turn and `accelY` is negative when braking (acceleration, not the force that the driver feels). The sign is not verified for Forza and EA WRC. |
| `posX`, `posY`, `posZ` | m | `posX`/`posY` are the map plane. `posZ` is height. |
| `rpm`, `gear` | | |
| `yawRate` | °/s | |
| `bodySlip` | ° | |
| `wheelSpeed`, `slipAngle`, `slipRatio`, `load`, `suspTravel` | | Objects with `fl`, `fr`, `rl`, `rr` arrays. Only AC fills all of them. DiRT and EA WRC fill `wheelSpeed`. The other channels are 0. |

Optional channels can be missing in old runs. The analyzer must accept a run without them.

### 2.3 Sample rate

- The recorder keeps a maximum of one sample in each 20 ms slot (50 samples/s). The slot is `floor(t / 0.02)`. Do not use a minimum gap between samples, because game frames have uneven spacing and a gap drops too many samples.
- The longest run is 30 minutes (rally stages).
- The web server thins runs for display: 50 samples/s and a maximum of 15000 samples (`reduceSampleRate`, `MAX_DISPLAY_SAMPLES`). Run-card sector times use the same thinned data. Export sends the full data.

## 3. Recorder rules

1. The user arms the recorder in the analyzer. The page uses the game that the dash runs. If no game runs, the user selects a game from the dash game list (`/games`), and the page starts it. The page sends the course ID to `/autocross/recording/start`.
   - A game without a `CurrentLap` field (for example ACC) cannot record. `/status` gives `canRecord: false`, and `/start` fails.
   - Track IDs: AC `TrackId`, Forza Motorsport `TrackOrdinal`. DiRT Rally and EA WRC: the stage length in whole metres (`StageLength`). A stage and its reverse can have the same length, and then they use the same course.
   - When the game sends no live data (game menu, loading), Start shows "Waiting for track". The page polls the live data each 250 ms. When a track or a stage loads, the page selects the course and arms the recorder before the timer starts. Stop cancels the wait.
   - Start uses the selected course when its track ID agrees. Else it uses the course of the track, or makes one. A new stage course gets the name "Stage <length> km". The user can rename it in the "Driver / Car" dialog.
   - A game without a track ID (Forza Horizon) uses the selected course. If no course is selected, the page makes a course with the game name.
   - While armed, `/status` gives the live `trackId`. When it changes and the selected course has a different track ID, the page moves recording to the course of the new track. A course without a track ID (`manual`) stays.
2. When the recorder is armed and the course changes, the page arms it again. New runs go to the new course.
3. While no run is active, the recorder keeps a launch buffer:
   - While the speed is less than 1 mph, it keeps only the last 0.5 s.
   - It keeps a maximum of 30 s.
4. The run starts when the timer changes from 0 to more than 0. Time 0 is `now - timer`. The launch buffer goes into the run with negative times. After the recorder is armed, it waits for the timer to go to 0, so a run in progress is not recorded.
   - Junk timer: a timer that is not a number, is less than 0, or is more than 6 hours (`maxTimer`) is not a run time. DiRT Rally 2.0 sends such a timer at "Return to service area". The DiRT and EA WRC readers drop the packet, so the dash does not show it. The recorder also ignores such a frame from any game.
5. The run ends when the timer goes back to less than 1 s (finish line, next lap or restart). When the timer starts again at once (laps), the next run starts at once.
   - AC, Forza and DiRT set `LastLap` at the finish. If `LastLap` agrees with the last timer value (0.25 s), the run finished. Else the recorder waits 1 s for `LastLap`. If `LastLap` does not change, the run is a restart, and the recorder saves it as a DNF.
6. If the timer goes back by a larger step (rewind), or stops (pause), the sample times follow the game timer again. The recorder removes the samples after the timer value.
7. If the timer does not change for 2 s, the recorder ends the run and removes the frozen samples at the end.
8. Stage games (DiRT Rally, EA WRC) give the stage progress. DiRT: `StageProgress`. EA WRC: `Odometer / StageLength`.
   - The run ends when the progress is 1 or more.
   - Below 98 %, a stopped timer is a pause, and a timer reset is a restart. The recorder saves a restarted run as a DNF.
   - At 98 % or more, if the game stops sending packets for 2 s, the recorder ends the run.
9. The recorder discards a run of less than 5 s. A run that reaches the 30-minute limit is a DNF.
10. If the user disarms the recorder during a run, the recorder discards the run.
    - Armed timeout: when the recorder is armed and gets no game packet for 1 hour (`armedTimeout`), it disarms. The time starts when the recorder is armed, or when the process starts armed. A run in progress is not stopped.
11. A game change disarms the recorder and clears the car and the class. Each game starts a new telemetry process. The process restores the armed state only when `armed.json` has the same game. The user must press Start again.
12. Forza: the recorder ignores packets with `IsRaceOn` 0 (menus and pause).
13. The recorder encodes the run before it opens the file. A failed encode does not leave an empty file.
14. The recorder accepts packets from older plugins that do not send `YawRate` and `BodySlipAngle` (8 bytes shorter). These values are then 0.
15. The recorder gives its current driver, car and class (`/autocross/recording/driver`) to each new run. The page sends a car only when the game sends no car ID.
16. Dash: the web server gives the active dash to the telemetry process at start (`-dash`) and at each dash change (`/autocross/recording/dash`). During the run, the recorder keeps a copy of the live `/telemetry` JSON of each packet; the run gets the last one. The run gets both in `dash`.
17. Class (`carClass`):
    - Forza sends `CarClass` (a number). The web server gives the `classes` list of the game to the telemetry process (`-classes`, names separated by `|`). The number is the index in this list. The class from the game replaces the class that the user set.
    - Other games send no class. The user sets the class in the "Driver / Car" dialog. The dialog shows the `classes` of the game and the recent classes of the game as one-tap buttons.

If the page cannot get the recorder status 10 times (2 s), it shows "Recorder offline" and closes the live overlay.

## 4. Assetto Corsa plugin

- The packet is 226 bytes. The Python format is `'<B i 3f B 3f 4i 5f i f 28f 2f 3f 2i i 2f'`. It must agree with `telemetry/packets/AC_packetformat.dat`.
- The speed fields are in this sequence: km/h (`SpeedKmh`), mph (`SpeedMph`), m/s (`Speed`). The dashboards and the recorder use `Speed` (m/s).
- Yaw rate is `LocalAngularVelocity[1]`, in degrees per second.
- `CarId` and `TrackId` are FNV-1a hashes (31 bits) of the car name and of `track name/layout`. They are the same in each session. Do not use the Python `hash()` function: its value changes each time the game starts.
- Body slip is `atan2(lv.x, lv.z)` in degrees. It is 0 when `lv.z <= 0` or the speed is 2 m/s or less.
- `update_rate_hz` in the plugin settings sets the send rate.
- After you change the plugin, run `ac-plugin/package.sh` to make `SimDashUDP.zip` again. Then copy the plugin to the gaming PC.

## 5. Analyzer features

### 5.1 Runs and sorting

- The user can select a maximum of 6 runs. Each selected run gets a color from the palette `#4a9eff #ff4a4a #4aff4a #ffaa4a #ff4aff #4affff`.
- The most recent run can be purple (`#7d5aff`) ("Keep latest run").
- Sort "Fastest" includes cone penalties. Sort "Scratch" uses `lapTime` only. Sort "Recent" uses the run date. DNF runs have no position and are last.
- The live screen shows the run time in large text. When there is a reference run, it also shows:
  - The time difference to the reference, and a pill with a centre line. The pill fills to the left in green when the driver is ahead, and to the right in red when the driver is behind. The pill is full at 2 s.
  - When the course has sector lines: one small pill for each sector, with its split under it. A sector split is the time difference at the end of the sector minus the time difference at its start: the time gained or lost in that sector only. The sector splits add up to the time difference of the run. The pill of the current sector shows the split so far. The last sector ends at the finish, which has no sector line: its split comes from the final run time when the run is saved. A DNF has no split for its last sector. A sector pill is full at 1 s.
  - A sector pill is green when the driver is faster than the reference in that sector, and red when slower. It is purple when the sector time is faster than the best time of that sector (the best sector time of the valid runs of the reference pool before the run starts).
  - In the current sector, the page compares the split so far plus the gap of the reference to the best sector time, multiplied by the part of the sector that the driver completed. This part comes from the reference distance. At the sector line, the page compares the sector time with the best sector time.
- Ready screen: while armed and before the timer starts, the recorder sets `staged` in `/status` when the car stands still (less than 1 mph) with the timer at 0. This is the countdown of a rally stage or a race start. The flag stays on for 1 s after the last such packet. The page opens the live screen with "Ready" and the time 0:00.000. When `staged` goes off and no run starts, the page closes the screen after 5 s. The games do not send the countdown time, thus the page cannot show it.
- After the finish, the live screen shows the result for 30 s. When no saved run comes in 4 s, the page closes the screen.
- The screen stays on while the recorder waits for a track or is armed (`src/keep-awake.js`). On a secure page (HTTPS), the page uses the Screen Wake Lock API. On plain HTTP, the API is not available. Then a hidden, muted, looping 16×16 black video keeps the screen on. The video needs a tap before it can play; Start is a tap. When a page loads armed, the first tap starts it.
- × closes the live screen for the current run. When the user closes the ready screen, the screen stays closed for the run that follows. During the ready screen or the run, the "Live" button opens it again. At other times, the "Live" button sets the live screen on or off.
- Live reference: the best run of the reference pool. The reference pool is the valid runs of the class of new runs. When no class is set, or the class has no runs, the reference pool is all valid runs of the course. DNF runs are not references.
  - "Live vs selected" (check box in the runs header): the reference is the best of the selected runs. When no valid run is selected, the default reference applies.
- A cone tap changes the count immediately. The page saves 500 ms after the last tap.
- A run tap changes the check box immediately and starts the download of the run. The map and charts update 150 ms after the last tap (`SELECTION_SETTLE_MS`), one time for a series of quick taps. Until then, the card of the run pulses.
- `cumulativeDistance` and `progressAlongPath` in `autocross-track.js` keep their results for each run. Thus a new selection calculates only the new runs. Do not change the arrays that they return.

- Course list: the courses are in groups by game (`game` of the course), with the dash game names. The game with the newest run is first. In a group, the course with the newest run is first. Courses without a game are in "Other". Archived courses are in "Archived", at the end. The course picker shows one row for each game, with the number of courses. A tap on a game shows or hides its courses. When the picker opens, only the game of the selected course is open. The hidden `courseSelector` select holds the list and the selection.
- Run details (✏️ on the run card): name, driver, class, car and notes, in this order. The driver and class lists are the same as in the Driver, Class & Car dialog (with "+ New driver…", the ⋮ menu and "Other…"). The class list uses the game of the run. The tap-outside area does not close this dialog, so that typed notes stay.
- "Delete" at the top right of the run details deletes that run and its video, after a confirmation. It is away from "Save", so that the user does not touch it by mistake.
- "Delete video" (next to "Delete", only for a run with video) deletes the video files of the run and the `video` field, after a confirmation. The run data stays.
- The car of a run is its `car` field. If the run has no `car` field, the car is the name of its game car ID (`car-names.json`), else "Car <ID>".
- In the run details, "Use for all runs with game car ID" saves the car name for the ID and removes the `car` field from the run. If the user clears this box, the car name is only for this run.
- The "Driver / Car" button sets the driver, the class and the car for new runs. The button shows the driver and the class.
  - Driver: a list from `drivers.json`. "+ New driver…" adds a name. The ⋮ menu has "Rename driver" and "Remove driver". Rename changes the name in the list and in all runs of all courses. Remove removes the name from the list only; runs keep their driver.
  - When the recorder is not reachable (no game running), Save keeps the driver, class and car on this device (`recorder_pendingDetails`). The page sends them to the recorder when it is reachable again, or at Start.
  - Class: the game is the game of the recorder, else the game of the dash, else the game of the newest run in the open course. Thus the class list is correct when no game runs. The list has "Any (no class)", the `classes` of the game, the custom classes of the game on this device, and "Other…" for a new class. When the game sends the class (Forza), the list is disabled.
  - Car: a typed name, only when the game sends no car ID. Game car IDs get their names in the run details.
  - Track: the name of the live track ID (for example a rally stage).
  - "Also set the runs since Start": the dialog sets the driver and the class of the runs since Start that have none. Thus the user can drive first and set the details later.
- Start clears the class and the car of new runs, unless the user set them in the dialog while not armed. The driver stays.
- The class filter shows when a run of the course has a class. It lists "All runs", the classes, and "Any" for runs without a class. A class change in the "Driver / Car" dialog selects that class (or "All runs" when the class is cleared). The filter is kept for each course (`classFilter_<courseId>`).
- The driver list is `drivers.json` on the server, the same on all devices.

### 5.2 Sectors

- A sector is a gate on the course: a position, and a direction when it is known. Gates are a maximum of 15 m either side of the centre.
- Automatic sectors (`lib/autocross-auto-sectors.js`, `createSectors` in `lib/autocross-storage.js`):
  - The server makes the first sectors of a course when the course has finished runs and no `sectors.json` file. DNF runs are not used. A course with only DNF runs gets no sectors until a run finishes. It saves the file, so this occurs only one time. The server never replaces sectors that the user changed. An empty file (the user removed all lines) stays empty.
  - First, the server looks for an earlier course with the same track ID that has sectors. If the fastest run passes all of its lines, the new course gets a copy of these lines.
  - If there is no such course, the server makes lines from the 3 fastest runs:
    - Autocross and track: a line just before each large braking zone (a decrease of 8 mph or more for autocross, 10 mph or more for track). Thus a sector is a braking zone and the corners, sweeper or slalom after it, up to the next large braking zone. Each line is at a straight part of the path. The zones that most runs have, and that have the largest decrease in speed, are used first.
    - Rally: lines at random distances along the stage, approximately equal sector lengths.
  - The type of course comes from the fastest run: a closed circuit longer than 45 s is track, an open path longer than 3 km is rally, all other runs are autocross.
  - Number of sectors: autocross, one sector for each 10 s (3 to 8); track, one sector for each 20 s (3 to 6); rally, 6.
- Run files, exports and imports do not contain sector data. Import removes `sectorTimes` and `sectors` from imported runs.
- Sector times come from the run positions, not from the scrubber time. Sectors must not change when the user aligns runs.
- The START line is the launch point, where the data starts. It is not a timing line.
- Sector 1 (S1) starts at time 0, where the game timer starts. The last sector ends at the finish.
- On the map, the line at time 0 has no label: the start of S1 is clear. On a closed course, this line has the label FINISH.
- Each sector line has the label of the sector that starts at it. The first sector line is S2, the second is S3, and so on. The map, the scrubber, the charts and the sector chips use these labels.
- Cones do not add time to a sector. The sector table shows "+1" for each cone.
- Sector marks are white, so that they are different from all run colors.
- The sector statistics table has one column for each run. For each sector it shows: time, entry time, exit time, entry speed, exit speed, average speed, distance, and the average of each shown chart channel that has a `stat`.

### 5.3 Map

- The map draws runs from the slowest to the fastest scratch time. The fastest run is on top. The followed run is on top of all other runs.
- Each car is a dart arrow in the run color. It points in the direction of travel. It is 6 m long in world size, limited to 13-36 px.
- Zoom is a slider, not pinch. The slider is logarithmic, from 0.5 to a zoom that shows approximately 40 m. Thus it is usable on a long rally stage.
- Zoom keeps the screen position of the cars fixed.
- One finger moves the map. The map uses `touch-action: none`, and the page uses `overscroll-behavior: none`. These stop the browser from reloading the page or going back to the game page.

### 5.4 Charts and scrubbing

- On a wide screen (more than 1200 px), the video, map and chart columns fill the height between the header (and the tip bar) and the run list. The page does not scroll. The map redraws when its panel changes size.
- Each chart is 160 px high. The title is on the top-left, on a transparent background.
- Charts show a 5 s window. The cursor stays at the centre and the traces move. The window has empty space before the start and after the finish.
- A sideways drag anywhere in the charts panel moves the time: on a chart, and also between the charts and on their titles and values. Off a chart, the time scale of the first chart applies. A vertical drag scrolls the chart list. A touch flick continues with a deceleration of 0.998 per ms. A drag stops playback.
- The page decides the drag direction (time or page scroll) once, after 8 px.
- The "Timeline" button under the map hides or shows the scrubber timeline. When the timeline is hidden, the map gets its height. The row with ▶, the time and the sector buttons stays. The page keeps this setting on the device (`timelineHidden`). A drag on a chart still moves the time.
- The G channels use smoothing (`smooth: 0.15`).
- Each chart holds only the data from 10 s before to 10 s after its window (`sliceToWindow`). The full data stays in `chart.fullLabels` and in the `full` array of each dataset. Use the full arrays for values at the cursor index. Without this, Chart.js reads all points on each redraw, and long runs become slow.
- Sector lines show on the charts, with labels at the bottom.
- Charts draw runs in the same sequence as the map: the fastest scratch time on top, and the followed run on top of all runs. The values under the cursor stay in a fixed sequence.
- The channel dialog: drag a row to move it. Ctrl/⌘+click or long-press selects more than one row. Then drag the selection as a group. A row moves when the pointer goes into the next row.

### 5.5 Align mode

- The user taps a car on the map. The tap point is the anchor.
- The map shows a ghost arrow at the anchor: a see-through white arrow with a dashed outline.
- Each run gets an offset: `offset = run time at the anchor position - anchor time`. All runs are at the same position at the anchor and then they diverge.
- If a run does not get to the anchor position, its offset uses the furthest point that it got to.
- The time range covers all shifted runs. Playback continues until all arrows get to the finish.
- The gap panel and Time Delta show the gap from the anchor.

### 5.6 Video

- When a selected run has video, the page shows three columns: the videos at the left, the map in the middle and the charts at the right. When no selected run has video, the video column is hidden.
- The video column has one video for each selected run that has video, in the sequence of the runs. Each video has a bar in the run color above it, with ▶, the run and the run time. The column width is set so that three 16:9 videos fill the column height (18 % to 34 % of the page width). The map gets the rest of the width. The list scrolls.
- The "Video" button at the right of the "Timeline" button, under the scrubber, hides or shows the video column. When the column is hidden, the map has its full width again and the videos do not move. The page keeps this setting on the device (`videoPanelHidden`). The button shows only when a selected run has video.
- On a narrow screen (1200 px or less), the videos are one row above the map. The row scrolls.
- `run.video.zero` is the video time at run time 0 (the timer start). `run.video.finish` is the video time at the finish. The page changes run time to video time on a straight line through these two points. Without `finish`, one second of run time is one second of video.
- Each video shows the frame of its run time at the scrubber time. In align mode, each video uses the time of its run (`AutocrossAlign.timeInRun`). Thus all videos show the anchor position at the same moment.
- During a seek, a video gets only the newest position. During playback, the videos play by themselves. A drift of less than 0.5 s changes the playback rate (a maximum of ±25 %). A larger drift causes a seek.
- Before the start or after the end of the clip, a video shows its first or last frame.
- Scrubber playback follows the real time, not a fixed step for each timer tick.
- The "🎥 Video" button in the title bar, next to "Live", sets video recording on or off for new runs. The setting is on the server (`video-settings.json` in the autocross data folder, field `record`), the same on all devices. The default is on. When the button goes off while OBS records, OBS stops at once; the runs in that file still get their video. When OBS is not set up (no `obsHost`), the button is grey, and a tap opens the video settings. The page does not get the OBS password.
- ⚙ next to "🎥 Video" opens the video settings:
  - OBS address, port and password (`video-settings.json`). The page gets only whether a password is set. An empty password field keeps the saved password. "Test" connects to obs-websocket v5 from the server and shows the OBS version and the recording folder, or the error.
  - SimDashRelay connection: PC name, address, version and last heartbeat. A relay without a heartbeat for 30 s is "Not connected". The status updates every 3 s while the dialog is open. The relay jobs that are not for video (AC Rally) do not show here.
  - Each video folder: primary or fallback, and its free space or its problem (not found, drive not mounted, cannot write, full).
- The heartbeat answer holds the relay settings of `relay-settings.json` (AC Rally on or off and packets per second; the defaults when the file does not exist). A key set in `SimDashRelay.ini` wins over these settings.
- The server answers `SIMDASH-DISCOVER 1` on UDP port 9998 (`SIMDASH_DISCOVERY_PORT`) with `SIMDASH-HERE 1 <web port> <server name>`. The container uses host networking, so it gets the broadcasts.
- Video player (`src/autocross-player.js`): ▶ in the bar of a video opens the run video in a window over the page, with the overlay. Normal review and scrubbing have no overlay.
  - The player starts at the scrubber time of the run. When the scrubber is at the start or at the end of the run, the player starts 3 s before the timer start. Play after the end of the video, or more than 3 s after the finish, starts again 3 s before the timer start. It uses `<runId>-hd.mp4`, or the review copy when there is no HD copy.
  - × , Esc, a tap outside the window and the Back button (Android) close the player. The player adds one history entry when it opens, so Back closes it and the page stays.
  - The video clock drives the overlay. Run time = (video time − `zero`) × run time at the finish / (`finish` − `zero`).
  - Dash: the dash page of `run.dash.name`, in an iframe, 40 % of the picture width, bottom centre, on a black panel at 80 % opacity. The page gets a fetch that the player answers: `/telemetry` gives `run.dash.data` with the run sample at the run time (speed, pedals, RPM, gear, clutch, steering, run time; distances count back from the values of `dash.data`). `EngineMaxRpm` is the larger of `dash.data` and the peak RPM of the run. Pedals are 0 to 255 when `dash.data` holds Forza values. `/config` gives the dash of the run, no reload and the default place. The shift light bar of the page does not show. The clock of the dash (the time of day) does not show: the SVG dashes mark it with the class `dash-clock`, and the player gives the dash an empty `getCurrentTime`.
  - Before playback, the dash gets up to 1500 samples of the run one time (in each step, the sample with the highest RPM), so the shift points are learned as at the end of the run.
  - The drawn part of the dash fills the panel: `data-content` of the dash, made larger to hold each element that shows.
  - G-meter in the bottom right corner (7 % of the picture width), on its own panel at 80 % opacity, apart from the dash. It shows the force that the driver feels: braking moves the dot up, a right turn moves it to the left. The player finds the sign of each axis from the run: the lateral sign from `accelX` in the turns of the path, the longitudinal sign from `accelY` when braking. It has three rings, a trail of the last second, and the total g. The outer ring is the 99th percentile of the total g of the run, up to the next 0.5 g (minimum 1.5 g). A point outside the outer ring shows on the ring. The dot is red when braking, green on the throttle, else white.
  - Steering and pedals at the left of the g-meter, on their own panel at 80 % opacity with the same height:
    - Steering wheel (S), when the run has steer values. Full input turns the wheel 450°, as on a 900° wheel. The orange mark is the top of the wheel. Under the wheel: L or R and the input in percent. The games do not use the same steer sign. The player compares the steer with the turns of the path of the run and finds the sign for each run.
    - One bar for each input that the run has (clutch C blue, brake B red, throttle T green, handbrake H orange), 0 to 100 %, with the value under the bar.
  - Mini map at the top right: the full course, or 250 m around the car on a long course. The driven part is in the run color.
  - A run without `dash` shows the g-meter and the map only.
- MP4 export (`lib/video-export.js`): the ⤓ button of the player opens the export panel: Dash, Map, Steering and pedals, and G-meter check boxes, and the seconds before the start and after the finish (default 3, maximum 30). "Make MP4" starts a job on the server; the page asks for its state every second and downloads the file when it is done (`<course>-<class>-<YYYYMMDD>-<HHMMSS>.mp4`, with the car name when the run has no class, and the local date and time of the run). The job continues when the player closes.
  - The server opens `views/autocross-render.html` in a headless Chromium (`CHROME_PATH`), 1280 × 720, with a see-through background. The page draws the same overlay as the player (`AutocrossPlayer.prepareRender`, `renderFrame`), with every run sample (`getRun` with `full`). The map line is the default blue.
  - For each video frame, the server calls `AutocrossRender.frame(videoTime)` and takes a PNG screenshot. ffmpeg puts the PNGs over the video (the HD copy, else the review copy), from `zero` − before to `finish` + after, at the frame rate of the video (maximum 60), H.264 CRF 21, AAC sound when the video has sound.
  - The file is `<runId>-export.mp4` next to the video, with `<runId>-export.mp4.json`. The JSON file holds the settings, the time of the video file, a hash of the run file and a hash of the overlay code (`autocross-player.js`, `autocross-render.js`). The same settings again give the same file at once. A change to the video, the run or the overlay code makes the export out of date: the next export makes a new file. "Delete video" and "Delete" remove it.
  - When the run has an export that is not out of date, the export panel shows its settings, "Download MP4" and "Make again". The check boxes and the seconds start with the settings of that export. "Make again" makes a new file that replaces the earlier file.
  - A video card shows a download button (⤓) at the right of its header when the run has an export that is not out of date (`getVideoExports`). The button downloads the file with the name of the player export.
  - When ffmpeg, ffprobe or Chromium is not on the server, the export stops with the message "<program> is not installed on the Sim-Dash server". `FFMPEG_PATH`, `FFPROBE_PATH` and `CHROME_PATH` set other paths.
  - One export runs at a time; the others wait. A 17.6 s clip takes approximately 13 s on the development PC.
  - The Docker image has ffmpeg and Chromium for this (approximately 900 MB more).
- Play and pause buttons use SVG icons (`src/autocross-icons.js`). Text characters show as color emoji on Android.
- The server sends the video files at `/autocross-video/<courseId>/<runId>.mp4` (`<runId>-hd.mp4` for the player copy). The server accepts range requests, so the page can seek without a download of the full file.
- Video drives: `VIDEO_DIRS` in `docker.sh` is the list of video folders on the host. The first is the primary drive; the others are fallbacks. `docker.sh` mounts each folder that exists at `/video/<n>` and sets `AUTOCROSS_VIDEO_DIRS` (a `:` list). Without a list, the folder is `telemetry/data/autocross-video`.
  - A folder from the list gets new videos only when it has the file `.simdash-video`. A drive that is not mounted leaves an empty mount folder on the main drive without this file, so no video goes to the main drive by mistake. `docker.sh` writes the file in each folder that is not on the drive of `/`. To use a folder on the main drive, make the file yourself.
  - New videos go to the first folder that has the file, can be written and has 2 GB or more free.
  - The server looks for a video in all folders, in the list sequence. The file name and the course folder link a video to its run: `<folder>/<courseId>/<runId>.mp4`. A video moved to another folder of the list, with the same course folder and name, stays linked. The sync points are in the run, not in the video file.
  - A missing video: the video card shows "Video not found". When a folder of the list is not available, the server sends `X-Video-Missing: drive-offline` and the card shows "Video drive not mounted". The run data, map and charts do not change.
  - "Delete video" and "Delete" remove the video files of the run from all folders.
  - A drive mounted after the container starts is not in the container. Mount it (for example in `/etc/fstab` with `nofail`), then restart the container.
- Video recording (`lib/video-recorder.js`, `relay/video.go`):
  - The server reads the recorder status (`RECORDER_STATUS_URL`, default `http://localhost:8888/autocross/recording/status`) every 250 ms.
  - OBS records while the recorder is armed (Start), "🎥 Video" is on and OBS is set up. The server sends `StartRecord` to OBS. It finds the start time of the recording from `GetRecordStatus` (`outputDuration`, the answer with the shortest round trip of three).
  - The recorder writes `startedAt` in each run: the wall clock at timer 0, with ms. A run saved while OBS records goes into the open OBS file (a segment) and gets `video: { state: "pending" }`.
  - When no run is active for 2 s after a run is saved, the server sends `StopRecord`, then `StartRecord`. Thus each file holds the runs since the last file, and laps without a stop stay in one file. Stop and "🎥 Video" off also stop OBS.
  - A file with runs goes on the upload list; a file without runs goes on the delete list (`video-jobs.json` in the autocross data folder). The list stays after a server restart.
  - The heartbeat answer gives SimDashRelay the lists (`video.uploads`, `video.deletes`, `{ id, path }`), and the heartbeat comes every 2 s while the lists are not empty. The relay waits until the file does not grow, then sends it with `PUT /relay/upload?id=<id>`. The server writes it to `<video folder>/.incoming/` and answers with the size it got. The relay deletes the file only when that size is the full size. A failed upload keeps the file; the relay tries again after 30 s and sends the problem in the next heartbeat (`failed`). When no video folder is available, the server refuses the upload (HTTP 507), and the file stays on the gaming PC.
  - The relay reads and deletes only files with a video extension (`.mp4`, `.mkv`, `.mov`, `.flv`) and a full path.
  - For each run in the file, the server cuts two copies to `<video folder>/<courseId>/`:
    - `<runId>-hd.mp4`: the original video and sound, with no new encode (`-c copy`).
    - `<runId>.mp4`: the review copy for the video cards: 480 lines or less, H.264 CRF 28, a key frame every 0.5 s, no sound.
  - Both copies start at the last key frame 15 s or more before the timer start, and end 10 s after the finish (or at the end of the file). Then `run.video` gets `zero`, `finish` and `state: "ready"`. The server deletes the uploaded file after the copies are made.
  - A run without `state` or with `state: "ready"` shows a video card. A run with `pending` or `error` does not. A run deleted, or with its video deleted, before the copies are made gets no copies.
  - When OBS does not start, the page shows "Video not recording: <reason>. The run records without video." at the top right: 3 s after Start, and when a run starts. The server tries to start OBS again every 10 s while the recorder is armed (`getVideoRecorderStatus`).

### 5.7 Scrolling

`autocross-kinetic.js` gives touch momentum scrolling to the chart list and the channel dialog. Mouse and trackpad scrolling stay native.

### 5.8 App install

All pages have a manifest and the `sw.js` service worker. On Android over plain HTTP, Chrome installs the app only when `chrome://flags/#unsafely-treat-insecure-origin-as-secure` contains the server address.

## 6. Test procedure

1. Use the scratch copy of the app on port 3123, not the deployed app on port 3000.
2. Use the CDP harness (`cdp.mjs <url> <steps.mjs> <shotDir>`) with headless Chrome. For touch tests, enable touch emulation.
3. Test on real runs, not only on synthetic runs. Real Assetto Corsa runs are on plex (`plex@172.22.0.4:~/Develop/Sim-Dash/telemetry/data/autocross`). Those runs stop at 60 s because of an old buffer limit.
4. Deploy with `./docker.sh restart`.

On the development PC, a different application uses port 8888. Then the recorder cannot start. Use a mock recorder for browser tests.

## 7. Known limits

- The Forza class orders in `games.json` are not verified in the games. The DiRT Rally 2.0 and EA WRC lists are for one-tap selection only.

- The pages contain the recorder port (8888) as a fixed value.
- There is no protection against path traversal or script injection. The tool is for a private network only.
- `localStorage` errors are not caught (private browsing).
- ACC sends no lap timer, so ACC cannot record runs.
- DiRT Rally and EA WRC send no car ID and no track ID. The stage length is the track ID. Use the "Driver / Car" button for the car and the class.
- Only AC runs are tested with the real game. DiRT, EA WRC and Forza runs are tested only with simulated frames.

## 8. Future work

- Re-arm: if the car drives back to the start without a session reset, record the next attempt. Do not save the drive back.
- Rally: DiRT Rally 2 and EA WRC give stage distance. Use it to align runs by distance.
- Keep new recorder work game-neutral. Each game must only need its own packet parser.
