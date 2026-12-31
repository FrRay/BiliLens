export function formatTimestamp(seconds) {
    const totalSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const remainingSeconds = totalSeconds % 60;
    const pad = value => String(value).padStart(2, '0');
    return hours > 0
        ? `${pad(hours)}:${pad(minutes)}:${pad(remainingSeconds)}`
        : `${pad(minutes)}:${pad(remainingSeconds)}`;
}

export function parseTimestamp(timestamp) {
    const parts = timestamp.split(':').map(Number);
    if (parts.length < 2 || parts.length > 3 || parts.some(part => !Number.isInteger(part) || part < 0)) {
        return null;
    }
    const seconds = parts.pop();
    const minutes = parts.pop();
    if ((parts.length && minutes >= 60) || seconds >= 60) return null;
    const hours = parts[0] || 0;
    return hours * 3600 + minutes * 60 + seconds;
}

export const SUMMARY_HEADING_PROMPT = '请严格按以下格式输出：先在开头用一段话概括整个视频（不要小标题、不要时间点），再用 Markdown 小标题分段展开；每个小标题文字的末尾必须加上 [MM:SS] 格式的时间点（取自字幕行首的时间标记）；不要另写“关键节点”小节。';

export function subtitleToPromptText(json) {
    const body = json?.body || [];
    return body
        .map(item => {
            const content = item?.content?.trim();
            if (!content) return '';
            const startTime = item.from;
            return Number.isFinite(startTime) && startTime >= 0
                ? `[${formatTimestamp(startTime)}] ${content}`
                : content;
        })
        .filter(Boolean)
        .join('\n');
}

// 给 AI 总结的小标题自动补 [MM:SS]：不依赖模型听话，用字幕原文的词频做匹配。
// 模型自己写了时间点就保留；没写的话，从当前标题往后的字幕里找最像的一句，取它的 from。
function makeBigramSet(text) {
    const normalized = String(text || '').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
    const set = new Set();
    for (let i = 0; i < normalized.length - 1; i++) set.add(normalized.slice(i, i + 2));
    return set;
}

export function annotateHeadingTimestamps(markdown, json) {
    const lines = String(markdown || '').split('\n');
    const headingIndexes = [];
    let inCodeFence = false;
    for (let i = 0; i < lines.length; i++) {
        if (/^\s*```/.test(lines[i])) { inCodeFence = !inCodeFence; continue; }
        if (!inCodeFence && /^(#{1,6})[ \t]+\S/.test(lines[i])) headingIndexes.push(i);
    }
    const timestamp = /\[\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*\]/;
    if (headingIndexes.every(i => timestamp.test(lines[i]))) return markdown;

    const anchors = (json?.body || [])
        .map(item => ({
            from: item.from,
            grams: makeBigramSet(item?.content),
        }))
        .filter(anchor => Number.isFinite(anchor.from) && anchor.from >= 0 && anchor.grams.size);
    if (!anchors.length) return markdown;

    const docFreq = new Map();
    anchors.forEach(anchor => anchor.grams.forEach(gram => {
        docFreq.set(gram, (docFreq.get(gram) || 0) + 1);
    }));
    const weightOf = gram => Math.log((anchors.length + 1) / ((docFreq.get(gram) || 0) + 0.5));

    let previousAnchor = 0;
    headingIndexes.forEach((lineIndex, h) => {
        const line = lines[lineIndex];
        const existingTime = line.match(timestamp);
        if (existingTime) {
            const seconds = parseTimestamp(existingTime[0].slice(1, -1).replace(/\s/g, ''));
            if (seconds !== null) {
                const found = anchors.findIndex(anchor => anchor.from >= seconds);
                previousAnchor = found < 0 ? previousAnchor : found;
            }
            return;
        }

        const title = line.replace(/^#{1,6}[ \t]+/, '').replace(/\s+$/, '');
        const nextIndex = h + 1 < headingIndexes.length ? headingIndexes[h + 1] : lines.length;
        const sectionText = lines.slice(lineIndex + 1, nextIndex).join('\n').slice(0, 1200);
        const titleGrams = makeBigramSet(title);
        const sectionGrams = makeBigramSet(sectionText);
        let bestIndex = -1;
        let bestScore = 0;
        for (let a = previousAnchor; a < anchors.length; a++) {
            let score = 0;
            // 每句字幕通常远短于整段总结，遍历短的一侧。
            for (const gram of anchors[a].grams) {
                if (titleGrams.has(gram)) score += weightOf(gram) * 3;
                if (sectionGrams.has(gram)) score += weightOf(gram);
            }
            if (score > bestScore) { bestScore = score; bestIndex = a; }
        }
        if (bestIndex < 0) bestIndex = previousAnchor;
        lines[lineIndex] = line.replace(/\s+$/, '') + ' [' + formatTimestamp(anchors[bestIndex].from) + ']';
        previousAnchor = bestIndex;
    });

    return lines.join('\n');
}
