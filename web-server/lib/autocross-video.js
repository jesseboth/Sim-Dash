const fs = require('fs');
const path = require('path');

// Video folders, in order of use: primary first. AUTOCROSS_VIDEO_DIRS is a ':' list (docker.sh sets it).
// A folder from the list holds new videos only when it has the MARKER file: a drive that is not
// mounted leaves an empty mount folder without it, so no video goes to the main drive by mistake.
// Videos are read from every folder.
const MARKER = '.simdash-video';
const DEFAULT_DIR = path.join(__dirname, '../../telemetry/data/autocross-video');
const LISTED = (process.env.AUTOCROSS_VIDEO_DIRS || process.env.AUTOCROSS_VIDEO_DIR || '')
    .split(':').map(d => d.trim()).filter(Boolean);
const VIDEO_DIRS = LISTED.length ? LISTED : [DEFAULT_DIR];
const NEEDS_MARKER = LISTED.length > 0;
const MIN_FREE_BYTES = 2e9; // a drive with less free space gets no new video

// URL: /autocross-video/<courseId>/<runId>.mp4 (review copy) or <runId>-hd.mp4 (full-screen copy)
const URL_PATTERN = /^\/autocross-video\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+\.mp4)$/;

function driveState(dir, index) {
    const state = { dir, primary: index === 0, available: false };
    if (!NEEDS_MARKER) {
        try {
            fs.mkdirSync(dir, { recursive: true });
        } catch {
            // the check below gives the problem
        }
    }
    try {
        if (!fs.statSync(dir).isDirectory()) throw new Error('not a folder');
    } catch {
        return { ...state, problem: 'not found' };
    }
    if (NEEDS_MARKER && !fs.existsSync(path.join(dir, MARKER))) {
        return { ...state, problem: 'drive not mounted' };
    }
    try {
        fs.accessSync(dir, fs.constants.W_OK);
        const st = fs.statfsSync(dir);
        state.freeBytes = st.bavail * st.bsize;
        state.totalBytes = st.blocks * st.bsize;
    } catch {
        return { ...state, problem: 'cannot write' };
    }
    if (state.freeBytes < MIN_FREE_BYTES) return { ...state, problem: 'full' };
    return { ...state, available: true };
}

// The state of each video folder, for the settings dialog
function getStorage() {
    return VIDEO_DIRS.map(driveState);
}

// The folder for a new video: the first available folder, or null
function writeDir() {
    return getStorage().find(d => d.available)?.dir || null;
}

// The file of a video in the first folder that has it, or null
function findVideoFile(courseId, name) {
    for (const dir of VIDEO_DIRS) {
        const file = path.join(dir, courseId, name);
        try {
            if (fs.statSync(file).isFile()) return file;
        } catch {
            // not in this folder
        }
    }
    return null;
}

function isVideoUrl(url) {
    return url.startsWith('/autocross-video/');
}

// Send a video file. Range requests let the page seek without a download of the full file.
function serveVideo(req, res) {
    const match = URL_PATTERN.exec(req.url);
    const file = match && findVideoFile(match[1], match[2]);
    let stat;
    try {
        stat = file && fs.statSync(file);
    } catch {
        stat = null;
    }
    if (!stat) {
        // A listed drive that is not available can hold the video
        const offline = getStorage().some(d => d.problem === 'drive not mounted' || d.problem === 'not found');
        res.writeHead(404, { 'Content-Type': 'text/plain', ...(offline && { 'X-Video-Missing': 'drive-offline' }) });
        res.end(offline ? 'Video drive not mounted' : 'No video');
        return;
    }

    const size = stat.size;
    const headers = {
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!range) {
        res.writeHead(200, { ...headers, 'Content-Length': size });
        if (req.method === 'HEAD') res.end();
        else fs.createReadStream(file).pipe(res);
        return;
    }

    let start = range[1] === '' ? size - Number(range[2]) : Number(range[1]);
    let end = range[1] !== '' && range[2] !== '' ? Number(range[2]) : size - 1;
    start = Math.max(0, start);
    end = Math.min(end, size - 1);
    if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        res.end();
        return;
    }
    res.writeHead(206, {
        ...headers,
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': end - start + 1,
    });
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(file, { start, end }).pipe(res);
}

// Video settings. OBS is set up when obsHost has a value. record: video records for each new run.
const SETTINGS_FILE = path.join(__dirname, '../../telemetry/data/autocross/video-settings.json');
const DEFAULT_SETTINGS = { obsHost: '', obsPort: 4455, obsPassword: '', record: true };

function loadSettings() {
    try {
        return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')) };
    } catch {
        return { ...DEFAULT_SETTINGS };
    }
}

function saveSettings(settings) {
    const tmp = `${SETTINGS_FILE}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
    fs.renameSync(tmp, SETTINGS_FILE);
}

// The page gets the state of the Video button, not the OBS password
function getStatus() {
    const s = loadSettings();
    return { configured: Boolean(s.obsHost), record: s.record !== false };
}

function setRecord(record) {
    saveSettings({ ...loadSettings(), record: Boolean(record) });
    return getStatus();
}

// OBS settings for the settings dialog. The page gets only whether a password is set.
function getObsSettings() {
    const s = loadSettings();
    return { obsHost: s.obsHost, obsPort: s.obsPort, hasPassword: Boolean(s.obsPassword) };
}

// obsPassword: undefined keeps the saved password, '' removes it
function saveObsSettings({ obsHost, obsPort, obsPassword }) {
    const s = loadSettings();
    if (obsHost !== undefined) s.obsHost = String(obsHost).trim();
    const port = Number(obsPort);
    if (Number.isInteger(port) && port > 0 && port < 65536) s.obsPort = port;
    if (obsPassword !== undefined) s.obsPassword = String(obsPassword);
    saveSettings(s);
    return getObsSettings();
}

// OBS connection values: the typed values, with the saved password when none is typed
function obsConnection({ obsHost, obsPort, obsPassword } = {}) {
    const s = loadSettings();
    return {
        host: String(obsHost ?? s.obsHost).trim(),
        port: Number(obsPort) || s.obsPort,
        password: obsPassword === undefined ? s.obsPassword : String(obsPassword),
    };
}

// Delete the video files of a run from all folders. IDs must be valid IDs (the API checks them).
function deleteRunVideoFiles(courseId, runId) {
    for (const dir of VIDEO_DIRS) {
        for (const name of [`${runId}.mp4`, `${runId}-hd.mp4`, `${runId}-export.mp4`, `${runId}-export.mp4.json`]) {
            try {
                fs.unlinkSync(path.join(dir, courseId, name));
            } catch (err) {
                if (err.code !== 'ENOENT') throw err;
            }
        }
    }
}

module.exports = {
    VIDEO_DIRS, MARKER, isVideoUrl, serveVideo, writeDir, findVideoFile, getStatus, setRecord, deleteRunVideoFiles,
    getObsSettings, saveObsSettings, obsConnection, getStorage,
};
