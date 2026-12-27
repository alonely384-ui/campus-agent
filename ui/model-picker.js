// Only select a provider for this request; never rewrite server-wide settings.
(() => {
  const picker = document.getElementById('modelProfile');
  if (!picker) return;
  const lead = document.getElementById('deepLead');
  const control = document.getElementById('deepLeadControl');
  function showLead() {
    if (control) control.hidden = picker.value !== 'deep';
  }
  window.restoreDeepLead = session => {
    if (lead) {
      const saved = session?.deepLead;
      const alt = lead.options?.[1]?.value;
      lead.value = (saved === 'minimax' || saved === 'gemini') ? (alt || saved) : 'deepseek';
    }
    showLead();
  };
  showLead();
  window.hjProfileReady=HJ.once('/model-profiles').then(({profiles, offline_only}) => {
    for (const profile of profiles) {
      const option = Array.from(picker.options).find(item => item.value === profile.id);
      if (!option) continue;
      option.textContent = `${profile.label}${profile.model ? ' · ' + profile.model : ''} · ${profile.status}`;
      option.disabled = !profile.available;
    }
    const deepProfile = profiles.find(item => item.id === 'deep');
    if (lead && Array.isArray(deepProfile?.lead_options) && lead.options?.length >= 2) {
      deepProfile.lead_options.forEach((opt, idx) => {
        if (lead.options[idx] && opt?.id && opt?.label) {
          lead.options[idx].value = opt.id;
          lead.options[idx].textContent = opt.label;
        }
      });
    }
    const active = typeof window.activeSession === 'function' ? window.activeSession() : null;
    if (active?.modelProfile) picker.value = active.modelProfile;
    window.restoreDeepLead(active);


    const notice = document.getElementById('modelModeNotice');
    if (notice && offline_only) {
      notice.textContent = '离线模式：已下载论文可单篇研读、查看引用与原文；下载和在线推荐不可用。';
      notice.hidden = false;
    }
    if (picker.selectedOptions[0]?.disabled) picker.title = '当前模型未就绪，请手动选择可用模型';
    return profiles;
  }).catch(() => {
    // Older deployments keep their original default endpoint usable.
    picker.title = '模型状态暂不可用；当前仍使用默认云模型';
  });
  picker.addEventListener('change', () => {
    showLead();
    window.dispatchEvent(new CustomEvent('campus:model-profile-change'));
  });
})();
