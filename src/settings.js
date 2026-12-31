import {
    BACKGROUND_MODE_KEY, PROMPT_TEMPLATES, PROMPT_CUSTOM_LIMIT,
    createPromptId, getAIConfig, getBackgroundMode, getPromptLibrary,
    normalizePromptName, normalizePromptText, resolvePromptEntry,
    saveAIConfig, savePromptLibrary,
} from './config.js';
import { normalizeApiUrl, requestAISummary } from './chat.js';
import { ui, showToast, applyBackgroundMode } from './panel.js';

let draft;
let connection;
let afterSave;
let resume;

export function bindSettings(onSave) {
    afterSave = onSave;
    // 设置
    ui('bsub-gear').addEventListener('click', () => {
        openSettings();
    });

    // 设置弹窗事件
    ui('bsub-settings-cancel').addEventListener('click', closeSettings);
    ui('bsub-settings-save').addEventListener('click', saveSettings);
    ui('bsub-settings-test').addEventListener('click', testApiConnection);
    ui('bsub-settings-overlay').addEventListener('click', (e) => {
        if (e.target.id === 'bsub-settings-overlay') closeSettings();
    });

    const templateSelect = ui('bsub-prompt-template');
    const promptInput = ui('bsub-ai-prompt');
    templateSelect.addEventListener('change', () => {
        commitPromptDraft();
        selectPrompt(templateSelect.value);
    });
    promptInput.addEventListener('input', updatePromptToolsState);
    ui('bsub-prompt-save-as').addEventListener('click', savePromptAsNew);
    ui('bsub-prompt-reset').addEventListener('click', resetPromptToDefault);
    ui('bsub-prompt-delete').addEventListener('click', deletePromptEntry);
    for (const id of ['bsub-ai-url', 'bsub-ai-key', 'bsub-ai-model', 'bsub-forget-key']) {
        ui(id).addEventListener('input', cancelConnection);
    }
}

function selectPrompt(key) {
    disarmPromptDelete();
    const entry = resolvePromptEntry(draft, key) || resolvePromptEntry(draft, 'general');
    draft.active = entry.key;
    renderPromptSelect(draft, entry.key);
    ui('bsub-ai-prompt').value = entry.prompt;
    updatePromptToolsState();
}

let promptDeleteTimer = null;

function renderPromptSelect(library, selectedKey) {
    const select = ui('bsub-prompt-template');
    if (!select) return;
    const key = resolvePromptEntry(library, selectedKey) ? selectedKey : 'general';
    select.textContent = '';

    const builtinGroup = document.createElement('optgroup');
    builtinGroup.label = '内置模板';
    Object.entries(PROMPT_TEMPLATES).forEach(([id, template]) => {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = template.label
            + (Object.prototype.hasOwnProperty.call(library.overrides, id) ? '（已修改）' : '');
        builtinGroup.appendChild(option);
    });
    select.appendChild(builtinGroup);

    if (library.custom.length) {
        const customGroup = document.createElement('optgroup');
        customGroup.label = '自定义提示词';
        library.custom.forEach(item => {
            const option = document.createElement('option');
            option.value = 'custom:' + item.id;
            option.textContent = item.name;
            customGroup.appendChild(option);
        });
        select.appendChild(customGroup);
    }

    select.value = key;
}

function disarmPromptDelete() {
    clearTimeout(promptDeleteTimer);
    promptDeleteTimer = null;
    const deleteButton = ui('bsub-prompt-delete');
    if (!deleteButton || !deleteButton.classList.contains('armed')) return;
    deleteButton.classList.remove('armed');
    deleteButton.textContent = '删除';
}

// 按钮可用性取决于「文本框与条目原文的差异」，编辑后立即生效，不必先保存。
function updatePromptToolsState() {
    const promptInput = ui('bsub-ai-prompt');
    const resetButton = ui('bsub-prompt-reset');
    const deleteButton = ui('bsub-prompt-delete');
    if (!promptInput || !resetButton || !deleteButton) return;
    const library = draft;
    const entry = resolvePromptEntry(library, library.active);
    const isCustom = !!entry && entry.kind === 'custom';
    const original = !entry ? '' : (entry.kind === 'builtin' ? PROMPT_TEMPLATES[entry.id].prompt : entry.prompt);
    const differs = !!entry && promptInput.value.trim() !== original.trim();
    resetButton.disabled = !entry || isCustom || !differs;
    deleteButton.disabled = !isCustom;
    if (!isCustom) disarmPromptDelete();
}

// 把文本框内容写回当前选中的条目；未改动时不做任何写入。
function commitPromptDraft() {
    const promptInput = ui('bsub-ai-prompt');
    if (!promptInput) return false;
    const library = draft;
    const entry = resolvePromptEntry(library, library.active);
    if (!entry) return false;
    const text = normalizePromptText(promptInput.value);
    if (!text || text === entry.prompt) return false;

    if (entry.kind === 'builtin') {
        // 改回默认内容时自动取消覆盖，避免留下无意义的“已修改”标记。
        if (text === PROMPT_TEMPLATES[entry.id].prompt.trim()) delete library.overrides[entry.id];
        else library.overrides[entry.id] = text;
    } else {
        const item = library.custom.find(row => row.id === entry.id);
        if (!item) return false;
        item.prompt = text;
    }
    return true;
}

function savePromptAsNew() {
    const promptInput = ui('bsub-ai-prompt');
    if (!promptInput) return;
    const library = draft;
    if (library.custom.length >= PROMPT_CUSTOM_LIMIT) {
        showToast(`最多可保存 ${PROMPT_CUSTOM_LIMIT} 条自定义提示词`);
        return;
    }
    const text = normalizePromptText(promptInput.value);
    if (!text) {
        showToast('请先填写提示词');
        return;
    }

    const entry = resolvePromptEntry(library, library.active);
    let name = null;
    try {
        name = window.prompt('为这条提示词起个名字', (entry && entry.name) || '自定义提示词');
    } catch (error) {
        name = '';
    }
    if (name === null) return;

    const item = {
        id: createPromptId(),
        name: normalizePromptName(name) || `提示词 ${library.custom.length + 1}`,
        prompt: text,
    };
    library.custom.push(item);
    selectPrompt('custom:' + item.id);
    showToast('已添加，保存设置后生效');
}

function resetPromptToDefault() {
    delete draft.overrides[draft.active];
    selectPrompt(draft.active);
}

function deletePromptEntry() {
    const deleteButton = ui('bsub-prompt-delete');
    const promptInput = ui('bsub-ai-prompt');
    const library = draft;
    const entry = resolvePromptEntry(library, library.active);
    if (!deleteButton || !promptInput || !entry || entry.kind !== 'custom') return;

    // 二次确认：3 秒内未再次点击则自动取消。
    if (!deleteButton.classList.contains('armed')) {
        deleteButton.classList.add('armed');
        deleteButton.textContent = '确认删除？';
        clearTimeout(promptDeleteTimer);
        promptDeleteTimer = setTimeout(disarmPromptDelete, 3000);
        return;
    }

    disarmPromptDelete();
    library.custom = library.custom.filter(row => row.id !== entry.id);
    selectPrompt('general');
}

export function openSettings(onConfigured) {
    resume = onConfigured;
    ui('bsub-settings-save').textContent = resume ? '保存并生成' : '保存';
    const c = getAIConfig();
    draft = getPromptLibrary();
    ui('bsub-ai-url').value = c.apiUrl;
    const key = ui('bsub-ai-key');
    key.value = '';
    key.placeholder = c.apiKey ? '已保存，留空沿用' : '输入 API 密钥';
    ui('bsub-forget-key').checked = false;
    ui('bsub-forget-key').parentElement.hidden = !c.apiKey;
    ui('bsub-ai-model').value = c.model;
    ui('bsub-subtitle-preference').value = c.subtitlePreference;
    ui('bsub-bg-mode').value = getBackgroundMode();
    selectPrompt(draft.active);
    ui('bsub-settings-overlay').classList.add('visible');
    (c.apiKey ? ui('bsub-ai-url') : key).focus();
}

export function cancelResume() {
    resume = null;
    ui('bsub-settings-save').textContent = '保存';
}

export function closeSettings() {
    cancelResume();
    cancelConnection();
    disarmPromptDelete();
    ui('bsub-ai-key').value = '';
    ui('bsub-settings-overlay').classList.remove('visible');
    draft = null;
}

function readConnection() {
    const saved = getAIConfig();
    const apiUrl = normalizeApiUrl(ui('bsub-ai-url').value);
    let apiKey = ui('bsub-ai-key').value.trim();
    if (!apiKey && saved.apiKey && !ui('bsub-forget-key').checked) {
        if (apiUrl !== normalizeApiUrl(saved.apiUrl)) {
            throw new Error('地址已更改，请输入新密钥或勾选清除已存密钥');
        }
        apiKey = saved.apiKey;
    }
    if (apiUrl && !/^https?:$/.test(new URL(apiUrl).protocol)) throw new Error('请填写 HTTP 或 HTTPS 地址');
    return { apiUrl, apiKey, model: ui('bsub-ai-model').value.trim() };
}

function cancelConnection() {
    connection?.abort();
    connection = null;
    ui('bsub-settings-test').disabled = false;
    ui('bsub-settings-test').textContent = '测试连接';
    ui('bsub-settings-test-result').textContent = '';
}

async function testApiConnection() {
    const button = ui('bsub-settings-test');
    const result = ui('bsub-settings-test-result');
    const controller = new AbortController();
    connection = controller;
    const timer = setTimeout(() => controller.abort(), 20000);
    button.disabled = true;
    button.textContent = '正在测试…';
    result.textContent = '';
    try {
        const config = readConnection();
        if (!config.apiUrl || !config.apiKey || !config.model) throw new Error('请填写地址、密钥和模型');
        await requestAISummary(config, {
            model: config.model,
            messages: [{ role: 'user', content: 'Reply with OK' }],
            max_tokens: 16,
            stream: true,
        }, controller.signal, () => {});
        if (connection !== controller) return;
        result.textContent = '连接成功';
        result.style.color = '#34c759';
    } catch (error) {
        if (connection !== controller) return;
        result.textContent = controller.signal.aborted ? '连接超时' : error.message;
        result.style.color = '#ff3b30';
    } finally {
        clearTimeout(timer);
        if (connection === controller) {
            connection = null;
            button.disabled = false;
            button.textContent = '测试连接';
        }
    }
}

function saveSettings() {
    const previous = getAIConfig();
    const subtitlePreference = ui('bsub-subtitle-preference').value;
    try {
        const config = readConnection();
        if (resume && (!config.apiKey || !config.apiUrl || !config.model)) {
            throw new Error('请填写地址、密钥和模型');
        }
        commitPromptDraft();
        savePromptLibrary(draft);
        saveAIConfig({ ...config, subtitlePreference, prompt: resolvePromptEntry(draft, draft.active).prompt });
        GM_setValue(BACKGROUND_MODE_KEY, ui('bsub-bg-mode').value);
    } catch (error) {
        showToast('保存失败：' + error.message);
        return;
    }
    const onConfigured = resume;
    closeSettings();
    applyBackgroundMode();
    showToast('已保存');
    afterSave(previous.subtitlePreference !== subtitlePreference);
    onConfigured?.();
}
