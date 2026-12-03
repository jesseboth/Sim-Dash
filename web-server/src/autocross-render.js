// Render page of the MP4 export. The server opens it in a headless Chromium, waits for
// AutocrossRender.state 'ready', then calls AutocrossRender.frame(videoTime) for each video frame.
const AutocrossRender = {
    state: 'loading',

    async init() {
        try {
            const q = new URLSearchParams(location.search);
            const res = await fetch('/autocross/api', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'getRun', full: true, courseId: q.get('courseId'), runId: q.get('runId') }),
            });
            const result = await res.json();
            if (!result.success) throw new Error(result.error || 'Run not found');
            const run = result.data;
            if (!run.video || !run.telemetry?.timestamps?.length) throw new Error('The run has no video data');
            await AutocrossPlayer.prepareRender(run, Number(q.get('width')) || 1280, Number(q.get('height')) || 720, {
                dash: q.get('dash') !== '0',
                map: q.get('map') !== '0',
                gmeter: q.get('gmeter') !== '0',
                pedals: q.get('pedals') !== '0',
            });
            this.state = 'ready';
        } catch (err) {
            this.state = `error ${err.message}`;
        }
    },

    frame(videoTime) {
        AutocrossPlayer.renderFrame(videoTime);
        return true;
    },
};

window.AutocrossRender = AutocrossRender;
AutocrossRender.init();
