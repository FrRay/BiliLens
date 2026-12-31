import { ui, showToast } from './panel.js';
import { formatTimestamp } from './transcript.js';
import { setHistoryVisible } from './history.js';

const SUBTITLE_FOLLOW_KEY = 'subtitle_follow';
let lines = [];
let activeIndex = -1;
let follow = true;
let videoListener;
let view = 'summary';
let timeline = [];

// 只读播放器已经渲染的控件。控制栏淡出时仍占据布局，不能把整体透明当成没字幕。
function subtitleHint(player) {
    if (!player || !player.querySelector('video')?.readyState) return null;
    const button = player.querySelector('.bpx-player-ctrl-subtitle');
    const volume = player.querySelector('.bpx-player-ctrl-volume');
    const hasBox = el => el && el.offsetWidth > 0 && el.offsetHeight > 0;
    if (hasBox(button) && !button.hidden && button.getAttribute('aria-disabled') !== 'true') {
        if (getComputedStyle(button).visibility === 'visible') return true;
        if (!volume || getComputedStyle(volume).visibility !== 'visible') return null;
    }
    // 只有标准控制栏就绪且有足够空间时，才把按钮缺失视为无字幕。
    if (player.clientWidth < 640 || !hasBox(volume)) return null;
    const others = player.querySelectorAll('.bpx-player-ctrl-playbackrate, .bpx-player-ctrl-quality, .bpx-player-ctrl-setting');
    if (![...others].some(hasBox)) return null;
    return false;
}

export function watchSubtitleHint(onChange) {
    let lastPlayer, lastUrl, lastSource, missingSince;
    let hint = null;
    function publish(value) {
        if (hint === value) return;
        hint = value;
        onChange(value);
    }
    function check() {
        if (document.hidden) return;
        const player = document.querySelector('#bilibili-player .bpx-player-container, .bpx-player-container');
        const source = player?.querySelector('video')?.currentSrc;
        if (player !== lastPlayer || lastUrl !== location.href || source !== lastSource) {
            lastPlayer = player;
            lastUrl = location.href;
            lastSource = source;
            missingSince = null;
            publish(null);
        }
        const value = subtitleHint(player);
        if (value !== false) {
            missingSince = null;
            if (value === true) publish(true);
            return;
        }
        missingSince ??= performance.now();
        if (performance.now() - missingSince >= 1500) publish(false);
    }
    check();
    setInterval(check, 1600);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('popstate', check);
    window.navigation?.addEventListener('currententrychange', check);
}

export function setLines(body) {
    setPanelView('summary');
    lines = body;
    timeline = body.flatMap(({ from }, index) => from === null ? [] : [{ from, index }])
        .sort((a, b) => a.from - b.from);
    ui('bsub-lines-list').replaceChildren();
    activeIndex = -1;
}

function getActiveVideo() {
    const primary = document.querySelector('.bpx-player-video-wrap video, #bilibili-player video');
    if (primary) return primary;
    const videos = [...document.querySelectorAll('video')];
    return videos.find(item => Number.isFinite(item.duration) && item.duration > 0) || videos[0] || null;
}

function seekVideoTo(seconds) {
    const video = getActiveVideo();
    if (!video) return false;

    const seek = () => {
        const duration = Number(video.duration);
        video.currentTime = Number.isFinite(duration) && duration > 0
            ? Math.min(seconds, Math.max(duration - 0.05, 0))
            : seconds;
    };
    if (video.readyState === 0) video.addEventListener('loadedmetadata', seek, { once: true });
    else seek();
    return true;
}

function renderSubtitleLines() {
    const list = ui('bsub-lines-list');
    if (!list) return;
    if (list.childElementCount) return;
    activeIndex = -1;

    const countEl = ui('bsub-lines-count');
    if (countEl) countEl.textContent = lines.length ? `字幕 ${lines.length} 行` : '暂无字幕';

    if (!lines.length) {
        const empty = document.createElement('div');
        empty.className = 'bsub-history-empty';
        empty.textContent = '暂无字幕';
        list.appendChild(empty);
        return;
    }

    const fragment = document.createDocumentFragment();
    lines.forEach((line, index) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'bsub-line';
        row.dataset.index = String(index);
        if (line.from !== null) row.dataset.start = String(line.from);
        row.title = '跳转到该时间点';

        const time = document.createElement('span');
        time.className = 'bsub-line-time';
        time.textContent = line.from !== null ? formatTimestamp(line.from) : '--:--';
        const text = document.createElement('span');
        text.className = 'bsub-line-text';
        text.textContent = line.content;
        row.append(time, text);
        fragment.appendChild(row);
    });
    list.appendChild(fragment);
}

function setActiveSubtitleLine(index, scroll = true) {
    const list = ui('bsub-lines-list');
    if (!list || index === activeIndex) return;

    const previous = list.children[activeIndex];
    if (previous) previous.classList.remove('active');
    activeIndex = index;
    if (index < 0) return;

    const row = list.children[index];
    if (!row) return;
    row.classList.add('active');
    if (scroll && follow) row.scrollIntoView({ block: 'nearest' });
}

function findSubtitleIndexAt(currentTime) {
    const target = currentTime + 0.25;
    let low = 0;
    let high = timeline.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        if (timeline[mid].from <= target) low = mid + 1;
        else high = mid;
    }
    return timeline[low - 1]?.index ?? -1;
}

function handlePlaybackTime() {
    const panel = ui('bsub-panel');
    if (!panel || !panel.classList.contains('visible') || view !== 'lines') return;
    if (videoListener) setActiveSubtitleLine(findSubtitleIndexAt(videoListener.video.currentTime));
}

function detachSubtitleFollow() {
    const entry = videoListener;
    if (entry) entry.video.removeEventListener('timeupdate', entry.handler);
    videoListener = null;
}

function attachSubtitleFollow() {
    detachSubtitleFollow();
    const video = getActiveVideo();
    if (!video) return;
    const handler = () => handlePlaybackTime();
    video.addEventListener('timeupdate', handler);
    videoListener = { video, handler };
    handlePlaybackTime();
}

function updateSubtitleFollowButton() {
    const button = ui('bsub-lines-follow');
    if (!button) return;
    button.setAttribute('aria-pressed', String(follow));
    button.textContent = follow ? '自动滚动' : '已暂停自动滚动';
}

export function setPanelView(next) {
    const panel = ui('bsub-panel');
    const button = ui('bsub-subtitles-btn');
    if (!panel) return;
    view = next === 'lines' ? 'lines' : 'summary';
    panel.classList.toggle('bsub-view-lines', view === 'lines');
    if (button) button.setAttribute('aria-pressed', String(view === 'lines'));

    if (view === 'lines') {
        setHistoryVisible(false);
        renderSubtitleLines();
        updateSubtitleFollowButton();
        attachSubtitleFollow();
    } else {
        detachSubtitleFollow();
    }
}

export function bindPlayer(onLoad) {
    ui('bsub-content').addEventListener('click', (event) => {
        if (!(event.target instanceof Element)) return;
        const timestamp = event.target.closest('.bsub-timestamp');
        if (!timestamp) return;

        event.preventDefault();
        event.stopPropagation();
        const seekSeconds = Number(timestamp.dataset.videoTime);
        if (!Number.isFinite(seekSeconds) || !seekVideoTo(seekSeconds)) {
            showToast('未找到视频播放器，请确认视频正在播放');
            return;
        }
        showToast(`已跳转到 ${formatTimestamp(seekSeconds)}`);
    });

    follow = GM_getValue(SUBTITLE_FOLLOW_KEY, true) !== false;
    updateSubtitleFollowButton();

    ui('bsub-subtitles-btn').addEventListener('click', () => {
        if (view === 'lines') {
            setPanelView('summary');
            return;
        }
        if (!lines.length) {
            onLoad();
            return;
        }
        setPanelView('lines');
    });

    ui('bsub-lines-follow').addEventListener('click', () => {
        follow = !follow;
        GM_setValue(SUBTITLE_FOLLOW_KEY, follow);
        updateSubtitleFollowButton();
        if (follow) handlePlaybackTime();
    });

    ui('bsub-lines-list').addEventListener('click', event => {
        if (!(event.target instanceof Element)) return;
        const row = event.target.closest('.bsub-line');
        if (!row) return;
        const start = Number(row.dataset.start);
        if (!Number.isFinite(start)) return;
        if (!seekVideoTo(start)) {
            showToast('未找到视频播放器，请确认视频正在播放');
            return;
        }
        setActiveSubtitleLine(Number(row.dataset.index));
        showToast(`已跳转到 ${formatTimestamp(start)}`);
    });

}
