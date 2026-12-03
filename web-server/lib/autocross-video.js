const fs = require('fs');
const path = require('path');

// Run videos are on their own drive: AUTOCROSS_VIDEO_DIR is the mount point of that drive
const VIDEO_DIR = process.env.AUTOCROSS_VIDEO_DIR
    || path.join(__dirname, '../../telemetry/data/autocross-video');

// URL: /autocross-video/<courseId>/<runId>.mp4 (review copy) or <runId>-hd.mp4 (full-screen copy)
const URL_PATTERN = /^\/autocross-video\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+\.mp4)$/;

function isVideoUrl(url) {
    return url.startsWith('/autocross-video/');
}

// Send a video file. Range requests let the page seek without a download of the full file.
function serveVideo(req, res) {
    const match = URL_PATTERN.exec(req.url);
    const file = match && path.join(VIDEO_DIR, match[1], match[2]);
    let stat;
    try {
        stat = file && fs.statSync(file);
    } catch {
        stat = null;
    }
    if (!stat || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('No video');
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

module.exports = { VIDEO_DIR, isVideoUrl, serveVideo };
