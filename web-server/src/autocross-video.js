// Video column: one video for each selected run that has video, in sync with the scrubber.
// run.video.zero is the video time at run time 0 (timer start). run.video.finish is the video
// time at the finish; with both, run time maps to video time in a straight line.
const AutocrossVideo = (function () {
    const SEEK_TOLERANCE = 0.01;  // s: smaller differences do not seek
    const HARD_DRIFT = 0.5;       // s: during playback, larger drift seeks
    const RATE_GAIN = 2;          // playback-rate correction per second of drift
    const MAX_RATE_CHANGE = 0.25;
    const VISIBLE_SLOTS = 3;        // videos that fit the column height without a scroll
    const MIN_WIDTH = 0.18;         // column width limits, part of the page width
    const MAX_WIDTH = 0.34;

    let panel = null;
    let list = null;
    let container = null;
    const views = new Map(); // runId -> view
    let lastTime = 0;
    let lastPlaying = false;
    let toggleBtn = null;
    let visibility = null;
    let hiddenByUser = localStorage.getItem('videoPanelHidden') === 'true';

    function init() {
        panel = document.getElementById('videoPanel');
        list = document.getElementById('videoList');
        container = document.querySelector('.main-container');
        toggleBtn = document.getElementById('videoToggleBtn');
        if (toggleBtn) toggleBtn.addEventListener('click', toggleHidden);
        new ResizeObserver(fitWidth).observe(container);
        visibility = new IntersectionObserver(onVisibility, { root: list, threshold: 0.02 });
        initRecordButton();
    }

    // Title bar Video button: video records for new runs when on. Greyed out until OBS is set up.
    // A change during a run acts on the next run.
    let recordStatus = { configured: false, record: false };

    async function initRecordButton() {
        const btn = document.getElementById('videoRecordBtn');
        if (!btn) return;
        btn.addEventListener('click', async () => {
            if (!recordStatus.configured) {
                window.AutocrossVideoSettings?.open();
                return;
            }
            recordStatus = await apiRequest('setVideoRecord', { record: !recordStatus.record });
            updateRecordButton();
            showToast(recordStatus.record ? 'Video on. It records from the next run.' : 'Video off', 'info');
        });
        await refreshRecordButton();
    }

    async function refreshRecordButton() {
        try {
            recordStatus = await apiRequest('getVideoStatus');
        } catch {
            recordStatus = { configured: false, record: false };
        }
        updateRecordButton();
    }

    function updateRecordButton() {
        const btn = document.getElementById('videoRecordBtn');
        const on = recordStatus.configured && recordStatus.record;
        btn.classList.toggle('unconfigured', !recordStatus.configured);
        btn.classList.toggle('active', on);
        btn.title = !recordStatus.configured ? 'Video is not set up. Tap to set up OBS.'
            : on ? 'Video records for each run' : 'Video is off';
    }

    // Only the videos that show in the column follow the scrubber and download data.
    // A video that scrolls into the column jumps to the current time.
    function onVisibility(entries) {
        entries.forEach(entry => {
            const view = viewOfCard(entry.target);
            if (!view) return;
            view.onScreen = entry.isIntersecting;
            if (view.onScreen) {
                view.video.preload = 'auto';
                if (isShown()) syncView(view, lastTime, lastPlaying);
            } else {
                view.video.preload = 'metadata';
                view.video.pause();
            }
        });
    }

    function viewOfCard(card) {
        for (const view of views.values()) if (view.card === card) return view;
        return null;
    }

    // Column width for up to three 16:9 videos that fill the column height, so that the column
    // has no empty space and the map gets the rest of the width
    // Gives true when the width changed
    function fitWidth() {
        if (panel.classList.contains('hidden')) return false;
        const before = panel.style.flexBasis;
        const stacked = getComputedStyle(container).flexDirection === 'column';
        if (stacked) {
            panel.style.flexBasis = '';
            return before !== '';
        }
        const style = getComputedStyle(list);
        const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
        const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
        const gap = parseFloat(style.rowGap) || 0;
        const bar = list.querySelector('.video-card-bar')?.offsetHeight || 26;
        const slots = Math.min(Math.max(views.size, 1), VISIBLE_SLOTS);
        const scrollbar = views.size > VISIBLE_SLOTS ? list.offsetWidth - list.clientWidth : 0;

        const videoHeight = (list.clientHeight - padY - gap * (slots - 1)) / slots - bar;
        const wanted = videoHeight * 16 / 9 + padX + scrollbar;
        const total = container.clientWidth;
        const width = Math.max(total * MIN_WIDTH, Math.min(total * MAX_WIDTH, wanted));
        panel.style.flexBasis = `${Math.floor(width)}px`;
        if (panel.style.flexBasis === before) return false;
        notifyResize();
        return true;
    }

    // The user can hide the video column; the map then gets its width back
    function toggleHidden() {
        hiddenByUser = !hiddenByUser;
        localStorage.setItem('videoPanelHidden', String(hiddenByUser));
        if (hiddenByUser) views.forEach(view => view.video.pause());
        updateVisibility();
        if (!hiddenByUser) seekTo(lastTime, lastPlaying);
    }

    function isShown() {
        return views.size > 0 && !hiddenByUser;
    }

    function updateVisibility() {
        const show = isShown();
        if (toggleBtn) {
            toggleBtn.classList.toggle('hidden', views.size === 0);
            toggleBtn.classList.toggle('active', show);
            toggleBtn.title = show ? 'Hide the videos' : 'Show the videos';
        }
        const changed = show === panel.classList.contains('hidden');
        if (changed) {
            panel.classList.toggle('hidden', !show);
            container.classList.toggle('has-video', show);
        }
        if (!fitWidth() && changed) notifyResize();
    }

    // The map, the scrubber and the charts get a new width
    function notifyResize() {
        window.dispatchEvent(new Event('resize'));
    }

    function videoUrl(run, hd) {
        return `/autocross-video/${encodeURIComponent(run.courseId)}/${encodeURIComponent(run.runId)}${hd ? '-hd' : ''}.mp4`;
    }

    function finishTime(run) {
        const ts = run.telemetry.timestamps;
        return ts[ts.length - 1];
    }

    // Video time of a run time
    function videoTime(run, runTime) {
        const v = run.video;
        const end = finishTime(run);
        const scale = Number.isFinite(v.finish) && end > 0 ? (v.finish - v.zero) / end : 1;
        return v.zero + runTime * scale;
    }

    // Run time at a scrubber time: in align mode each run has its own offset
    function runTimeAt(run, time) {
        const aligned = window.AutocrossAlign && AutocrossAlign.getReference();
        return aligned ? AutocrossAlign.timeInRun(run, time) : time;
    }

    // A run video that is ready: a run that is still in OBS or in upload has video.state "pending"
    function hasVideo(run) {
        return run.video && Number.isFinite(run.video.zero) && (!run.video.state || run.video.state === 'ready');
    }

    // Warn when video should record but OBS does not record. Telemetry records as usual.
    async function checkRecording() {
        let s;
        try {
            s = await apiRequest('getVideoRecorderStatus');
        } catch {
            return;
        }
        if (s.wanted && !s.recording && s.error) {
            showToast(`Video not recording: ${s.error}. The run records without video.`, 'error');
        }
    }

    function formatLapTime(run) {
        if (run.isValid === false) return 'DNF';
        const t = Number(run.lapTime);
        return Number.isFinite(t) ? `${t.toFixed(3)} s` : '';
    }

    function createView(run) {
        const card = document.createElement('div');
        card.className = 'video-card';
        card.dataset.runId = run.runId;

        const bar = document.createElement('div');
        bar.className = 'video-card-bar';
        const playBtn = document.createElement('button');
        playBtn.type = 'button';
        playBtn.className = 'video-play-btn';
        playBtn.title = 'Play full screen with the dash';
        playBtn.innerHTML = AutocrossIcons.play;
        playBtn.addEventListener('click', () => {
            // The player starts at the scrubber position of this run
            if (lastPlaying && window.AutocrossScrubber) AutocrossScrubber.togglePlayback();
            const view = views.get(card.dataset.runId);
            if (view) AutocrossPlayer.open(view.run, runTimeAt(view.run, lastTime));
        });
        const title = document.createElement('span');
        title.className = 'video-card-title';
        const lapTime = document.createElement('span');
        lapTime.className = 'video-card-time';
        // Shows when the run has an export that is up to date
        const downloadLink = document.createElement('a');
        downloadLink.className = 'video-download-btn hidden';
        downloadLink.title = 'Download the MP4 with the dash';
        downloadLink.innerHTML = AutocrossIcons.download;
        bar.append(playBtn, title, lapTime, downloadLink);

        const frame = document.createElement('div');
        frame.className = 'video-frame';
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.disablePictureInPicture = true;
        const status = document.createElement('div');
        status.className = 'video-status';
        status.textContent = 'Loading video…';
        frame.append(video, status);

        card.append(bar, frame);

        const view = { run, card, bar, title, lapTime, downloadLink, video, status, pending: null, onScreen: true };
        video.addEventListener('loadeddata', () => {
            status.classList.add('hidden');
            if (isShown() && view.onScreen) syncView(view, lastTime, lastPlaying);
        });
        video.addEventListener('seeked', () => {
            if (view.pending === null) return;
            const target = view.pending;
            view.pending = null;
            seekView(view, target);
        });
        video.addEventListener('error', async () => {
            status.textContent = 'Video not found';
            status.classList.remove('hidden');
            card.classList.add('video-missing');
            // The server tells when a video drive is not mounted: the video can be on it
            try {
                const res = await fetch(video.src, { method: 'HEAD' });
                if (res.headers.get('X-Video-Missing') === 'drive-offline') {
                    status.textContent = 'Video drive not mounted';
                }
            } catch {
                // keep "Video not found"
            }
        });
        video.src = videoUrl(run, false);
        return view;
    }

    function updateView(view, run) {
        view.run = run;
        view.bar.style.backgroundColor = run.color || '#4a9eff';
        view.title.textContent = `Run ${run.runNumber ?? ''}${run.driver ? ' · ' + run.driver : ''}`;
        view.lapTime.textContent = formatLapTime(run);
    }

    // Show the runs that have video, in the order given
    function setRuns(runs) {
        if (!list) return;
        const withVideo = (runs || []).filter(hasVideo);
        const keep = new Set(withVideo.map(r => r.runId));

        for (const [runId, view] of views) {
            if (keep.has(runId)) continue;
            visibility?.unobserve(view.card);
            view.video.removeAttribute('src');
            view.video.load();
            view.card.remove();
            views.delete(runId);
        }
        withVideo.forEach((run, index) => {
            let view = views.get(run.runId);
            if (!view) {
                view = createView(run);
                views.set(run.runId, view);
                visibility?.observe(view.card);
            }
            updateView(view, run);
            const at = list.children[index];
            if (at === view.card) return;
            const moved = view.card.isConnected;
            list.insertBefore(view.card, at || null);
            // A paused video that moves in the page can lose its frame: decode it again
            if (moved && view.video.readyState >= HTMLMediaElement.HAVE_METADATA) {
                view.video.currentTime = view.video.currentTime;
            }
        });

        updateVisibility();
        refreshExports();
    }

    // Download buttons for the runs that have an up-to-date MP4 export
    async function refreshExports() {
        const shown = [...views.values()];
        if (!shown.length) return;
        let exports;
        try {
            exports = await apiRequest('getVideoExports', {
                courseId: shown[0].run.courseId, runIds: shown.map(v => v.run.runId) });
        } catch {
            return;
        }
        views.forEach(view => {
            const found = exports[view.run.runId];
            view.downloadLink.classList.toggle('hidden', !found);
            if (!found) return;
            view.downloadLink.href = found.url;
            view.downloadLink.download = window.AutocrossPlayer?.exportFileName(view.run) || '';
        });
    }

    // Seek a paused video. While a seek is in progress, only the newest target is kept.
    function seekView(view, target) {
        const video = view.video;
        if (video.seeking) {
            view.pending = target;
            return;
        }
        if (Math.abs(video.currentTime - target) > SEEK_TOLERANCE) video.currentTime = target;
    }

    function syncView(view, time, playing) {
        const video = view.video;
        if (video.readyState < HTMLMediaElement.HAVE_METADATA) return;

        const duration = video.duration || 0;
        const wanted = videoTime(view.run, runTimeAt(view.run, time));
        const target = Math.max(0, Math.min(duration, wanted));
        const inClip = wanted >= 0 && wanted < duration;

        if (!playing || !inClip) {
            if (!video.paused) video.pause();
            video.playbackRate = 1;
            seekView(view, target);
            return;
        }

        // Playback: the video plays by itself; small drift changes the rate, large drift seeks
        const drift = target - video.currentTime;
        if (video.paused) {
            video.currentTime = target;
            video.play().catch(() => {});
        } else if (Math.abs(drift) > HARD_DRIFT) {
            video.currentTime = target;
            video.playbackRate = 1;
        } else {
            const change = Math.max(-MAX_RATE_CHANGE, Math.min(MAX_RATE_CHANGE, drift * RATE_GAIN));
            video.playbackRate = 1 + change;
        }
    }

    // Called by the scrubber at each position change
    function seekTo(time, playing) {
        lastTime = time;
        lastPlaying = !!playing;
        if (!isShown()) return;
        views.forEach(view => { if (view.onScreen) syncView(view, time, lastPlaying); });
    }

    function clear() {
        setRuns([]);
    }

    return { init, setRuns, seekTo, clear, videoTime, videoUrl, refreshRecordButton, refreshExports, checkRecording };
})();

document.addEventListener('DOMContentLoaded', () => AutocrossVideo.init());

window.AutocrossVideo = AutocrossVideo;
