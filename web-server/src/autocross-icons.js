// Play and pause icons as SVG. Text characters (▶ ⏸) show as colour emoji on Android.
const AutocrossIcons = {
    play: '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v11l9-5.5z" fill="currentColor"/></svg>',
    pause: '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="2.5" width="3" height="11" rx="0.5" fill="currentColor"/><rect x="9.5" y="2.5" width="3" height="11" rx="0.5" fill="currentColor"/></svg>',
    download: '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v8M4.5 6.5L8 10l3.5-3.5M3 13.5h10" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    close: '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',

    // Set a button to a play or pause icon, with an optional label after it
    set(button, playing, label = '') {
        if (!button) return;
        button.innerHTML = (playing ? this.pause : this.play) + (label ? `<span>${label}</span>` : '');
        if (!button.title || button.title === 'Play' || button.title === 'Pause') button.title = playing ? 'Pause' : 'Play';
    },
};
window.AutocrossIcons = AutocrossIcons;
