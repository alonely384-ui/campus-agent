export const providerLabels = {
    deepseek: 'DeepSeek', gemini: 'Gemini', dual: 'DeepSeek + Gemini', local: '本地研读', minimax: 'MiniMax'
};
export function currentProvider(profile, lead) {
    if (profile === 'deep')
        return lead === 'gemini' ? 'gemini' : 'dual';
    if (profile === 'local')
        return 'local';
    if (profile === 'minimax')
        return 'minimax';
    return 'deepseek';
}
export function supportsGemini(profiles) {
    const deep = profiles.find(p => p.id === 'deep');
    return !!deep?.available && !!deep.lead_options?.some(p => p.id === 'gemini');
}
export function scopeError(scope, count) {
    if (scope === 'single' && count !== 1)
        return '请选择一篇论文';
    if (scope === 'multiple' && (count < 2 || count > 8))
        return '请选择 2 至 8 篇论文';
    return null;
}
