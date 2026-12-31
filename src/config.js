const DEFAULT_API_URL = 'https://apihub.agnes-ai.com/v1/chat/completions';
const DEFAULT_MODEL = 'agnes-2.5-flash';
export const DEFAULT_PROMPT = '你是视频总结助手（不要透露你的身份或其他信息）。根据字幕内容，开头先用一段话概括整个视频（不要小标题、不要时间点），再用 Markdown 小标题分段总结；每个小标题文字的末尾加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记），不要另写“关键节点”小节。精简总结不啰嗦。只输出内容正文：';
export const PROMPT_TEMPLATES = {
    general: {
        label: '通用总结',
        prompt: DEFAULT_PROMPT,
    },
    outline: {
        label: '要点提纲',
        prompt: '根据字幕整理一份简明提纲。开头先用一段话概括整个视频（不要小标题、不要时间点），再用 Markdown 小标题分段，用项目符号按主题归纳核心观点、重要事实与结论；每个小标题文字的末尾加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记），不要另写“关键节点”小节。精简总结不啰嗦。只输出内容正文：',
    },
    study: {
        label: '学习笔记',
        prompt: '根据字幕整理学习笔记。开头先用一段话概括整个视频（不要小标题、不要时间点），再用清晰的 Markdown 小标题分段，包含核心概念、关键论据或步骤、示例和待复习问题；每个小标题文字的末尾加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记），不要另写“关键节点”小节。精简总结不啰嗦。只输出内容正文：',
    },
    action: {
        label: '行动清单',
        prompt: '根据字幕提取可执行的行动项。开头先用一段话概括整个视频（不要小标题、不要时间点），再用 Markdown 小标题分段和复选列表，按优先级整理任务、所需条件、注意事项与预期结果；每个小标题文字的末尾加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记），不要另写“关键节点”小节。精简总结不啰嗦。只输出内容正文：',
    },
    narrative: {
        label: '视频叙事',
        prompt: '你是视频理解助手（不要透露你的身份或其他信息）。根据字幕内容理解此视频的叙事节奏：开头先用一段话概括整个视频（不要小标题、不要时间点），再用 Markdown 小标题分段总结；每个小标题文字的末尾加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记），不要另写“关键节点”小节。精简总结不啰嗦。只输出内容正文：',
    },
};

const AI_CONFIG_KEYS = {
    apiUrl: 'ai_api_url',
    apiKey: 'ai_api_key',
    model: 'ai_model',
    prompt: 'ai_prompt',
    subtitlePreference: 'subtitle_preference',
};

export function getAIConfig() {
    const savedModel = GM_getValue(AI_CONFIG_KEYS.model, DEFAULT_MODEL);
    return {
        // 已保存的配置优先；新安装时预填推荐的 Agnes 配置。
        apiUrl: GM_getValue(AI_CONFIG_KEYS.apiUrl, DEFAULT_API_URL),
        apiKey: GM_getValue(AI_CONFIG_KEYS.apiKey, ''),
        // 兼容旧版本：2.0 已弃用时，自动迁移到当前默认模型。
        model: savedModel === 'agnes-2.0-flash' ? DEFAULT_MODEL : savedModel,
        prompt: getActivePromptText(),
        subtitlePreference: GM_getValue(AI_CONFIG_KEYS.subtitlePreference, 'ai-zh'),
    };
}

export function saveAIConfig(config) {
    // 更换地址时，避免写入中断后旧密钥和新地址配对。
    if (GM_getValue(AI_CONFIG_KEYS.apiUrl, DEFAULT_API_URL) !== config.apiUrl) {
        GM_setValue(AI_CONFIG_KEYS.apiKey, '');
    }
    GM_setValue(AI_CONFIG_KEYS.apiUrl, config.apiUrl);
    GM_setValue(AI_CONFIG_KEYS.apiKey, config.apiKey);
    GM_setValue(AI_CONFIG_KEYS.model, config.model);
    GM_setValue(AI_CONFIG_KEYS.prompt, config.prompt);
    GM_setValue(AI_CONFIG_KEYS.subtitlePreference, config.subtitlePreference);
}

// ---- 背景模式：节能（默认，无模糊）/ 高斯模糊 ----
export const BACKGROUND_MODE_KEY = 'background_mode';
export const BACKGROUND_MODE_BLUR = 'blur';
export const BACKGROUND_MODE_ECO = 'eco';

export function getBackgroundMode() {
    return GM_getValue(BACKGROUND_MODE_KEY, BACKGROUND_MODE_ECO) === BACKGROUND_MODE_ECO
        ? BACKGROUND_MODE_ECO
        : BACKGROUND_MODE_BLUR;
}

export function isAIConfigured(c = getAIConfig()) {
    return !!(c.apiUrl && c.apiKey && c.model);
}

// ---- 提示词库 ----
// 一条提示词 = 内置模板（可改写，可恢复默认）或用户自建条目，均可保存多条。
const PROMPT_LIBRARY_KEY = 'prompt_library_v1';
export const PROMPT_CUSTOM_LIMIT = 30;
const PROMPT_NAME_MAX = 24;
const PROMPT_TEXT_MAX = 4000;

export function createPromptId() {
    return 'p_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

export function normalizePromptName(value) {
    const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
    return text.slice(0, PROMPT_NAME_MAX);
}

export function normalizePromptText(value) {
    return typeof value === 'string' ? value.trim().slice(0, PROMPT_TEXT_MAX) : '';
}

// 按文本反查内置模板，用于旧版本单条提示词的迁移。
function getBuiltinPromptId(prompt) {
    const text = normalizePromptText(prompt);
    if (!text) return '';
    return Object.keys(PROMPT_TEMPLATES).find(id => PROMPT_TEMPLATES[id].prompt.trim() === text) || '';
}

export function savePromptLibrary(library) {
    GM_setValue(PROMPT_LIBRARY_KEY, library);
}

export function getPromptLibrary() {
    const library = { overrides: {}, custom: [], active: '' };
    let raw = null;
    try {
        raw = GM_getValue(PROMPT_LIBRARY_KEY, null);
    } catch (error) {
        console.warn('[BiliLens] 读取提示词库失败:', error);
    }

    if (raw && typeof raw === 'object') {
        if (raw.overrides && typeof raw.overrides === 'object') {
            Object.keys(PROMPT_TEMPLATES).forEach(id => {
                const text = normalizePromptText(raw.overrides[id]);
                if (text) library.overrides[id] = text;
            });
        }
        if (Array.isArray(raw.custom)) {
            raw.custom.forEach(item => {
                if (!item || typeof item !== 'object') return;
                const prompt = normalizePromptText(item.prompt);
                if (!prompt) return;
                library.custom.push({
                    id: typeof item.id === 'string' && item.id ? item.id : createPromptId(),
                    name: normalizePromptName(item.name) || `提示词 ${library.custom.length + 1}`,
                    prompt,
                });
            });
        }
        if (typeof raw.active === 'string') library.active = raw.active;
    } else {
        // 迁移：5.1.0 及更早版本只有一条 ai_prompt。
        const legacy = normalizePromptText(GM_getValue(AI_CONFIG_KEYS.prompt, DEFAULT_PROMPT));
        const builtinId = getBuiltinPromptId(legacy);
        if (builtinId) {
            library.active = builtinId;
        } else if (legacy) {
            const item = { id: createPromptId(), name: '自定义提示词', prompt: legacy };
            library.custom.push(item);
            library.active = 'custom:' + item.id;
        } else {
            library.active = 'general';
        }
        // 只在用户明确保存设置时写回。读取和取消编辑都不改动旧数据。
    }

    // 选中项被删除或数据损坏时回落到默认模板，避免出现空提示词。
    if (!resolvePromptEntry(library, library.active)) library.active = 'general';
    return library;
}

// key 为内置模板 id 或 'custom:<id>'；返回 null 表示该条目已不存在。
export function resolvePromptEntry(library, key) {
    if (!key || typeof key !== 'string') return null;
    if (key.indexOf('custom:') === 0) {
        const id = key.slice(7);
        const item = library.custom.find(row => row.id === id);
        if (!item) return null;
        return { key, kind: 'custom', id, name: item.name, prompt: item.prompt, adapted: false };
    }
    const template = PROMPT_TEMPLATES[key];
    if (!Object.hasOwn(PROMPT_TEMPLATES, key)) return null;
    const adapted = Object.prototype.hasOwnProperty.call(library.overrides, key);
    return {
        key,
        kind: 'builtin',
        id: key,
        name: template.label,
        prompt: adapted ? library.overrides[key] : template.prompt,
        adapted,
    };
}

// 当前生效的提示词：提示词库选中的条目优先，其次回落到 ai_prompt。
function getActivePromptText() {
    const library = getPromptLibrary();
    const entry = resolvePromptEntry(library, library.active);
    if (entry) return entry.prompt;
    return normalizePromptText(GM_getValue(AI_CONFIG_KEYS.prompt, DEFAULT_PROMPT)) || DEFAULT_PROMPT;
}
