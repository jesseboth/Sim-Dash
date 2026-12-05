// obs-websocket v5 client (OBS 28 and later). One connection for each call.
const crypto = require('crypto');

const TIMEOUT_MS = 5000;

const sha256 = text => crypto.createHash('sha256').update(text).digest('base64');

// The obs-websocket authentication string for a password and the salt and challenge of the server
function authString(password, salt, challenge) {
    return sha256(sha256(password + salt) + challenge);
}

// Connect, identify, run the requests in sequence, and close.
// requests: [{ requestType, requestData }]. Gives the responseData of each request.
function obsRequests({ host, port, password }, requests, timeoutMs = TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        if (typeof WebSocket === 'undefined') {
            reject(new Error(`Node.js ${process.version} has no WebSocket: Node.js 22 or later is necessary`));
            return;
        }
        let ws;
        try {
            ws = new WebSocket(`ws://${host}:${port}`);
        } catch (err) {
            reject(new Error(`Bad OBS address: ${err.message}`));
            return;
        }
        const results = [];
        let done = false;
        const finish = (err, value) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try { ws.close(); } catch { /* already closed */ }
            if (err) reject(err);
            else resolve(value);
        };
        const timer = setTimeout(() => finish(new Error(`No answer from OBS at ${host}:${port}`)), timeoutMs);
        const send = (op, d) => ws.send(JSON.stringify({ op, d }));
        const sendRequest = i => send(6, { requestType: requests[i].requestType, requestId: String(i),
            requestData: requests[i].requestData });

        ws.addEventListener('error', () => finish(new Error(`Cannot connect to OBS at ${host}:${port}`)));
        ws.addEventListener('close', e => {
            if (e.code === 4009) finish(new Error('OBS password is wrong'));
            else finish(new Error(`OBS closed the connection${e.reason ? `: ${e.reason}` : ''}`));
        });
        ws.addEventListener('message', e => {
            let msg;
            try {
                msg = JSON.parse(e.data);
            } catch {
                return;
            }
            if (msg.op === 0) {
                const auth = msg.d.authentication;
                if (auth && !password) {
                    finish(new Error('OBS needs a password'));
                    return;
                }
                send(1, { rpcVersion: 1, ...(auth && { authentication: authString(password, auth.salt, auth.challenge) }) });
            } else if (msg.op === 2) {
                if (requests.length) sendRequest(0);
                else finish(null, results);
            } else if (msg.op === 7) {
                const i = Number(msg.d.requestId);
                const status = msg.d.requestStatus || {};
                if (!status.result) {
                    finish(new Error(`OBS ${requests[i].requestType}: ${status.comment || `error ${status.code}`}`));
                    return;
                }
                results[i] = msg.d.responseData || {};
                if (i + 1 < requests.length) sendRequest(i + 1);
                else finish(null, results);
            }
        });
    });
}

// Connection test for the settings dialog: OBS version and recording folder
async function testConnection(settings) {
    const [version, folder] = await obsRequests(settings,
        [{ requestType: 'GetVersion' }, { requestType: 'GetRecordDirectory' }]);
    return {
        obsVersion: version.obsVersion,
        websocketVersion: version.obsWebSocketVersion,
        recordDirectory: folder.recordDirectory,
    };
}

module.exports = { obsRequests, testConnection, authString };
