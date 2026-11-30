allowRefresh = false;

async function getConfig() {
    const types = ["scale", "dash", "shift", "refresh"];
    const retdata = await fetchConfig(types);
    // The web server did not answer: try again on the next tick
    if (!retdata) return;

    getDashStyle(retdata.dash);
    getDashPosition(retdata.scale);

    // check if function exists before calling
    if (typeof setShiftLight === "function"){
        setShiftLight(retdata.shift.return);
    }

    if(!allowRefresh){
        return new Promise((resolve) => {
            setTimeout(() => {
                allowRefresh = true;
            }, 3000);
    } );
    } 
    else {
        getRefresh(retdata.refresh)
    }
}

// Every dash fits the same frame, so one Scale Dash position suits all dashes.
// The frame is centred below the shift lights; zoom scales it about its centre and
// top moves it down in % of the screen height.
var FRAME_ASPECT = 2.2;
var dashPosition = { top: 0, zoom: 100 };

function placeDash() {
    const el = document.querySelector('body > .size, body > #all');
    if (!el) return;

    // The drawn part of the dash, as fractions of its box: "left top right bottom"
    const f = (el.dataset.content || '0 0 1 1').split(/\s+/).map(Number);
    el.style.transform = 'none';
    const r = el.getBoundingClientRect();
    const cw = (f[2] - f[0]) * r.width, ch = (f[3] - f[1]) * r.height;
    if (!cw || !ch) return;
    const cx = r.left + (f[0] + f[2]) / 2 * r.width;
    const cy = r.top + (f[1] + f[3]) / 2 * r.height;

    // data-frame="screen": the dash fills the whole screen, without room for shift lights
    const W = window.innerWidth, H = window.innerHeight;
    const screen = el.dataset.frame === 'screen';
    const fw = screen ? W : Math.min(0.94 * W, 0.86 * H * FRAME_ASPECT);
    const fh = screen ? H : fw / FRAME_ASPECT;
    const tx = W / 2;
    // data-top: a base move down for one dash, in % of the screen height
    const top = (parseFloat(el.dataset.top) || 0) + dashPosition.top;
    const ty = (screen ? H / 2 : 0.10 * H + 0.88 * H / 2) + top / 100 * H;
    // data-scale: a base size for a dash that looks small in the frame.
    // A larger base size grows the dash only until it fills the screen.
    const plain = Math.min(fw / cw, fh / ch) * dashPosition.zoom / 100;
    const base = parseFloat(el.dataset.scale) || 1;
    let s = plain * base;
    if (base > 1) s = Math.max(plain, Math.min(s, W / cw, 2 * Math.min(ty, H - ty) / ch));

    el.style.transformOrigin = '0 0';
    el.style.transform = `translate(${tx - r.left - s * (cx - r.left)}px, ${ty - r.top - s * (cy - r.top)}px) scale(${s})`;
}

window.addEventListener('resize', placeDash);
document.addEventListener('DOMContentLoaded', placeDash);

async function getDashPosition(scale) {
    if (scale != null && scale.return) {
        dashPosition = { top: parseFloat(scale.return.top) || 0, zoom: parseFloat(scale.return.zoom) || 100 };
    }
    placeDash();
}

dash = null;
async function getDashStyle(data) {
    if (data != null) {
        if(dash == null){
            dash = data.return;
        }
        else if(dash != data.return){
            dash = data.return;
            location.reload();
        }
    }
}

async function getRefresh(data) {
    if (data != null) {
        if (data.return.refresh) {
            location.reload();
        }
    }
}

async function fetchConfig(types) {
    try {
        dict = {}
        for (type of types) {
            dict[type] = "get";
        }

        const response = await fetch("/config", {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify(dict)
        });

        if (!response.ok) {
            console.error("Error: Network response was not ok");
            return null;
        }

        const data = await response.json();
        if (data != null) {
            if (!data.success) {
                console.error("Error: " + data.error);
                return null;
            }

            for (type of types) {
                if (data[type] === undefined) {
                    console.error("Error: " + type + " is undefined");
                }
                else if (!data[type].success) {
                    console.error("Error: " + data[type].error);
                }
            }

            return data;
        }

        return null;
    } catch (error) {
        console.error('Error sending data to server:', error);
        return null;
    }
}