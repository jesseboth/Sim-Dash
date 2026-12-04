// Run video recording. OBS records while the recorder is armed. One OBS file (a segment) holds one or
// more runs: when no run is active after a run is saved, the server closes the file and starts a new
// one. SimDashRelay uploads each closed file to the server; the server cuts an HD copy and a review
// copy for each run. The wall clock lines the files up with the runs (run.startedAt).
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const obs = require('./obs');
const video = require('./autocross-video');
const storage = require('./autocross-storage');

const STATUS_URL = process.env.RECORDER_STATUS_URL || 'http://localhost:8888/autocross/recording/status';
const JOBS_FILE = path.join(__dirname, '../../telemetry/data/autocross/video-jobs.json');
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
const POLL_MS = 250;
const SPLIT_IDLE_MS = 2000;      // no run active for this time after a save: close the file
const RETRY_MS = 10000;          // OBS did not start: try again after this time
const KEEP_BEFORE = 15;          // s of video kept before the timer start
const KEEP_AFTER = 10;           // s of video kept after the finish
const DONE_JOB_HOURS = 24;
const VIDEO_EXT = /\.(mp4|mkv|mov|flv)$/i;

let jobs = loadJobs();
let segment = null;      // the open OBS file: { start (ms), runs: [{ courseId, runId, start, finish }] }
let recorder = null;     // the last recorder status
let lastSavedAt = null;  // runSavedAt of the recorder, at the last save that was handled
let savedLocalAt = 0;    // local time of that save
let error = null;        // { message, at }: the last OBS problem
let retryAt = 0;
let busy = Promise.resolve();
let processing = false;

// --- Jobs: the closed OBS files ---
// { id, path, start, end, runs, state: upload | process | done | error | delete, file, message, created }
function loadJobs() {
    try {
        const list = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

function saveJobs() {
    const keepAfter = Date.now() - DONE_JOB_HOURS * 3600e3;
    jobs = jobs.filter(j => j.state !== 'done' || j.created > keepAfter);
    const tmp = `${JOBS_FILE}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(jobs, null, 1));
    fs.renameSync(tmp, JOBS_FILE);
}

function newId() {
    return `v${Date.now()}${Math.floor(Math.random() * 1000)}`;
}

// Run OBS work one call at a time
function queue(work) {
    busy = busy.then(work).catch(err => setError(err.message));
    return busy;
}

function setError(message) {
    error = { message, at: Date.now() };
    retryAt = Date.now() + RETRY_MS;
    console.warn(`Video recording: ${message}`);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// --- OBS ---
// Start time of the OBS recording (local ms): the answer with the shortest round trip of three
async function recordingStart(conn) {
    let best = null;
    for (let i = 0; i < 3; i++) {
        const t0 = Date.now();
        const [st] = await obs.obsRequests(conn, [{ requestType: 'GetRecordStatus' }]);
        const t1 = Date.now();
        if (!st.outputActive) return null;
        if (!best || t1 - t0 < best.rtt) best = { rtt: t1 - t0, start: (t0 + t1) / 2 - st.outputDuration };
    }
    return Math.round(best.start);
}

async function startSegment() {
    const conn = video.obsConnection();
    if (!conn.host) return;
    let [st] = await obs.obsRequests(conn, [{ requestType: 'GetRecordStatus' }]);
    if (!st.outputActive) await obs.obsRequests(conn, [{ requestType: 'StartRecord' }]);
    let start = null;
    for (let i = 0; i < 30 && start === null; i++) {
        start = await recordingStart(conn);
        if (start === null) await sleep(100);
    }
    if (start === null) throw new Error('OBS did not start to record');
    segment = { start, runs: [] };
    error = null;
    console.log('Video recording: OBS records');
}

// Stop OBS. A file with runs goes to the upload list; a file without runs is deleted on the gaming PC.
async function closeSegment() {
    const seg = segment;
    if (!seg) return;
    segment = null;
    const conn = video.obsConnection();
    let outputPath = '';
    try {
        [{ outputPath = '' } = {}] = await obs.obsRequests(conn, [{ requestType: 'StopRecord' }]);
    } catch (err) {
        markRuns(seg.runs, { state: 'error', message: `OBS did not stop: ${err.message}` });
        throw err;
    }
    const job = { id: newId(), path: outputPath, start: seg.start, end: Date.now(), runs: seg.runs,
        state: seg.runs.length ? 'upload' : 'delete', created: Date.now() };
    if (!outputPath) {
        job.state = 'error';
        job.message = 'OBS gave no file name';
        markRuns(seg.runs, { state: 'error', message: job.message });
    }
    jobs.push(job);
    saveJobs();
    console.log(`Video recording: ${outputPath} closed with ${seg.runs.length} run(s)`);
}

function markRuns(runs, value) {
    for (const r of runs) {
        try {
            storage.updateRunVideo(r.courseId, r.runId, v => (v?.state === 'pending' ? value : v));
        } catch (err) {
            console.warn(`Video recording: ${r.runId}: ${err.message}`);
        }
    }
}

// The runs saved since the segment started: they go in the segment
function attachNewRuns(courseId) {
    if (!segment || !storage.isValidId(courseId)) return;
    const known = new Set(segment.runs.map(r => r.runId));
    for (const runId of storage.listRunIds(courseId)) {
        const savedAt = Number(runId.replace(/^run-/, ''));
        if (!(savedAt >= segment.start) || known.has(runId)) continue;
        const run = storage.getRun(courseId, runId);
        const start = Date.parse(run?.startedAt);
        const ts = run?.telemetry?.timestamps;
        if (!Number.isFinite(start) || !ts?.length || run.video) continue;
        const finish = start + ts[ts.length - 1] * 1000;
        if (finish <= segment.start) continue;
        segment.runs.push({ courseId, runId, start, finish });
        storage.updateRunVideo(courseId, runId, () => ({ state: 'pending' }));
    }
}

// --- Recorder status ---
function wanted(status) {
    const v = video.getStatus();
    return Boolean(status?.isRecording && v.configured && v.record);
}

function onStatus(status) {
    const first = recorder === null;
    recorder = status;
    if (first) lastSavedAt = status.runSavedAt;
    if (status.runSavedAt && status.runSavedAt !== lastSavedAt) {
        lastSavedAt = status.runSavedAt;
        savedLocalAt = Date.now();
        const courseId = status.courseId;
        queue(() => attachNewRuns(courseId));
    }
    const want = wanted(status);
    if (want && !segment && Date.now() >= retryAt) {
        retryAt = Date.now() + RETRY_MS;
        queue(() => (wanted(recorder) && !segment ? startSegment() : null));
    } else if (!want && segment) {
        queue(closeSegment);
    } else if (segment?.runs.length && !status.runActive && savedLocalAt
        && Date.now() - savedLocalAt >= SPLIT_IDLE_MS) {
        savedLocalAt = 0;
        queue(async () => {
            if (!segment?.runs.length || recorder?.runActive) return;
            await closeSegment();
            if (wanted(recorder)) await startSegment();
        });
    }
}

async function pollRecorder() {
    try {
        const res = await fetch(STATUS_URL, { signal: AbortSignal.timeout(1000) });
        if (res.ok) onStatus(await res.json());
    } catch {
        // the recorder is not running
    }
    setTimeout(pollRecorder, POLL_MS);
}

// --- SimDashRelay ---
// The work for the relay, in the heartbeat answer
function relayWork() {
    return {
        uploads: jobs.filter(j => j.state === 'upload').map(j => ({ id: j.id, path: j.path })),
        deletes: jobs.filter(j => j.state === 'delete').map(j => ({ id: j.id, path: j.path })),
    };
}

// The relay report in the heartbeat: { deleted: [id], failed: { id: message } }
function relayReport(body) {
    let changed = false;
    for (const id of Array.isArray(body?.deleted) ? body.deleted : []) {
        const job = jobs.find(j => j.id === id && j.state === 'delete');
        if (job) {
            job.state = 'done';
            changed = true;
        }
    }
    const failed = body?.failed && typeof body.failed === 'object' ? body.failed : {};
    for (const [id, message] of Object.entries(failed)) {
        const job = jobs.find(j => j.id === id);
        if (job && job.message !== message) {
            job.message = String(message).slice(0, 300);
            changed = true;
        }
    }
    if (changed) saveJobs();
}

function sendJson(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
}

// PUT /relay/upload?id=<job>: the body is the file. The answer gives the size that the server has.
function handleUpload(req, res, url) {
    const job = jobs.find(j => j.id === url.searchParams.get('id') && j.state === 'upload');
    if (!job) return sendJson(res, 404, { error: 'No such upload' });
    const size = Number(req.headers['content-length']);
    if (!Number.isFinite(size) || size <= 0) return sendJson(res, 411, { error: 'Content-Length is necessary' });
    const dir = video.writeDir();
    if (!dir) return sendJson(res, 507, { error: 'No video drive is available' });

    const ext = (path.extname(job.path.replace(/\\/g, '/')) || '.mp4').toLowerCase();
    const incoming = path.join(dir, '.incoming');
    fs.mkdirSync(incoming, { recursive: true });
    const file = path.join(incoming, `${job.id}${VIDEO_EXT.test(ext) ? ext : '.mp4'}`);
    const part = `${file}.part`;
    const out = fs.createWriteStream(part);
    let received = 0;
    req.on('data', chunk => { received += chunk.length; });
    req.pipe(out);
    const fail = (status, message) => {
        out.destroy();
        fs.rm(part, { force: true }, () => {});
        if (!res.headersSent) sendJson(res, status, { error: message });
    };
    req.on('aborted', () => fail(400, 'Upload stopped'));
    out.on('error', err => fail(500, err.message));
    out.on('finish', () => {
        if (received !== size) return fail(400, `Got ${received} of ${size} bytes`);
        fs.renameSync(part, file);
        job.state = 'process';
        job.file = file;
        job.message = '';
        saveJobs();
        sendJson(res, 200, { ok: true, size: received });
        runProcessing();
    });
}

// --- Cut the copies of each run ---
function runProgram(cmd, args) {
    return new Promise((resolve, reject) => {
        const p = spawn(cmd, args);
        let out = '', err = '';
        p.stdout.on('data', d => { out += d; });
        p.stderr.on('data', d => { err = (err + d).slice(-2000); });
        p.on('error', e => reject(new Error(e.code === 'ENOENT'
            ? `${path.basename(cmd)} is not installed on the Sim-Dash server` : `${cmd}: ${e.message}`)));
        p.on('close', code => (code === 0 ? resolve(out)
            : reject(new Error(`${path.basename(cmd)}: ${err.trim().split('\n').pop()}`))));
    });
}

// Key frame times on the video timeline (OBS time), the start time of the file (ffmpeg -ss counts
// from it; audio can start before the video) and the duration
async function keyFrames(file) {
    const out = await runProgram(FFPROBE, ['-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'packet=pts_time,flags:format=start_time,duration', '-of', 'json', file]);
    const info = JSON.parse(out);
    const keys = (info.packets || []).filter(p => p.flags?.startsWith('K'))
        .map(p => Number(p.pts_time)).filter(Number.isFinite).sort((a, b) => a - b);
    return { keys, startTime: Number(info.format?.start_time) || 0, duration: Number(info.format?.duration) || 0 };
}

async function cutRun(job, r, { keys, startTime, duration }) {
    const zero = (r.start - job.start) / 1000;
    const finish = (r.finish - job.start) / 1000;
    // The copies start at a key frame, so the HD copy needs no new encode
    const from = keys.filter(k => k <= Math.max(0, zero - KEEP_BEFORE)).pop() ?? 0;
    const to = Math.min(duration ? duration + startTime : Infinity, finish + KEEP_AFTER);
    if (to <= from) throw new Error('The run is not in the video file');
    const dir = path.join(path.dirname(path.dirname(job.file)), r.courseId);
    fs.mkdirSync(dir, { recursive: true });
    const hd = path.join(dir, `${r.runId}-hd.mp4`);
    const review = path.join(dir, `${r.runId}.mp4`);
    const span = ['-ss', (from - startTime).toFixed(3), '-i', job.file, '-t', (to - from).toFixed(3)];
    await runProgram(FFMPEG, ['-y', '-v', 'error', ...span, '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy',
        '-avoid_negative_ts', 'make_zero', '-movflags', '+faststart', `${hd}.part.mp4`]);
    // Review copy: small, with a key frame each 0.5 s for fast seeks
    await runProgram(FFMPEG, ['-y', '-v', 'error', ...span, '-map', '0:v:0', '-an',
        '-vf', "scale=-2:'min(480,ih)'", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28',
        '-pix_fmt', 'yuv420p', '-force_key_frames', 'expr:gte(t,n_forced*0.5)', '-movflags', '+faststart',
        `${review}.part.mp4`]);
    fs.renameSync(`${hd}.part.mp4`, hd);
    fs.renameSync(`${review}.part.mp4`, review);
    return { zero: zero - from, finish: finish - from, state: 'ready' };
}

async function processJob(job) {
    const frames = await keyFrames(job.file);
    for (const r of job.runs) {
        let current;
        try {
            current = storage.getRun(r.courseId, r.runId)?.video;
        } catch {
            current = null;
        }
        // The run is deleted, or its video was removed
        if (current?.state !== 'pending') continue;
        try {
            const value = await cutRun(job, r, frames);
            storage.updateRunVideo(r.courseId, r.runId, v => (v?.state === 'pending' ? value : v));
        } catch (err) {
            storage.updateRunVideo(r.courseId, r.runId,
                v => (v?.state === 'pending' ? { state: 'error', message: err.message } : v));
            throw err;
        }
    }
}

async function runProcessing() {
    if (processing) return;
    processing = true;
    try {
        for (let job; (job = jobs.find(j => j.state === 'process'));) {
            try {
                await processJob(job);
                job.state = 'done';
                fs.rm(job.file, { force: true }, () => {});
            } catch (err) {
                job.state = 'error';
                job.message = err.message;
                console.warn(`Video recording: ${job.file}: ${err.message}`);
            }
            saveJobs();
        }
    } finally {
        processing = false;
    }
}

// --- Status for the page ---
function getStatus() {
    return {
        recording: Boolean(segment),
        wanted: wanted(recorder),
        error: error && wanted(recorder) ? error.message : null,
        uploads: jobs.filter(j => j.state === 'upload').length,
        processing: jobs.filter(j => j.state === 'process').length,
    };
}

function start() {
    pollRecorder();
    runProcessing();
}

module.exports = { start, getStatus, relayWork, relayReport, handleUpload,
    // for tests
    _jobs: () => jobs };
