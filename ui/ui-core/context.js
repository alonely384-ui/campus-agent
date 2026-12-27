export function validateScope(scope, files) {
    const unique = [...new Set(files)].filter(Boolean);
    if (scope === 'all')
        return [];
    if (scope === 'single' && unique.length !== 1)
        throw Error('请选择一篇论文');
    if (scope === 'multiple' && (unique.length < 2 || unique.length > 8))
        throw Error('请选择2至8篇论文');
    return unique;
}
export function readingUrl(file, page) {
    return 'reader.html?paper=' + encodeURIComponent(file) + '&page=' + Math.max(1, Math.floor(page) || 1);
}
