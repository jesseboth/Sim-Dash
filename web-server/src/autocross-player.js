// Video player window with the overlay: the dash page that was active for the run, a mini map,
// pedal bars and a g-meter. The video clock drives the overlay: each video frame gives a run time, and the
// dash gets the run sample at that time in place of the live /telemetry data.
// Render mode (autocross-render.html) draws the same overlay without the window, one frame at a
// time, for the MP4 export.
const AutocrossPlayer = (function () {
    const LEAD_IN = 3;              // s of video before the timer start
    const PREFEED_FRAMES = 1500;    // run samples given to the dash before playback
    const TRAIL_SECONDS = 1;        // g-meter trail
    const MAP_WINDOW = 250;         // m: radius of the mini map around the car on a long track
    const DASH_NAME = /^[a-z0-9-]+$/;

    let root = null;
    let view = null;
    let stage = null;
    let video = null;
    let dashFrame = null;
    let dashWin = null;
    let gCanvas = null;
    let pedalCanvas = null;
    let mapCanvas = null;
    let seek = null;
    let timeText = null;
    let playBtn = null;
    let run = null;
    let frames = null;      // per-run cache: { template, peakRpm, inputScale, dist, distEnd, bounds }
    let currentFrame = null;
    let dashAspect = 2.2;   // width / height of the drawn part of the dash
    let dashPart = null;    // drawn part of the dash as fractions of its frame, measured once
    let dashName = null;
    let renderSize = null;  // render mode: { width, height } of the frame
    let loopId = 0;

    const MPH_TO_MPS = 1 / 2.23694;

    // --- Time mapping: video time <-> run time ---
    function runEnd(r) {
        const ts = r.telemetry.timestamps;
        return ts[ts.length - 1] || 0;
    }

    function videoToRun(r, vt) {
        const { zero, finish } = r.video;
        const end = runEnd(r);
        if (Number.isFinite(finish) && finish > zero && end > 0) return (vt - zero) * end / (finish - zero);
        return vt - zero;
    }

    function runToVideo(r, t) {
        const { zero, finish } = r.video;
        const end = runEnd(r);
        if (Number.isFinite(finish) && finish > zero && end > 0) return zero + t * (finish - zero) / end;
        return zero + t;
    }

    // Index of the last sample at or before t
    function sampleIndex(ts, t) {
        let lo = 0, hi = ts.length - 1;
        if (t <= ts[0]) return 0;
        if (t >= ts[hi]) return hi;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (ts[mid] <= t) lo = mid;
            else hi = mid;
        }
        return lo;
    }

    function lerpChannel(arr, i, f) {
        if (!arr || !arr.length) return undefined;
        const a = arr[i], b = arr[Math.min(i + 1, arr.length - 1)];
        return a + (b - a) * f;
    }

    // --- Dash frames from the run samples ---
    function prepare(r) {
        const tel = r.telemetry;
        const template = r.dash?.data && typeof r.dash.data === 'object' ? { ...r.dash.data } : {};
        const peakRpm = tel.rpm?.length ? Math.max(...tel.rpm) : 0;
        // A run without the dash data: values that the run samples give
        if (!Number.isFinite(template.GearMax) && tel.gear?.length) template.GearMax = Math.max(...tel.gear);
        if (!Number.isFinite(template.EngineIdleRpm) && tel.rpm?.length) {
            template.EngineIdleRpm = Math.min(...tel.rpm.filter(v => v > 0)) || 0;
        }
        // Forza sends the pedals as 0 to 255; the run samples hold 0 to 1
        const inputScale = ['Accel', 'Brake', 'Clutch', 'HandBrake'].some(k => template[k] > 1.001)
            || 'CarOrdinal' in template ? 255 : 1;
        const dist = AutocrossTrack.cumulativeDistance(tel.posX, tel.posY);
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < tel.posX.length; i++) {
            minX = Math.min(minX, tel.posX[i]); maxX = Math.max(maxX, tel.posX[i]);
            minY = Math.min(minY, tel.posY[i]); maxY = Math.max(maxY, tel.posY[i]);
        }
        return { template, peakRpm, inputScale, dist, distEnd: dist[dist.length - 1] || 0,
            bounds: { minX, maxX, minY, maxY }, steerSign: steerSignOf(tel), gMax: gScaleOf(tel), gSign: gSignOf(tel) };
    }

    // G-meter scale: the 99th percentile of the run's total g, up to the next 0.5 g, 1.5 g minimum
    function gScaleOf(tel) {
        if (!tel.accelX?.length) return 1.5;
        const g = tel.accelX.map((x, i) => Math.hypot(x, tel.accelY[i] || 0)).sort((a, b) => a - b);
        const p99 = g[Math.floor(g.length * 0.99)] || 0;
        return Math.max(1.5, Math.ceil(p99 * 2) / 2);
    }

    // Path turn at sample i: > 0 left, < 0 right, 0 when not clear
    function turnAt(X, Y, i) {
        const ax = X[i] - X[i - 10], ay = Y[i] - Y[i - 10];
        const bx = X[i + 10] - X[i], by = Y[i + 10] - Y[i];
        const cross = ax * by - ay * bx;
        return Math.hypot(ax, ay) < 1 || Math.abs(cross) < 0.05 ? 0 : cross;
    }

    // The g-meter shows the force that the driver feels: braking up, a right turn to the left.
    // The games send the acceleration; the run data gives the sign of each axis.
    function gSignOf(tel) {
        const { posX: X, posY: Y, accelX: AX, accelY: AY, brake: B, speed: S } = tel;
        const sign = { x: -1, y: 1 };
        if (!AX?.length) return sign;
        let side = 0;
        for (let i = 10; i < X.length - 10; i += 5) {
            const turn = turnAt(X, Y, i);
            if (turn && Math.abs(AX[i]) > 0.2) side += turn < 0 ? AX[i] : -AX[i];
        }
        if (side) sign.x = side > 0 ? -1 : 1;
        let braking = 0;
        if (B?.length) {
            for (let i = 0; i < AY.length; i++) if (B[i] > 0.5 && (S?.[i] ?? 99) > 15) braking += AY[i];
        }
        if (braking) sign.y = braking < 0 ? 1 : -1;
        return sign;
    }

    // The games do not agree on the steer sign. Compare the steer with the turns of the path:
    // gives 1 when a positive steer is a right turn, else -1.
    function steerSignOf(tel) {
        const { posX: X, posY: Y, steer: S } = tel;
        if (!S?.length) return 1;
        let votes = 0;
        for (let i = 10; i < X.length - 10; i += 5) {
            if (Math.abs(S[i]) < 0.1) continue;
            const turn = turnAt(X, Y, i);
            if (turn) votes += (turn > 0) === (S[i] > 0) ? 1 : -1;
        }
        return votes > 0 ? -1 : 1;
    }

    // The /telemetry JSON for run time t: the last live JSON of the run, with the run values at t
    function dashFrameAt(t) {
        const tel = run.telemetry;
        const ts = tel.timestamps;
        const tc = Math.max(0, Math.min(t, runEnd(run)));
        const i = sampleIndex(ts, tc);
        const span = (ts[i + 1] ?? ts[i]) - ts[i];
        const f = span > 0 ? Math.min(1, (tc - ts[i]) / span) : 0;
        const { template, peakRpm, inputScale, dist, distEnd } = frames;
        const driven = lerpChannel(dist, i, f);
        const toEnd = distEnd - driven;

        const frame = {
            ...template,
            IsRaceOn: 1,
            Speed: lerpChannel(tel.speed, i, f) * MPH_TO_MPS,
            Accel: (lerpChannel(tel.accel, i, f) || 0) * inputScale,
            Brake: (lerpChannel(tel.brake, i, f) || 0) * inputScale,
            HandBrake: 0,
            CurrentLap: tc,
            CurrentTime: tc,
            LastLap: tc,
            Split: dashWin?.invalidSplit,
            GearNeutral: 0,
            GearReverse: -1,
            SurfaceRumbleFrontLeft: 0, SurfaceRumbleFrontRight: 0, SurfaceRumbleRearLeft: 0, SurfaceRumbleRearRight: 0,
        };
        if (tel.clutch?.length) frame.Clutch = lerpChannel(tel.clutch, i, f) * inputScale;
        if (tel.handbrake?.length) frame.HandBrake = lerpChannel(tel.handbrake, i, f) * inputScale;
        if (tel.steer?.length) frame.Steer = lerpChannel(tel.steer, i, f);
        if (tel.rpm?.length) frame.CurrentEngineRpm = Math.round(lerpChannel(tel.rpm, i, f));
        if (tel.gear?.length) frame.Gear = tel.gear[f > 0.5 ? Math.min(i + 1, ts.length - 1) : i];
        // The game max RPM, or the limiter (peak RPM of the run) when the game sends none or less
        frame.EngineMaxRpm = Math.max(Number(template.EngineMaxRpm) || 0, peakRpm) || undefined;
        // Distances end at the values of the last live JSON
        for (const key of ['DistanceTraveled', 'Odometer']) {
            if (Number.isFinite(template[key])) frame[key] = Math.max(0.1, template[key] - toEnd);
        }
        if (template.StageLength > 0 && template.StageProgress > 0) {
            frame.StageProgress = Math.max(0.0001, template.StageProgress - toEnd / template.StageLength);
        }
        return frame;
    }

    // --- Dash iframe ---
    // The dash page loads with a fetch that the player answers, so it never shows live data
    // The dash of the run. A run from before the dash was saved, with RPM and gear: the dash in use now.
    async function dashOfRun(r) {
        if (r.dash?.name) return r.dash.name;
        if (!r.telemetry.rpm?.length || !r.telemetry.gear?.length) return null;
        try {
            const res = await fetch('/config', { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ dash: 'get' }) });
            return (await res.json())?.dash?.return || null;
        } catch {
            return null;
        }
    }

    async function loadDash(name) {
        if (!name || !DASH_NAME.test(name)) return false;
        dashName = name;
        let html;
        try {
            const res = await fetch(`/${name}-dash.html`);
            if (!res.ok) return false;
            html = await res.text();
        } catch {
            return false;
        }
        const hook = `<base href="/"><script>
            (function () {
                const realFetch = window.fetch.bind(window);
                window.fetch = (url, opts) => parent.AutocrossPlayer.dashFetch(String(url), opts, realFetch);
            })();
        </script><style>
            html { overflow: hidden !important; height: 100% !important; }
            body { overflow: visible !important; height: 100% !important; margin: 0 !important; }
            html, body { background: transparent !important; }
            #shift-light-container { display: none !important; }
            .dash-clock { visibility: hidden !important; }
        </style>`;
        html = html.replace(/<head[^>]*>/i, m => m + hook);
        return new Promise(resolve => {
            dashFrame.onload = () => {
                dashWin = dashFrame.contentWindow;
                // The time of day does not show: it is not the time of the run
                if (typeof dashWin.getCurrentTime === 'function') dashWin.getCurrentTime = () => '';
                // The drawn part of the dash fills the frame. The page places itself on every
                // resize; this listener runs after it.
                dashWin.placeDash = fitDash;
                dashWin.addEventListener('resize', fitDash);
                const fonts = dashWin.document.fonts?.ready || Promise.resolve();
                fonts.then(() => {
                    fitDash();
                    resolve(true);
                });
            };
            dashFrame.srcdoc = html;
        });
    }

    // Answers for the fetch calls of the dash page
    function dashFetch(url, opts, realFetch) {
        const json = body => Promise.resolve(new Response(JSON.stringify(body),
            { headers: { 'Content-Type': 'application/json' } }));
        if (url.includes(':8888/telemetry')) return json(currentFrame);
        if (url.includes('/telemetrytype')) return json({ type: 'replay' });
        if (url.includes('/odometer')) return realFetch(url, opts);
        if (url.endsWith('/config')) {
            // The shift light setting of the user; the dash of the run; no reload; the default place
            return realFetch(url, opts).then(r => r.json()).then(data => {
                if (data.dash) data.dash.return = dashName;
                if (data.refresh) data.refresh.return = { refresh: false };
                if (data.scale) data.scale.return = { top: 0, zoom: 100 };
                return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
            });
        }
        return realFetch(url, opts);
    }

    // The drawn part of the dash as fractions of its frame: data-content, made larger to hold
    // every element that shows (text can reach past data-content)
    function drawnPart(el, r) {
        const f = (el.dataset.content || '0 0 1 1').split(/\s+/).map(Number);
        let x0 = r.left + f[0] * r.width, y0 = r.top + f[1] * r.height;
        let x1 = r.left + f[2] * r.width, y1 = r.top + f[3] * r.height;
        for (const node of el.querySelectorAll('*')) {
            if (node.closest('svg') && node.tagName.toLowerCase() !== 'svg') continue;
            if (node.childElementCount && node.tagName.toLowerCase() !== 'svg') continue;
            const b = node.getBoundingClientRect();
            if (!b.width || !b.height || dashWin.getComputedStyle(node).visibility === 'hidden') continue;
            x0 = Math.min(x0, b.left); y0 = Math.min(y0, b.top);
            x1 = Math.max(x1, b.right); y1 = Math.max(y1, b.bottom);
        }
        return [(x0 - r.left) / r.width, (y0 - r.top) / r.height, (x1 - r.left) / r.width, (y1 - r.top) / r.height];
    }

    // Scale the drawn part of the dash to fill the iframe. The drawn part is measured one time
    // after the prefeed, so the size does not change while the values change.
    function fitDash() {
        const doc = dashWin?.document;
        const el = doc?.querySelector('body > .size, body > #all');
        if (!el) return;
        el.style.transform = 'none';
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height) return;
        if (!dashPart) dashPart = drawnPart(el, r);
        const f = dashPart;
        const cw = (f[2] - f[0]) * r.width, ch = (f[3] - f[1]) * r.height;
        if (!cw || !ch) return;
        if (Math.abs(cw / ch - dashAspect) > 0.01) {
            dashAspect = cw / ch;
            layout();
            return;
        }
        const W = dashWin.innerWidth, H = dashWin.innerHeight;
        const sc = Math.min(W / cw, H / ch);
        const tx = (W - cw * sc) / 2 - r.left - sc * f[0] * r.width;
        const ty = (H - ch * sc) / 2 - r.top - sc * f[1] * r.height;
        el.style.transformOrigin = '0 0';
        el.style.transform = `translate(${tx}px, ${ty}px) scale(${sc})`;
    }

    // Give the run to the dash one time, so it learns the shift points as it did at the end of the run
    function prefeed() {
        if (!dashWin || typeof dashWin.set_display !== 'function') return;
        dashWin.get_data = () => { dashWin.telemetry = currentFrame; };
        const ts = run.telemetry.timestamps;
        const rpm = run.telemetry.rpm;
        const step = Math.max(1, Math.ceil(ts.length / PREFEED_FRAMES));
        for (let start = 0; start < ts.length; start += step) {
            // In each step, the sample with the highest RPM: the limiter is not missed
            let best = start;
            if (rpm?.length) {
                for (let k = start + 1; k < Math.min(start + step, ts.length); k++) if (rpm[k] > rpm[best]) best = k;
            }
            currentFrame = dashFrameAt(ts[best]);
            try {
                dashWin.set_display();
            } catch {
                break;
            }
        }
        // Measure the drawn part with the run values in it, then keep it
        dashPart = null;
        fitDash();
    }

    // --- G-meter and mini map ---
    function drawGMeter(t) {
        const ctx = gCanvas.getContext('2d');
        const w = gCanvas.width, h = gCanvas.height;
        ctx.clearRect(0, 0, w, h);
        if (!run.telemetry.accelX?.length) return;
        const tel = run.telemetry;
        const ts = tel.timestamps;
        const cx = w / 2, cy = h * 0.46, r = Math.min(w, h) * 0.38;
        const maxG = frames.gMax;
        // A point outside the scale stays on the outer ring
        const { x: sx, y: sy } = frames.gSign;
        const clampG = (gx, gy) => {
            const k = Math.min(1, maxG / (Math.hypot(gx, gy) || 1));
            return [cx + (sx * gx * k / maxG) * r, cy + (sy * gy * k / maxG) * r];
        };

        ctx.strokeStyle = 'rgba(255,255,255,0.25)';
        ctx.lineWidth = Math.max(1, w / 160);
        for (const g of [1, 2, 3]) {
            ctx.beginPath();
            ctx.arc(cx, cy, (g / 3) * r, 0, Math.PI * 2);
            ctx.stroke();
        }
        ctx.beginPath();
        ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy);
        ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r);
        ctx.stroke();

        const tc = Math.max(0, Math.min(t, runEnd(run)));
        const i = sampleIndex(ts, tc);
        // Trail: the last second, older points fainter
        const first = sampleIndex(ts, tc - TRAIL_SECONDS);
        for (let k = first; k < i; k++) {
            const age = (tc - ts[k]) / TRAIL_SECONDS;
            ctx.fillStyle = `rgba(255,255,255,${0.5 * (1 - age)})`;
            ctx.beginPath();
            ctx.arc(...clampG(tel.accelX[k], tel.accelY[k]), r * 0.035, 0, Math.PI * 2);
            ctx.fill();
        }
        const gx = tel.accelX[i], gy = tel.accelY[i];
        const brake = tel.brake?.[i] || 0, accel = tel.accel?.[i] || 0;
        ctx.fillStyle = brake > 0.05 ? '#ff4a4a' : accel > 0.05 ? '#4aff4a' : '#ffffff';
        ctx.beginPath();
        ctx.arc(...clampG(gx, gy), r * 0.08, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#fff';
        ctx.font = `600 ${Math.round(h * 0.11)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.fillText(`${Math.hypot(gx, gy).toFixed(2)} g`, cx, h * 0.97);
    }

    // Input bars, 0 to 100 %: each channel that the run has
    const PEDALS = [
        { key: 'clutch', label: 'C', color: '#4a9eff' },
        { key: 'brake', label: 'B', color: '#ff4a4a' },
        { key: 'accel', label: 'T', color: '#4aff4a' },
        { key: 'handbrake', label: 'H', color: '#ffaa4a' },
    ];

    function pedalsOfRun(r) {
        return PEDALS.filter(p => r.telemetry[p.key]?.length);
    }

    function hasSteer(r) {
        return r.telemetry.steer?.some(v => v !== 0) || false;
    }

    function hasInputs(r) {
        return pedalsOfRun(r).length > 0 || hasSteer(r);
    }

    // Input panel parts, in g-meter sizes
    const INPUT_PAD = 0.1, BAR_SLOT = 0.24, WHEEL_SLOT = 0.8;
    // Full steer input turns the wheel 450°, as on a 900° wheel
    const WHEEL_TURN = 450 * Math.PI / 180;

    function inputUnits(r) {
        return INPUT_PAD + BAR_SLOT * pedalsOfRun(r).length + (hasSteer(r) ? WHEEL_SLOT : 0);
    }

    // Steering wheel: the top mark shows the turn; the text is the input in percent, L or R
    function drawWheel(ctx, cx, cy, r, h, steer) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(steer * WHEEL_TURN);
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineCap = 'round';
        ctx.lineWidth = r * 0.2;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = r * 0.16;
        ctx.beginPath();
        ctx.moveTo(-r, 0); ctx.lineTo(r, 0);
        ctx.moveTo(0, 0); ctx.lineTo(0, r);
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.28, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffaa4a';
        ctx.lineWidth = r * 0.22;
        ctx.lineCap = 'butt';
        ctx.beginPath();
        ctx.arc(0, 0, r, -Math.PI / 2 - 0.22, -Math.PI / 2 + 0.22);
        ctx.stroke();
        ctx.restore();

        const pct = Math.round(Math.abs(steer) * 100);
        ctx.fillStyle = '#fff';
        ctx.font = `600 ${Math.round(h * 0.09)}px system-ui, sans-serif`;
        ctx.fillText(pct ? `${steer < 0 ? 'L' : 'R'} ${pct}` : '0', cx, h * 0.9);
        ctx.fillStyle = 'rgba(255,255,255,0.6)';
        ctx.font = `600 ${Math.round(h * 0.07)}px system-ui, sans-serif`;
        ctx.fillText('S', cx, h * 0.98);
    }

    function drawPedals(t) {
        const ctx = pedalCanvas.getContext('2d');
        const w = pedalCanvas.width, h = pedalCanvas.height;
        ctx.clearRect(0, 0, w, h);
        const pedals = pedalsOfRun(run);
        const steering = hasSteer(run);
        if (!pedals.length && !steering) return;
        const tel = run.telemetry;
        const ts = tel.timestamps;
        const tc = Math.max(0, Math.min(t, runEnd(run)));
        const i = sampleIndex(ts, tc);
        const span = (ts[i + 1] ?? ts[i]) - ts[i];
        const f = span > 0 ? Math.min(1, (tc - ts[i]) / span) : 0;

        const unit = w / inputUnits(run);
        const top = h * 0.08, bottom = h * 0.8;
        ctx.textAlign = 'center';
        let x0 = unit * INPUT_PAD / 2;
        if (steering) {
            const steer = Math.max(-1, Math.min(1, (lerpChannel(tel.steer, i, f) || 0) * frames.steerSign));
            const r = Math.min(unit * WHEEL_SLOT, bottom - top) * 0.36;
            drawWheel(ctx, x0 + unit * WHEEL_SLOT / 2, (top + bottom) / 2, r, h, steer);
            x0 += unit * WHEEL_SLOT;
        }
        const slot = unit * BAR_SLOT;
        const barW = slot * 0.55;
        pedals.forEach((p, n) => {
            const v = Math.max(0, Math.min(1, lerpChannel(tel[p.key], i, f) || 0));
            const x = x0 + slot * n + (slot - barW) / 2;
            ctx.fillStyle = 'rgba(255,255,255,0.15)';
            ctx.fillRect(x, top, barW, bottom - top);
            ctx.fillStyle = p.color;
            ctx.fillRect(x, bottom - (bottom - top) * v, barW, (bottom - top) * v);
            ctx.fillStyle = '#fff';
            ctx.font = `600 ${Math.round(h * 0.09)}px system-ui, sans-serif`;
            ctx.fillText(`${Math.round(v * 100)}`, x + barW / 2, h * 0.9);
            ctx.fillStyle = 'rgba(255,255,255,0.6)';
            ctx.font = `600 ${Math.round(h * 0.07)}px system-ui, sans-serif`;
            ctx.fillText(p.label, x + barW / 2, h * 0.98);
        });
    }

    function drawMap(t) {
        const ctx = mapCanvas.getContext('2d');
        const s = mapCanvas.width;
        ctx.clearRect(0, 0, s, s);
        const tel = run.telemetry;
        const ts = tel.timestamps;
        const tc = Math.max(0, Math.min(t, runEnd(run)));
        const i = sampleIndex(ts, tc);
        const { minX, maxX, minY, maxY } = frames.bounds;
        const size = Math.max(maxX - minX, maxY - minY, 1);
        // A short course shows in full; a long one shows the part around the car
        const whole = size / 2 <= MAP_WINDOW * 1.2;
        const half = whole ? size / 2 * 1.1 : MAP_WINDOW;
        const midX = whole ? (minX + maxX) / 2 : tel.posX[i];
        const midY = whole ? (minY + maxY) / 2 : tel.posY[i];
        const k = (s / 2) / half;
        const mx = x => s / 2 + (x - midX) * k;
        const my = y => s / 2 - (y - midY) * k;

        ctx.save();
        ctx.beginPath();
        ctx.arc(s / 2, s / 2, s / 2, 0, Math.PI * 2);
        ctx.clip();
        ctx.lineWidth = Math.max(2, s / 45);
        ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.beginPath();
        for (let n = 0; n < tel.posX.length; n++) {
            if (n === 0) ctx.moveTo(mx(tel.posX[n]), my(tel.posY[n]));
            else ctx.lineTo(mx(tel.posX[n]), my(tel.posY[n]));
        }
        ctx.stroke();
        ctx.strokeStyle = run.color || '#4a9eff';
        ctx.beginPath();
        for (let n = 0; n <= i; n++) {
            if (n === 0) ctx.moveTo(mx(tel.posX[n]), my(tel.posY[n]));
            else ctx.lineTo(mx(tel.posX[n]), my(tel.posY[n]));
        }
        ctx.stroke();
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(mx(tel.posX[i]), my(tel.posY[i]), s / 24, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    }

    // --- Layout: the overlay covers the picture of the video, not the black bars ---
    function layout() {
        if (!stage) return;
        let sw, sh;
        if (renderSize) {
            ({ width: sw, height: sh } = renderSize);
            Object.assign(stage.style, { width: `${sw}px`, height: `${sh}px`, left: '0px', top: '0px' });
        } else {
            if (!root) return;
            const W = view.clientWidth, H = view.clientHeight;
            const vw = video.videoWidth || 16, vh = video.videoHeight || 9;
            const scale = Math.min(W / vw, H / vh);
            sw = vw * scale;
            sh = vh * scale;
            Object.assign(stage.style, { width: `${sw}px`, height: `${sh}px`, left: `${(W - sw) / 2}px`, top: `${(H - sh) / 2}px` });
        }

        // Dash: 40 % of the picture width, bottom centre, on its black panel
        const dw = sw * 0.4, dh = dw / dashAspect;
        Object.assign(dashFrame.style, { width: `${dw}px`, height: `${dh}px`, left: `${(sw - dw) / 2}px`, bottom: '0px' });

        // G-meter: on its own panel in the bottom right corner
        const gs = Math.round(sw * 0.07), gap = sw * 0.02;
        gCanvas.width = Math.round(gs * devicePixelRatio);
        gCanvas.height = Math.round(gs * 1.2 * devicePixelRatio);
        Object.assign(gCanvas.style, { width: `${gs}px`, height: `${gs * 1.2}px`, right: `${gap}px`, bottom: `${gap}px` });

        // Steering and pedals: on their own panel at the left of the g-meter, the same height
        const pw = Math.round(gs * inputUnits(run));
        const gShown = !gCanvas.classList.contains('hidden');
        pedalCanvas.width = Math.round(pw * devicePixelRatio);
        pedalCanvas.height = Math.round(gs * 1.2 * devicePixelRatio);
        Object.assign(pedalCanvas.style, { width: `${pw}px`, height: `${gs * 1.2}px`,
            right: `${gShown ? gap * 1.5 + gs : gap}px`, bottom: `${gap}px` });

        const ms = Math.round(sw * 0.16);
        mapCanvas.width = mapCanvas.height = Math.round(ms * devicePixelRatio);
        Object.assign(mapCanvas.style, { width: `${ms}px`, height: `${ms}px`, right: `${gap}px`, top: `${gap}px` });
        if (!renderSize) update(video.currentTime);
    }

    // --- Playback loop ---
    function formatTime(t) {
        const sign = t < 0 ? '-' : '';
        t = Math.abs(t);
        const m = Math.floor(t / 60);
        const s = (t - m * 60).toFixed(2).padStart(5, '0');
        return `${sign}${m}:${s}`;
    }

    // Draw the overlay for a video time
    function drawOverlay(mediaTime) {
        const t = videoToRun(run, mediaTime);
        currentFrame = dashFrameAt(t);
        drawGMeter(t);
        drawPedals(t);
        drawMap(t);
        return t;
    }

    function update(mediaTime) {
        if (!run || !frames) return;
        const t = drawOverlay(mediaTime);
        if (document.activeElement !== seek) seek.value = String(video.currentTime);
        timeText.textContent = `${formatTime(Math.max(-LEAD_IN, t))} / ${formatTime(runEnd(run))}`;
    }

    function startLoop() {
        const id = ++loopId;
        if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
            const onFrame = (now, meta) => {
                if (id !== loopId) return;
                update(meta.mediaTime);
                video.requestVideoFrameCallback(onFrame);
            };
            video.requestVideoFrameCallback(onFrame);
        }
        // Paused seeks and browsers without frame callbacks
        const onTick = () => {
            if (id !== loopId) return;
            if (video.paused) update(video.currentTime);
            requestAnimationFrame(onTick);
        };
        requestAnimationFrame(onTick);
    }

    // --- Controls ---
    // Video time 3 s before the timer start
    function leadInVideoTime() {
        return Math.max(0, runToVideo(run, -LEAD_IN));
    }

    // A play at the end of the video or after the run starts again at the lead-in
    function togglePlay() {
        if (!video.paused) {
            video.pause();
            return;
        }
        const afterRun = runToVideo(run, runEnd(run)) + LEAD_IN;
        if (video.ended || video.currentTime >= afterRun) video.currentTime = leadInVideoTime();
        video.play().catch(() => {});
    }

    function onKey(e) {
        if (!root) return;
        if (e.key === 'Escape') close();
        else if (e.key === ' ') { e.preventDefault(); togglePlay(); }
        else if (e.key === 'ArrowRight') video.currentTime += 5;
        else if (e.key === 'ArrowLeft') video.currentTime -= 5;
    }

    // The Back button of the phone or browser closes the player
    function onPopState() {
        if (root) close(true);
    }

    function build() {
        root = document.createElement('div');
        root.className = 'player';
        root.innerHTML = `
            <div class="player-window" role="dialog" aria-label="Run video">
                <div class="player-top">
                    <button type="button" class="player-btn player-play" title="Play">${AutocrossIcons.play}</button>
                    <span class="player-title"></span>
                    <input type="range" class="player-seek" min="0" step="0.01" value="0">
                    <span class="player-time"></span>
                    <button type="button" class="player-btn player-export-btn" title="Export MP4">${AutocrossIcons.download}</button>
                    <button type="button" class="player-btn player-close" title="Close">${AutocrossIcons.close}</button>
                </div>
                <div class="player-export hidden">
                    <div class="player-export-title">Export MP4 with the overlay</div>
                    <div class="player-export-parts">
                        <label><input type="checkbox" data-part="dash" checked> Dash</label>
                        <label><input type="checkbox" data-part="map" checked> Map</label>
                        <label><input type="checkbox" data-part="pedals" checked> Steering and pedals</label>
                        <label><input type="checkbox" data-part="gmeter" checked> G-meter</label>
                    </div>
                    <div class="player-export-lead">
                        <label>Before the start <input type="number" data-lead="before" min="0" max="30" step="1" value="3"> s</label>
                        <label>After the finish <input type="number" data-lead="after" min="0" max="30" step="1" value="3"> s</label>
                    </div>
                    <div class="player-export-ready hidden"></div>
                    <div class="player-export-progress hidden">
                        <div class="player-export-bar"><div class="player-export-fill"></div></div>
                        <span class="player-export-text"></span>
                    </div>
                    <div class="player-export-actions">
                        <button type="button" class="btn btn-secondary btn-sm player-export-cancel">Close</button>
                        <button type="button" class="btn btn-primary btn-sm player-export-start">Make MP4</button>
                        <a class="btn btn-primary btn-sm player-export-download hidden">Download MP4</a>
                    </div>
                </div>
                <div class="player-view">
                    <video class="player-video" playsinline preload="auto"></video>
                    <div class="player-stage">
                        <iframe class="player-dash" title="Dash" scrolling="no"></iframe>
                        <canvas class="player-pedals"></canvas>
                        <canvas class="player-gmeter"></canvas>
                        <canvas class="player-map"></canvas>
                    </div>
                    <div class="player-status hidden"></div>
                </div>
            </div>`;
        view = root.querySelector('.player-view');
        stage = root.querySelector('.player-stage');
        video = root.querySelector('.player-video');
        dashFrame = root.querySelector('.player-dash');
        gCanvas = root.querySelector('.player-gmeter');
        pedalCanvas = root.querySelector('.player-pedals');
        mapCanvas = root.querySelector('.player-map');
        seek = root.querySelector('.player-seek');
        timeText = root.querySelector('.player-time');
        playBtn = root.querySelector('.player-play');

        // A tap on the picture plays or pauses; a tap outside the window closes the player
        root.addEventListener('click', e => {
            if (e.target === root) close();
        });
        view.addEventListener('click', togglePlay);
        playBtn.addEventListener('click', togglePlay);
        root.querySelector('.player-close').addEventListener('click', () => close());
        root.querySelector('.player-export-btn').addEventListener('click', () => {
            const panel = root.querySelector('.player-export');
            panel.classList.toggle('hidden');
            if (!panel.classList.contains('hidden')) loadReadyExport();
            showExport();
        });
        root.querySelector('.player-export-cancel').addEventListener('click', () => {
            if (exportJob && exportJob.runId === run.runId && !exportJob.finished) {
                apiRequest('cancelVideoExport', { jobId: exportJob.jobId }).catch(() => {});
            } else {
                root.querySelector('.player-export').classList.add('hidden');
            }
        });
        root.querySelector('.player-export-start').addEventListener('click', startExport);
        seek.addEventListener('input', () => {
            video.currentTime = Number(seek.value);
        });
        video.addEventListener('play', () => AutocrossIcons.set(playBtn, true));
        video.addEventListener('pause', () => AutocrossIcons.set(playBtn, false));
        video.addEventListener('loadedmetadata', () => {
            seek.max = String(video.duration || 0);
            layout();
        });
        window.addEventListener('resize', layout);
        window.addEventListener('popstate', onPopState);
        document.addEventListener('keydown', onKey);
        document.body.appendChild(root);
        history.pushState({ simdashPlayer: true }, '');
    }

    function setStatus(text) {
        const el = root.querySelector('.player-status');
        el.textContent = text || '';
        el.classList.toggle('hidden', !text);
    }

    // Open the player for a run with video. startRunTime: the run time to start at, or null for the lead-in.
    async function open(r, startRunTime = null) {
        if (!r?.video || !r.telemetry?.timestamps?.length) return;
        close();
        run = r;
        frames = prepare(r);
        renderSize = null;
        dashPart = null;
        build();
        gCanvas.classList.toggle('hidden', !r.telemetry.accelX?.length);
        pedalCanvas.classList.toggle('hidden', !hasInputs(r));
        showExport();

        root.querySelector('.player-title').textContent =
            `Run ${r.runNumber ?? ''}${r.driver ? ' · ' + r.driver : ''}`;
        currentFrame = dashFrameAt(0);
        setStatus('Loading…');

        dashFrame.style.visibility = 'hidden';
        const hasDash = await loadDash(await dashOfRun(r));
        if (!root || run !== r) return;
        dashFrame.classList.toggle('hidden', !hasDash);
        if (hasDash) prefeed();
        layout();
        dashFrame.style.visibility = '';

        // The scrubber position when it is in the run, else 3 s before the timer start
        const inRun = startRunTime !== null && startRunTime > 0.5 && startRunTime < runEnd(r) - 0.5;
        const startVideo = inRun ? Math.max(0, runToVideo(r, startRunTime)) : leadInVideoTime();
        const begin = () => {
            video.currentTime = startVideo;
            video.play().catch(() => {});
        };
        video.addEventListener('error', () => {
            // No full-screen copy: use the review copy
            if (video.src.endsWith('-hd.mp4')) {
                video.src = AutocrossVideo.videoUrl(r, false);
                begin();
            } else {
                setStatus('Video not found');
            }
        });
        video.addEventListener('loadeddata', () => setStatus(''));
        video.src = AutocrossVideo.videoUrl(r, true);
        begin();
        layout();
        startLoop();
    }

    // --- MP4 export: the server renders it; the page follows it and downloads the file ---
    let exportJob = null;   // { jobId, runId, fileName, state, progress, message, finished }
    let readyExport = null; // { runId, url, parts, lead }: the up-to-date export of the run

    const PART_NAMES = { dash: 'Dash', map: 'Map', pedals: 'Steering and pedals', gmeter: 'G-meter' };

    // The export that the server has for the run. The panel gets its settings.
    async function loadReadyExport() {
        const r = run;
        let found;
        try {
            found = (await apiRequest('getVideoExports', { courseId: r.courseId, runIds: [r.runId] }))[r.runId];
        } catch {
            return;
        }
        if (run !== r || !root) return;
        readyExport = found ? { runId: r.runId, ...found } : null;
        const panel = root.querySelector('.player-export');
        if (readyExport && !(exportJob && exportJob.runId === r.runId && !exportJob.finished)) {
            panel.querySelectorAll('[data-part]').forEach(cb => { cb.checked = readyExport.parts?.[cb.dataset.part] !== false; });
            panel.querySelectorAll('[data-lead]').forEach(inp => {
                const v = readyExport.lead?.[inp.dataset.lead];
                if (Number.isFinite(v)) inp.value = String(v);
            });
        }
        showExport();
    }
    let exportTimer = null;

    // <course>-<class, else car>-<date>-<time of day>.mp4, in local time
    function exportFileName(r) {
        const app = window.AutocrossApp;
        const course = app?.getCurrentCourseData();
        const courseName = course && course.courseId === r.courseId ? course.name : r.courseId;
        const car = r.carClass || app?.getRunCarName(r) || '';
        const at = new Date(r.timestamp);
        const two = n => String(n).padStart(2, '0');
        const stamp = Number.isNaN(at.getTime()) ? [] : [
            `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}`,
            `${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`];
        const clean = text => String(text).trim().replace(/[^A-Za-z0-9.]+/g, '_').replace(/^_+|_+$/g, '');
        return [courseName, car, ...stamp].map(clean).filter(Boolean).join('-') + '.mp4';
    }

    async function startExport() {
        if (!run || (exportJob && !exportJob.finished)) return;
        const panel = root.querySelector('.player-export');
        const parts = {};
        panel.querySelectorAll('[data-part]').forEach(cb => { parts[cb.dataset.part] = cb.checked; });
        const lead = {};
        panel.querySelectorAll('[data-lead]').forEach(inp => { lead[inp.dataset.lead] = Number(inp.value) || 0; });
        try {
            const job = await apiRequest('startVideoExport', { courseId: run.courseId, runId: run.runId, parts, lead });
            exportJob = { ...job, runId: run.runId, fileName: exportFileName(run), finished: false };
        } catch {
            return;
        }
        showExport();
        clearInterval(exportTimer);
        exportTimer = setInterval(pollExport, 1000);
    }

    // The export continues when the player closes; the file downloads when it is ready
    async function pollExport() {
        if (!exportJob) return;
        let job;
        try {
            job = await apiRequest('videoExportStatus', { jobId: exportJob.jobId });
        } catch {
            clearInterval(exportTimer);
            exportJob.finished = true;
            showExport();
            return;
        }
        Object.assign(exportJob, job);
        if (job.state === 'done' || job.state === 'error') {
            clearInterval(exportTimer);
            exportJob.finished = true;
            if (job.state === 'done') {
                const a = document.createElement('a');
                a.href = job.url;
                a.download = exportJob.fileName;
                document.body.appendChild(a);
                a.click();
                a.remove();
                showToast(`MP4 ready: ${exportJob.fileName}`, 'success');
                window.AutocrossVideo?.refreshExports();
                if (run?.runId === exportJob.runId) loadReadyExport();
            } else {
                showToast(`MP4 export failed: ${job.message}`, 'error');
            }
        }
        showExport();
    }

    function showExport() {
        if (!root) return;
        const panel = root.querySelector('.player-export');
        const job = exportJob && exportJob.runId === run?.runId ? exportJob : null;
        const busy = job && !job.finished;
        panel.querySelector('.player-export-progress').classList.toggle('hidden', !job);
        panel.querySelector('.player-export-start').disabled = Boolean(busy);
        panel.querySelectorAll('input').forEach(inp => { inp.disabled = Boolean(busy); });
        panel.querySelector('.player-export-cancel').textContent = busy ? 'Cancel' : 'Close';

        const ready = readyExport && readyExport.runId === run?.runId && !busy ? readyExport : null;
        const readyText = panel.querySelector('.player-export-ready');
        const download = panel.querySelector('.player-export-download');
        const startBtn = panel.querySelector('.player-export-start');
        readyText.classList.toggle('hidden', !ready);
        download.classList.toggle('hidden', !ready);
        startBtn.textContent = ready ? 'Make again' : 'Make MP4';
        startBtn.classList.toggle('btn-primary', !ready);
        startBtn.classList.toggle('btn-secondary', Boolean(ready));
        if (ready) {
            const parts = Object.keys(PART_NAMES).filter(k => ready.parts?.[k] !== false).map(k => PART_NAMES[k]);
            readyText.textContent = `An MP4 is ready: ${parts.join(', ') || 'no overlay'}; ` +
                `${ready.lead?.before ?? 3} s before the start, ${ready.lead?.after ?? 3} s after the finish.`;
            download.href = ready.url;
            download.download = exportFileName(run);
        }
        if (!job) return;
        const pct = Math.round((job.progress || 0) * 100);
        panel.querySelector('.player-export-fill').style.width = `${pct}%`;
        const text = {
            queued: `Waiting for ${job.queued > 1 ? `${job.queued - 1} other export(s)` : 'the export before it'}`,
            starting: 'Starting…',
            rendering: `Drawing the overlay: ${pct} %`,
            encoding: 'Making the MP4…',
            done: 'Done. The MP4 downloads.',
            error: `Failed: ${job.message}`,
        }[job.state] || job.state;
        panel.querySelector('.player-export-text').textContent = text;
    }

    // fromHistory: the Back button closed the player, so its history entry is gone
    function close(fromHistory = false) {
        if (!root) return;
        loopId++;
        video.pause();
        video.removeAttribute('src');
        video.load();
        window.removeEventListener('resize', layout);
        window.removeEventListener('popstate', onPopState);
        document.removeEventListener('keydown', onKey);
        root.remove();
        root = null;
        stage = null;
        dashWin = null;
        dashPart = null;
        run = null;
        frames = null;
        if (!fromHistory && history.state?.simdashPlayer) history.back();
    }

    // --- Render mode: the overlay alone, on a see-through page, for the MP4 export ---
    // parts: { dash, map, gmeter, pedals } true to show. Gives the parts that show.
    async function prepareRender(r, width, height, parts) {
        run = r;
        frames = prepare(r);
        renderSize = { width, height };
        dashPart = null;
        stage = document.createElement('div');
        stage.className = 'player-stage render-stage';
        stage.innerHTML = `
            <iframe class="player-dash" title="Dash" scrolling="no"></iframe>
            <canvas class="player-pedals"></canvas>
            <canvas class="player-gmeter"></canvas>
            <canvas class="player-map"></canvas>`;
        dashFrame = stage.querySelector('.player-dash');
        gCanvas = stage.querySelector('.player-gmeter');
        pedalCanvas = stage.querySelector('.player-pedals');
        mapCanvas = stage.querySelector('.player-map');
        document.body.appendChild(stage);

        const hasDash = parts.dash !== false && await loadDash(await dashOfRun(r));
        const hasG = parts.gmeter !== false && Boolean(r.telemetry.accelX?.length);
        const hasMap = parts.map !== false;
        const hasPedals = parts.pedals !== false && hasInputs(r);
        dashFrame.classList.toggle('hidden', !hasDash);
        gCanvas.classList.toggle('hidden', !hasG);
        pedalCanvas.classList.toggle('hidden', !hasPedals);
        mapCanvas.classList.toggle('hidden', !hasMap);
        currentFrame = dashFrameAt(0);
        if (hasDash) prefeed();
        layout();
        return { dash: hasDash, gmeter: hasG, map: hasMap, pedals: hasPedals };
    }

    // Draw the overlay of one video time. The dash updates at once; its own timers read the same frame.
    function renderFrame(videoTime) {
        drawOverlay(videoTime);
        if (dashWin && typeof dashWin.set_display === 'function') {
            try {
                dashWin.set_display();
            } catch {
                // a dash error leaves the last frame
            }
        }
    }

    return { open, exportFileName, close, dashFetch, prepareRender, renderFrame, runToVideo, isOpen: () => root !== null };
})();

window.AutocrossPlayer = AutocrossPlayer;
