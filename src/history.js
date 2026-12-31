import { currentVideo, historyVideoUrl } from './video.js';
import { ui, showToast } from './panel.js';

const SUMMARY_HISTORY_KEY = 'summary_history_v1';
const SUMMARY_HISTORY_LIMIT = 20;
const SUMMARY_HISTORY_MAX_LENGTH = 100000;

function readHistory() {
    const stored = GM_getValue(SUMMARY_HISTORY_KEY, []);
    if (!Array.isArray(stored)) return [];
    // 兼容旧版本将同一个视频的首页和 ?p=1 分开保存的情况。
    const unique = new Map();
    for (const entry of stored) {
        if (typeof entry?.summary !== 'string' || typeof entry.videoKey !== 'string' || !historyVideoUrl(entry.videoKey)) continue;
        const videoKey = entry.videoKey.replace(/-p1$/, '');
        if (!unique.has(videoKey)) unique.set(videoKey, { ...entry, videoKey });
    }
    return [...unique.values()];
}

function write(next) {
    try {
        GM_setValue(SUMMARY_HISTORY_KEY, next.slice(0, SUMMARY_HISTORY_LIMIT));
        return true;
    } catch {
        showToast('历史记录写入失败');
        return false;
    }
}

export function saveSummary(videoKey, title, summary) {
    if (!videoKey || !summary || summary.length > SUMMARY_HISTORY_MAX_LENGTH) return false;
    try {
        const previous = readHistory().filter(entry => entry.videoKey !== videoKey);
        return write([{ videoKey, title, summary, updatedAt: Date.now() }, ...previous]);
    } catch {
        return false;
    }
}

export function savedSummary(videoKey) {
    try {
        return videoKey && readHistory().find(entry => entry.videoKey === videoKey)?.summary || '';
    } catch {
        showToast('读取历史记录失败');
        return '';
    }
}

export function removeSummaryFromHistory(videoKey) {
    return write(readHistory().filter(entry => entry.videoKey !== videoKey));
}

let onCurrentChange;
export function bindHistory(onChange) {
    onCurrentChange = onChange;
    ui('bsub-history-btn').addEventListener('click', () => {
        setHistoryVisible(!ui('bsub-panel').classList.contains('bsub-show-history'));
    });
}

export function setHistoryVisible(visible) {
    const panel = ui('bsub-panel');
    const list = ui('bsub-history');
    const button = ui('bsub-history-btn');
    if (!panel || !list || !button) return;
    panel.classList.toggle('bsub-show-history', visible);
    button.setAttribute('aria-expanded', String(visible));
    list.style.display = visible ? 'block' : 'none';
    if (!visible) return;

    list.style.top = ui('bsub-bar').offsetHeight + 'px';
    renderSummaryHistory();
}

// 历史条目支持单条删除与整表清空，删除当前视频的条目时同步清空面板。
function renderSummaryHistory() {
    const list = ui('bsub-history');
    if (!list) return;
    list.replaceChildren();
    const entries = readHistory().slice(0, SUMMARY_HISTORY_LIMIT)
        .map(entry => ({ entry, url: historyVideoUrl(entry?.videoKey) }))
        .filter(item => item.url && typeof item.entry.summary === 'string');
    if (!entries.length) {
        const empty = document.createElement('div');
        empty.className = 'bsub-history-empty';
        empty.textContent = '暂无历史记录';
        list.appendChild(empty);
        return;
    }

    const toolbar = document.createElement('div');
    toolbar.className = 'bsub-history-toolbar';
    const count = document.createElement('span');
    count.className = 'bsub-history-count';
    count.textContent = `共 ${entries.length} 条`;
    const clearAll = document.createElement('button');
    clearAll.type = 'button';
    clearAll.className = 'bsub-history-clear';
    clearAll.textContent = '清空全部';
    let armed = false;
    let armTimer = null;
    const disarm = () => {
        armed = false;
        clearTimeout(armTimer);
        armTimer = null;
        clearAll.classList.remove('armed');
        clearAll.textContent = '清空全部';
    };
    clearAll.addEventListener('click', () => {
        if (!armed) {
            armed = true;
            clearAll.classList.add('armed');
            clearAll.textContent = '确认清空全部？';
            armTimer = setTimeout(disarm, 3000);
            return;
        }
        const currentKey = currentVideo().key;
        const hadCurrent = !!currentKey && entries.some(item => item.entry.videoKey === currentKey);
        disarm();
        if (!write([])) return;
        if (hadCurrent) onCurrentChange('');
        renderSummaryHistory();
        showToast('已清空全部历史记录');
    });
    toolbar.append(count, clearAll);
    list.appendChild(toolbar);

    const fragment = document.createDocumentFragment();
    entries.forEach(({ entry, url }) => {
        const item = document.createElement('div');
        item.className = 'bsub-history-item';

        const link = document.createElement('a');
        link.className = 'bsub-history-link';
        link.href = url;
        const title = document.createElement('span');
        title.className = 'bsub-history-title';
        title.textContent = typeof entry.title === 'string' && entry.title.trim() ? entry.title : entry.videoKey;
        const date = document.createElement('span');
        date.className = 'bsub-history-date';
        const time = new Date(entry.updatedAt);
        date.textContent = Number.isFinite(time.getTime())
            ? time.toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
            : '';
        link.append(title, date);
        link.addEventListener('click', event => {
            if (entry.videoKey !== currentVideo().key || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            setHistoryVisible(false);
            onCurrentChange(entry.summary);
        });

        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'bsub-history-remove';
        remove.title = '删除这条历史记录';
        remove.setAttribute('aria-label', '删除这条历史记录');
        remove.textContent = '×';
        remove.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            if (!removeSummaryFromHistory(entry.videoKey)) return;
            if (entry.videoKey === currentVideo().key) onCurrentChange('');
            renderSummaryHistory();
            showToast('已删除这条历史记录');
        });

        item.append(link, remove);
        fragment.appendChild(item);
    });
    list.appendChild(fragment);
}
