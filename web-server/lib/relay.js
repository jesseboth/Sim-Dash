// SimDashRelay link: LAN discovery, and the heartbeat that gives the relay its settings.
const dgram = require('dgram');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DISCOVERY_PORT = Number(process.env.SIMDASH_DISCOVERY_PORT) || 9998;
const DISCOVER = 'SIMDASH-DISCOVER 1';
const SETTINGS_FILE = path.join(__dirname, '../../telemetry/data/autocross/relay-settings.json');
const DEFAULT_SETTINGS = { acrally: { enabled: true, rate: 60 } };
const POLL_SECONDS = 10;
const BUSY_POLL_SECONDS = 2; // while the relay has video work
const MAX_BODY = 64 * 1024;

let relay = null; // the last heartbeat: { host, version, ip, jobs, lastSeen }

// Answer "SIMDASH-DISCOVER 1" broadcasts with "SIMDASH-HERE 1 <web port> <server name>"
function startDiscovery(webPort) {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    socket.on('message', (msg, rinfo) => {
        if (msg.toString('utf8').trim() !== DISCOVER) return;
        socket.send(`SIMDASH-HERE 1 ${webPort} ${os.hostname()}`, rinfo.port, rinfo.address);
    });
    socket.on('error', err => {
        console.error(`Relay discovery on UDP ${DISCOVERY_PORT}: ${err.message}`);
        socket.close();
    });
    socket.bind(DISCOVERY_PORT);
    return socket;
}

function loadSettings() {
    try {
        const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
        return { acrally: { ...DEFAULT_SETTINGS.acrally, ...saved.acrally } };
    } catch {
        return structuredClone(DEFAULT_SETTINGS);
    }
}

function saveSettings(settings) {
    const current = loadSettings();
    const a = settings.acrally || {};
    if (a.enabled !== undefined) current.acrally.enabled = Boolean(a.enabled);
    const rate = Number(a.rate);
    if (Number.isInteger(rate) && rate >= 1 && rate <= 200) current.acrally.rate = rate;
    const tmp = `${SETTINGS_FILE}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(current, null, 2));
    fs.renameSync(tmp, SETTINGS_FILE);
    return current;
}

// POST /relay/heartbeat: { version, host, jobs, deleted, failed }. The answer holds the relay settings
// and the video work: files to upload and files to delete on the gaming PC.
function handleHeartbeat(req, res) {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
        size += chunk.length;
        if (size > MAX_BODY) req.destroy();
        else chunks.push(chunk);
    });
    req.on('end', () => {
        let body;
        try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Bad JSON' }));
            return;
        }
        const recorder = require('./video-recorder');
        recorder.relayReport(body);
        const work = recorder.relayWork();
        const busy = work.uploads.length > 0 || work.deletes.length > 0;
        relay = {
            host: String(body.host || '').slice(0, 64),
            version: String(body.version || '').slice(0, 32),
            ip: (req.socket.remoteAddress || '').replace(/^::ffff:/, ''),
            jobs: body.jobs && typeof body.jobs === 'object' ? body.jobs : {},
            lastSeen: Date.now(),
        };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ pollSeconds: busy ? BUSY_POLL_SECONDS : POLL_SECONDS,
            settings: loadSettings(), video: work }));
    });
}

// The relay status for the settings dialog. A relay that missed three heartbeats is not connected.
function getStatus() {
    if (!relay) return { seen: false, connected: false };
    const secondsAgo = Math.round((Date.now() - relay.lastSeen) / 1000);
    return { seen: true, connected: secondsAgo <= POLL_SECONDS * 3, secondsAgo, ...relay };
}

module.exports = { DISCOVERY_PORT, startDiscovery, handleHeartbeat, getStatus, loadSettings, saveSettings };
