import { getAIConfig, isAIConfigured } from './config.js';
import { currentVideo } from './video.js';
import { mount, mountLauncher, showPanel, showToast, status, ui } from './panel.js';
import { bindPlayer, setLines, setPanelView, watchSubtitleHint } from './player.js';
import { bindHistory, savedSummary, saveSummary, removeSummaryFromHistory, setHistoryVisible } from './history.js';
import { bindSettings, closeSettings, openSettings, cancelResume } from './settings.js';
import { loadSubtitles } from './subtitles.js';
import { requestAISummary } from './chat.js';
import { annotateHeadingTimestamps, SUMMARY_HEADING_PROMPT, subtitleToPromptText } from './transcript.js';
import { renderMarkdown } from './markdown.js';

let video;
let subtitle;
let summary = '';
let unsaved = false;
let active;
let subtitleAvailable = null;

function updateLauncher() {
    const dot = ui('bsub-dot');
    const missing = subtitleAvailable === false && !subtitle && !active && !summary;
    dot.classList.toggle('generating', !!active);
    dot.classList.toggle('no-subtitle', missing);
    dot.textContent = missing ? '无字幕' : 'AI 总结';
    dot.title = missing ? '播放器未显示字幕，可点击查看历史或手动获取' :
        active || summary ? '查看总结' : '开始 AI 总结 (Alt + Shift + A)';
}

function updateControls() {
    updateLauncher();
    const refresh = ui('bsub-refresh');
    refresh.classList.toggle('busy', !!active);
    refresh.title = active ? '停止' : '重新生成';
    refresh.setAttribute('aria-label', refresh.title);
    ui('bsub-actions').hidden = !summary || !!active;
    const clear = ui('bsub-clear-btn');
    clear.textContent = unsaved ? '丢弃草稿' : '清空';
    clear.title = unsaved ? '丢弃本次输出并恢复历史总结' : '清空本视频总结';
    const count = ui('bsub-line-count');
    count.disabled = !subtitle;
    count.classList.toggle('copyable', !!subtitle);
    count.textContent = subtitle ? '字幕 ' + subtitle.body.length + ' 行' : '字幕';
    count.title = subtitle ? '复制字幕' : '点击字幕图标加载';
}

function display(markdown, draft = false) {
    summary = markdown;
    unsaved = draft;
    const content = ui('bsub-content');
    content.classList.remove('streaming');
    const scroll = content.scrollTop;
    content.innerHTML = renderMarkdown(markdown);
    content.scrollTop = scroll;
    updateControls();
}

function restore(text) {
    active?.abort();
    active = null;
    setPanelView('summary');
    display(text);
    status(text ? '已恢复历史总结' : '就绪');
}

// 先使旧任务失效，再挂载新视频。路由通知之外，每次异步返回也核对实际地址。
function syncVideo() {
    const next = currentVideo();
    if (video?.route === next.route) return;
    if (video) cancelResume();
    video = next;
    subtitle = null;
    setLines([]);
    setHistoryVisible(false);
    ui('bsub-panel').classList.remove('visible');
    restore(savedSummary(next.key));
    ui('bsub-content').scrollTop = 0;
}

function isCurrent(controller) {
    return controller === active && video.route === currentVideo().route;
}

function buildRequest(config, subtitle) {
    return {
        model: config.model,
        messages: [{
            role: 'user',
            content: [config.prompt, SUMMARY_HEADING_PROMPT, subtitleToPromptText(subtitle)].join('\n\n'),
        }],
        temperature: 0.7,
        stream: true,
    };
}

async function run(linesOnly = false) {
    syncVideo();
    if (active) return;
    showPanel();
    setHistoryVisible(false);
    const config = getAIConfig();
    if (!linesOnly && !isAIConfigured(config)) {
        status('请先完成设置');
        const route = video.route;
        openSettings(() => {
            if (currentVideo().route === route && isAIConfigured()) run();
        });
        return;
    }

    const controller = new AbortController();
    active = controller;
    const content = ui('bsub-content');
    let timer;
    let timedOut = false;
    const preview = document.createTextNode('');
    updateControls();
    try {
        if (!subtitle) {
            status('正在获取字幕…');
            const loaded = await loadSubtitles(video, config.subtitlePreference, controller.signal);
            if (!isCurrent(controller)) return;
            controller.signal.throwIfAborted();
            subtitle = loaded;
            setLines(subtitle.body);
            updateControls();
        }
        if (linesOnly) {
            setPanelView('lines');
            status('字幕已加载');
            return;
        }

        setPanelView('summary');
        status('正在生成…');
        const title = document.title;
        content.replaceChildren(preview);
        content.classList.add('streaming');
        content.scrollTop = 0;
        timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, 120000);
        const text = await requestAISummary(config, buildRequest(config, subtitle), controller.signal, delta => {
            if (active !== controller || controller.signal.aborted) return;
            preview.appendData(delta);
        });
        if (!isCurrent(controller)) return;
        controller.signal.throwIfAborted();
        const result = annotateHeadingTimestamps(text, subtitle);
        const saved = saveSummary(video.key, title, result);
        display(result, !saved);
        status(saved ? '已完成' : '已完成，未保存历史', saved ? '#34a759' : '#df8400');
    } catch (error) {
        if (!isCurrent(controller)) return;
        const reason = timedOut ? '生成超时' : controller.signal.aborted ? '已停止' : error.message;
        // 残稿仅保留在当前面板，可复制和导出。已有完整记录可从历史恢复。
        const partial = preview.data.trim();
        display(partial || summary, !!partial || unsaved);
        status(partial ? '已中断，未保存' : reason, '#df8400');
        if (!summary && !controller.signal.aborted) content.textContent = reason;
        if (summary && reason) showToast(reason);
    } finally {
        clearTimeout(timer);
        if (active === controller) {
            active = null;
            updateControls();
        }
    }
}

async function copy(text) {
    if (!text) return;
    try {
        if (typeof GM_setClipboard === 'function') await GM_setClipboard(text);
        else await navigator.clipboard.writeText(text);
        showToast('已复制');
    } catch {
        showToast('复制失败，请检查剪贴板权限');
    }
}

function downloadSummaryAsMarkdown() {
    if (!summary) return;
    const videoKey = video.key || 'bili-lens-summary';
    const blob = new Blob([summary], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${videoKey}-summary.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function togglePanel() {
    if (!ui('bsub-panel')) initializePanel();
    syncVideo();
    const panel = ui('bsub-panel');
    if (panel.classList.contains('visible')) panel.classList.remove('visible');
    else if (summary || active) showPanel();
    else if (subtitleAvailable === false && !subtitle) {
        showPanel();
        status('无字幕');
        ui('bsub-content').textContent = '播放器未显示字幕。如需尝试获取，请点击上方的重新生成按钮。';
    } else run();
}

function bindActions() {
    ui('bsub-close').addEventListener('click', () => ui('bsub-panel').classList.remove('visible'));
    ui('bsub-refresh').addEventListener('click', () => {
        syncVideo();
        if (active) active.abort();
        else run();
    });
    ui('bsub-copy-btn').addEventListener('click', () => copy(summary));
    ui('bsub-download-btn').addEventListener('click', downloadSummaryAsMarkdown);
    ui('bsub-clear-btn').addEventListener('click', () => {
        if (unsaved) return restore(savedSummary(video.key));
        if (removeSummaryFromHistory(video.key)) restore('');
    });
    ui('bsub-line-count').addEventListener('click', () => copy(subtitle?.body.map(line => line.content).join('\n')));
}

function initializePanel() {
    mount();
    bindHistory(restore);
    bindPlayer(() => run(true));
    bindSettings(preferenceChanged => {
        if (preferenceChanged) {
            active?.abort();
            subtitle = null;
            setLines([]);
        }
        updateControls();
        if (!active && !summary) status('就绪');
    });
    bindActions();
    window.addEventListener('popstate', syncVideo);
    if (window.navigation) {
        window.navigation.addEventListener('currententrychange', syncVideo);
    } else {
        setInterval(() => {
            if (!document.hidden && (active || ui('bsub-panel').classList.contains('visible'))) syncVideo();
        }, 1000);
    }
    document.addEventListener('visibilitychange', syncVideo);
}

function start() {
    mountLauncher(togglePanel);
    watchSubtitleHint(value => {
        subtitleAvailable = value;
        updateLauncher();
    });
    window.addEventListener('keydown', event => {
        if (event.repeat || event.defaultPrevented) return;
        if (ui('bsub-settings-overlay')?.classList.contains('visible')) {
            if (event.key === 'Escape') closeSettings();
            return;
        }
        if (event.target?.isContentEditable || event.target?.matches?.('input, textarea, select')) return;
        if (event.altKey && event.shiftKey && event.code === 'KeyA') {
            event.preventDefault();
            togglePanel();
        } else if (event.key === 'Escape') {
            ui('bsub-panel')?.classList.remove('visible');
        }
    });
}

if (window.top === window.self) {
    if (document.readyState === 'complete') start();
    else window.addEventListener('load', start, { once: true });
}
