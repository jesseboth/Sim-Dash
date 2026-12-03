// MP4 export of a run video with the overlay. A headless Chromium opens the render page
// (views/autocross-render.html) and draws the overlay one video frame at a time. Each frame goes as
// a see-through PNG to ffmpeg, which puts it over the run video. One export runs at a time.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const storage = require('./autocross-storage');
const video = require('./autocross-video');

const WIDTH = 1280;
const HEIGHT = 720;
const MAX_FPS = 60;
const PAGE_TIMEOUT_MS = 30000;
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
const CHROME_PATHS = [process.env.CHROME_PATH, '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome'].filter(Boolean);

const jobs = new Map();   // jobId -> job
const queue = [];
let running = false;
let nextId = 1;

function chromePath() {
    return CHROME_PATHS.find(p => fs.existsSync(p)) || null;
}

function exportName(runId) {
    return `${runId}-export.mp4`;
}

// A failed start of a program; a missing program gets a clear message
function startError(cmd, e) {
    if (e.code === 'ENOENT') return new Error(`${path.basename(cmd)} is not installed on the Sim-Dash server`);
    return new Error(`${cmd}: ${e.message}`);
}

// Run a program and give its stdout; reject with the end of stderr on a failure
function runProgram(cmd, args) {
    return new Promise((resolve, reject) => {
        const p = spawn(cmd, args);
        let out = '', err = '';
        p.stdout.on('data', d => { out += d; });
        p.stderr.on('data', d => { err = (err + d).slice(-2000); });
        p.on('error', e => reject(startError(cmd, e)));
        p.on('close', code => (code === 0 ? resolve(out) : reject(new Error(`${cmd}: ${err.trim().split('\n').pop()}`))));
    });
}

async function probe(file) {
    const out = await runProgram(FFPROBE, ['-v', 'error', '-show_entries',
        'stream=codec_type,avg_frame_rate:format=duration', '-of', 'json', file]);
    const info = JSON.parse(out);
    const v = info.streams.find(s => s.codec_type === 'video');
    const [n, d] = (v?.avg_frame_rate || '30/1').split('/').map(Number);
    const fps = d > 0 && n > 0 ? n / d : 30;
    return { duration: Number(info.format.duration) || 0, fps: Math.min(MAX_FPS, Math.round(fps)) };
}

// --- Chrome DevTools connection ---
function startChrome(profileDir) {
    return new Promise((resolve, reject) => {
        const exe = chromePath();
        if (!exe) {
            reject(new Error('Chromium is not installed'));
            return;
        }
        const proc = spawn(exe, ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
            '--mute-audio', '--no-first-run', '--disable-dev-shm-usage', '--disable-frame-rate-limit', '--force-device-scale-factor=1',
            `--window-size=${WIDTH},${HEIGHT}`, '--remote-debugging-port=0', `--user-data-dir=${profileDir}`,
            'about:blank'], { detached: true });
        let err = '';
        const timer = setTimeout(() => {
            killChrome(proc);
            reject(new Error('Chromium did not start'));
        }, PAGE_TIMEOUT_MS);
        proc.stderr.on('data', d => {
            err += d;
            const m = /DevTools listening on (ws:\/\/\S+)/.exec(err);
            if (m) {
                clearTimeout(timer);
                resolve({ proc, browserUrl: m[1] });
            }
        });
        proc.on('error', e => { clearTimeout(timer); reject(e); });
        proc.on('close', () => { clearTimeout(timer); reject(new Error('Chromium stopped')); });
    });
}

// Chromium and its helper processes: they are one process group
function killChrome(proc) {
    try {
        process.kill(-proc.pid, 'SIGKILL');
    } catch {
        proc.kill('SIGKILL');
    }
}

async function connectPage(browserUrl) {
    const port = new URL(browserUrl).port;
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const page = targets.find(t => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = () => reject(new Error('No DevTools connection'));
    });
    let id = 0;
    const waiting = new Map();
    ws.onmessage = e => {
        const m = JSON.parse(e.data);
        if (m.id && waiting.has(m.id)) {
            waiting.get(m.id)(m);
            waiting.delete(m.id);
        }
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
        const i = ++id;
        waiting.set(i, m => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
        ws.send(JSON.stringify({ id: i, method, params }));
    });
    const evaluate = async expression => {
        const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
    };
    return { ws, send, evaluate };
}

function hash(text) {
    return crypto.createHash('sha1').update(text).digest('hex');
}

// The overlay code: a change makes the earlier exports out of date
const OVERLAY_FILES = ['autocross-player.js', 'autocross-render.js'].map(f => path.join(__dirname, '..', 'src', f));
function overlayVersion() {
    return hash(OVERLAY_FILES.map(f => fs.readFileSync(f, 'utf8')).join('\n'));
}

// What an export shows, apart from the parts and the lead: the video, the run data and the overlay code
function contentKey(run, source) {
    return { source: fs.statSync(source).mtimeMs, run: hash(JSON.stringify(run)), overlay: overlayVersion() };
}

function sourceOf(courseId, runId) {
    return video.findVideoFile(courseId, `${runId}-hd.mp4`) || video.findVideoFile(courseId, `${runId}.mp4`);
}

function readMeta(file) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return null;
    }
}

// The export of a run when it is up to date with the video, the run and the overlay, else null
function currentExport(courseId, runId) {
    const run = storage.getRun(courseId, runId);
    const source = run?.video ? sourceOf(courseId, runId) : null;
    if (!source) return null;
    const out = video.findVideoFile(courseId, exportName(runId));
    const meta = out && readMeta(`${out}.json`);
    if (!meta) return null;
    const now = contentKey(run, source);
    if (meta.source !== now.source || meta.run !== now.run || meta.overlay !== now.overlay) return null;
    return { url: `/autocross-video/${courseId}/${exportName(runId)}`, parts: meta.parts, lead: meta.lead };
}

// --- One export ---
async function render(job) {
    const run = storage.getRun(job.courseId, job.runId);
    if (!run?.video || !Number.isFinite(run.video.zero)) throw new Error('The run has no video');
    const source = sourceOf(job.courseId, job.runId);
    if (!source) throw new Error('Video file not found');

    const out = path.join(path.dirname(source), exportName(job.runId));
    const meta = `${out}.json`;
    const key = JSON.stringify({ parts: job.parts, lead: job.lead, ...contentKey(run, source) });
    const earlier = readMeta(meta);
    if (earlier && JSON.stringify(earlier) === key && fs.existsSync(out)) return;

    const { duration, fps } = await probe(source);
    const ts = run.telemetry.timestamps;
    const end = ts[ts.length - 1] || 0;
    const finish = Number.isFinite(run.video.finish) ? run.video.finish : run.video.zero + end;
    const start = Math.max(0, run.video.zero - job.lead.before);
    const stop = Math.min(duration || Infinity, finish + job.lead.after);
    const frameCount = Math.max(1, Math.round((stop - start) * fps));

    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'simdash-render-'));
    const tmpOut = `${out}.part.mp4`;
    let chrome = null, ffmpeg = null, page = null;
    try {
        job.message = 'Opening the overlay';
        const started = await startChrome(profile);
        chrome = started.proc;
        page = await connectPage(started.browserUrl);
        await page.send('Emulation.setDeviceMetricsOverride', { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
        await page.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
        const q = new URLSearchParams({ courseId: job.courseId, runId: job.runId, width: WIDTH, height: HEIGHT,
            dash: job.parts.dash ? 1 : 0, map: job.parts.map ? 1 : 0, gmeter: job.parts.gmeter ? 1 : 0,
            pedals: job.parts.pedals ? 1 : 0 });
        await page.send('Page.navigate', { url: `http://127.0.0.1:${job.port}/autocross-render?${q}` });
        const t0 = Date.now();
        for (;;) {
            const state = await page.evaluate('window.AutocrossRender ? AutocrossRender.state : "loading"').catch(() => 'loading');
            if (state === 'ready') break;
            if (typeof state === 'string' && state.startsWith('error')) throw new Error(state.slice(6) || 'Overlay error');
            if (Date.now() - t0 > PAGE_TIMEOUT_MS) throw new Error('The overlay page did not load');
            await new Promise(r => setTimeout(r, 200));
        }

        ffmpeg = spawn(FFMPEG, ['-y', '-v', 'error',
            '-ss', start.toFixed(3), '-t', (stop - start).toFixed(3), '-i', source,
            '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', 'pipe:0',
            '-filter_complex',
            `[0:v]scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,` +
            `pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2,fps=${fps},setpts=PTS-STARTPTS[v];` +
            '[v][1:v]overlay=0:0:eof_action=pass[out]',
            '-map', '[out]', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21',
            '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
            '-t', (stop - start).toFixed(3), tmpOut]);
        let ffErr = '';
        ffmpeg.stderr.on('data', d => { ffErr = (ffErr + d).slice(-2000); });
        const ffDone = new Promise((resolve, reject) => {
            ffmpeg.on('error', e => reject(startError(FFMPEG, e)));
            ffmpeg.on('close', code => (code === 0 ? resolve() : reject(new Error(`ffmpeg: ${ffErr.trim().split('\n').pop() || code}`))));
        });
        ffmpeg.stdin.on('error', () => {});

        job.state = 'rendering';
        job.message = 'Drawing the overlay';
        for (let k = 0; k < frameCount; k++) {
            if (job.cancelled) throw new Error('Cancelled');
            await page.evaluate(`AutocrossRender.frame(${(start + k / fps).toFixed(4)})`);
            const shot = await page.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true });
            if (!ffmpeg.stdin.write(Buffer.from(shot.data, 'base64'))) {
                await new Promise(r => ffmpeg.stdin.once('drain', r));
            }
            job.progress = (k + 1) / frameCount;
        }
        job.state = 'encoding';
        job.message = 'Making the MP4';
        ffmpeg.stdin.end();
        await ffDone;
        fs.renameSync(tmpOut, out);
        fs.writeFileSync(meta, key);
    } finally {
        if (page) page.ws.close();
        if (ffmpeg && ffmpeg.exitCode === null) ffmpeg.kill('SIGKILL');
        if (chrome) {
            const exited = chrome.exitCode === null ? new Promise(r => chrome.once('exit', r)) : null;
            killChrome(chrome);
            if (exited) await Promise.race([exited, new Promise(r => setTimeout(r, 3000))]);
        }
        // A cleanup problem does not stop a finished export
        try {
            fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
            fs.rmSync(tmpOut, { force: true });
        } catch (e) {
            console.warn(`Video export: cleanup: ${e.message}`);
        }
    }
}

async function runQueue() {
    if (running) return;
    running = true;
    while (queue.length) {
        const job = queue.shift();
        if (job.cancelled) continue;
        job.state = 'starting';
        try {
            await render(job);
            job.state = 'done';
            job.progress = 1;
            job.message = '';
        } catch (err) {
            job.state = 'error';
            job.message = err.message;
            console.error(`Video export ${job.runId}: ${err.message}`);
        }
    }
    running = false;
}

// parts: { dash, map, gmeter, pedals }; lead: { before, after } in s
function startExport({ courseId, runId, parts = {}, lead = {} }, port) {
    for (const job of jobs.values()) {
        if (job.courseId === courseId && job.runId === runId && !['done', 'error'].includes(job.state)) return publicJob(job);
    }
    const clamp = v => Math.max(0, Math.min(30, Number(v) || 0));
    const job = {
        id: String(nextId++), courseId, runId, port,
        parts: { dash: parts.dash !== false, map: parts.map !== false, gmeter: parts.gmeter !== false,
            pedals: parts.pedals !== false },
        lead: { before: clamp(lead.before ?? 3), after: clamp(lead.after ?? 3) },
        state: 'queued', progress: 0, message: '', created: Date.now(),
    };
    jobs.set(job.id, job);
    queue.push(job);
    // Forget finished jobs after an hour
    for (const [id, j] of jobs) if (Date.now() - j.created > 3600e3 && ['done', 'error'].includes(j.state)) jobs.delete(id);
    runQueue();
    return publicJob(job);
}

function publicJob(job) {
    return {
        jobId: job.id, state: job.state, progress: job.progress, message: job.message,
        queued: job.state === 'queued' ? queue.indexOf(job) + 1 : 0,
        url: job.state === 'done' ? `/autocross-video/${job.courseId}/${exportName(job.runId)}` : null,
    };
}

function getExport(jobId) {
    const job = jobs.get(String(jobId));
    return job ? publicJob(job) : null;
}

function cancelExport(jobId) {
    const job = jobs.get(String(jobId));
    if (job && !['done', 'error'].includes(job.state)) job.cancelled = true;
}

module.exports = { startExport, getExport, cancelExport, exportName, currentExport };
