// Video settings dialog: OBS connection, SimDashRelay connection, video storage.
const AutocrossVideoSettings = (function () {
    const STATUS_POLL_MS = 3000;

    let modal = null;
    let pollTimer = null;
    let hasPassword = false;

    const el = id => document.getElementById(id);

    function init() {
        modal = el('videoSettingsModal');
        if (!modal) return;
        el('videoSettingsBtn')?.addEventListener('click', open);
        el('cancelVideoSettings').addEventListener('click', close);
        el('videoSettingsForm').addEventListener('submit', save);
        el('obsTestBtn').addEventListener('click', test);
        el('obsClearPassword').addEventListener('change', e => {
            el('obsPassword').disabled = e.target.checked;
        });
    }

    async function open() {
        let data;
        try {
            data = await apiRequest('getVideoSettings');
        } catch {
            return;
        }
        el('obsHost').value = data.obs.obsHost || '';
        el('obsPort').value = data.obs.obsPort || 4455;
        hasPassword = data.obs.hasPassword;
        el('obsPassword').value = '';
        el('obsPassword').disabled = false;
        el('obsPassword').placeholder = hasPassword ? 'Saved (type to change)' : 'No password';
        el('obsClearPassword').checked = false;
        el('obsClearPasswordLabel').classList.toggle('hidden', !hasPassword);
        setTestResult('', '');
        showStatus(data);

        modal.classList.remove('hidden');
        clearInterval(pollTimer);
        pollTimer = setInterval(refreshStatus, STATUS_POLL_MS);
    }

    function close() {
        clearInterval(pollTimer);
        pollTimer = null;
        modal.classList.add('hidden');
    }

    async function refreshStatus() {
        try {
            showStatus(await apiRequest('getVideoSettings'));
        } catch {
            close();
        }
    }

    // The typed OBS values. An empty password keeps the saved password.
    function typedObs() {
        const obs = { obsHost: el('obsHost').value.trim(), obsPort: Number(el('obsPort').value) || 4455 };
        if (el('obsClearPassword').checked) obs.obsPassword = '';
        else if (el('obsPassword').value) obs.obsPassword = el('obsPassword').value;
        return obs;
    }

    function setTestResult(text, kind) {
        const out = el('obsTestResult');
        out.textContent = text;
        out.className = `obs-test-result ${kind}`;
    }

    async function test() {
        const obs = typedObs();
        if (!obs.obsHost) {
            setTestResult('Type the OBS address', 'error');
            return;
        }
        setTestResult('Connecting…', '');
        el('obsTestBtn').disabled = true;
        try {
            const r = await apiRequest('testObs', { obs });
            if (r.error) setTestResult(r.error, 'error');
            else setTestResult(`Connected: OBS ${r.obsVersion}. Recordings go to ${r.recordDirectory}`, 'ok');
        } catch {
            setTestResult('Test failed', 'error');
        } finally {
            el('obsTestBtn').disabled = false;
        }
    }

    async function save(e) {
        e.preventDefault();
        try {
            await apiRequest('saveVideoSettings', { obs: typedObs() });
        } catch {
            return;
        }
        close();
        window.AutocrossVideo?.refreshRecordButton();
        showToast('Video settings saved', 'success');
    }

    function ago(seconds) {
        if (seconds < 60) return `${seconds} s ago`;
        if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
        return `${Math.round(seconds / 3600)} h ago`;
    }

    // Relay connection and video storage. Built with text nodes: the relay sends the host name.
    function showStatus(data) {
        const box = el('relayStatus');
        box.replaceChildren();
        const line = (text, dot) => {
            const div = document.createElement('div');
            if (dot !== undefined) {
                const d = document.createElement('span');
                d.className = `dot${dot ? ' ok' : ''}`;
                div.appendChild(d);
            }
            div.appendChild(document.createTextNode(text));
            box.appendChild(div);
        };
        const r = data.relayStatus;
        if (!r.seen) {
            line('Not seen. Start SimDashRelay.exe on the gaming PC. It finds this server on the network.', false);
        } else {
            line(`${r.connected ? 'Connected' : 'Not connected'}: ${r.host || 'relay'} (${r.ip}), version ${r.version}, seen ${ago(r.secondsAgo)}`, r.connected);
        }

        const list = el('videoStorage');
        list.replaceChildren();
        data.storage.forEach((d, i) => {
            const div = document.createElement('div');
            const dot = document.createElement('span');
            dot.className = `dot${d.available ? ' ok' : ''}`;
            div.appendChild(dot);
            const role = i === 0 ? 'Primary' : `Fallback ${i}`;
            const state = d.available
                ? `${formatBytes(d.freeBytes)} free of ${formatBytes(d.totalBytes)}`
                : d.problem === 'full' ? `full (${formatBytes(d.freeBytes)} free)` : d.problem;
            div.appendChild(document.createTextNode(`${role}: ${d.dir}: ${state}`));
            list.appendChild(div);
        });
        if (!data.storage.some(d => d.available)) {
            const div = document.createElement('div');
            div.textContent = 'No video drive is available: new videos stay on the gaming PC.';
            list.appendChild(div);
        }
    }

    function formatBytes(n) {
        const gb = n / 1e9;
        return gb >= 1000 ? `${(gb / 1000).toFixed(1)} TB` : `${gb.toFixed(gb < 10 ? 1 : 0)} GB`;
    }

    return { init, open };
})();

window.AutocrossVideoSettings = AutocrossVideoSettings;
document.addEventListener('DOMContentLoaded', () => AutocrossVideoSettings.init());
