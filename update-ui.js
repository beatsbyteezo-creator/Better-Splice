(() => {
  const ui = window.betterSplice;
  if (!ui) return;
  const byId = id => document.getElementById(id);
  const card = byId('update-card');
  const start = byId('update-start');
  let statusEvents = 0;
  function noteText(notes) {
    const raw = Array.isArray(notes) ? notes.map(entry => entry.note || '').join('\n') : String(notes || '');
    const document = new DOMParser().parseFromString(raw.replace(/<\/(?:p|li|h[1-6])>/gi,'\n$&'),'text/html');
    return document.body.textContent.trim().slice(0,3000);
  }
  function render(state) {
    if (!state) return;
    byId('installed-version').textContent = 'v' + state.currentVersion;
    const {status,version} = state;
    const showMeter = status === 'downloading' || status === 'installing';
    const busy = showMeter || status === 'preparing';
    const visible = Boolean(version) && (busy || status === 'error' || status === 'available');
    const required = state.required !== false;
    if (!visible) {
      if (card.open) card.close();
      return;
    }
    document.dispatchEvent(new Event('update-visible'));
    const presentation = required ? 'required' : 'notice';
    if (card.open && card.dataset.presentation !== presentation) card.close();
    card.dataset.presentation = presentation;
    if (!card.open) {
      if (required) {
        if (byId('welcome')?.open) byId('welcome').close();
        card.showModal();
      }
      else card.show();
    }
    byId('update-title').textContent = required ? 'Atualização obrigatória' : 'Atualização disponível';
    byId('update-requirement').hidden = !required;
    byId('update-notes').hidden = !required;
    byId('update-version').textContent = 'Versão ' + version;
    byId('update-notes').textContent = noteText(state.notes) || 'Uma nova versão do Better Splice está disponível.';
    byId('update-progress').hidden = !busy && status !== 'error';
    byId('update-phase').textContent = status === 'installing' ? 'Instalando e reiniciando o app…'
      : status === 'preparing' ? 'Preparando atualização…'
      : status === 'error' ? state.message : 'Baixando atualização…';
    const percent = Math.floor(state.percent || 0);
    byId('update-percent').textContent = showMeter ? percent + '%' : '';
    byId('update-meter').hidden = !showMeter;
    byId('update-meter').value = percent;
    start.hidden = busy;
    start.disabled = busy;
    start.textContent = status === 'error' ? 'Tentar novamente' : 'Atualizar agora';
  }
  card.addEventListener('cancel',event => event.preventDefault());
  start.onclick = async () => {
    start.disabled = true;
    const seen = statusEvents;
    try {
      const state = await ui.startUpdate();
      if (seen === statusEvents) render(state);
    } catch (error) {
      console.error(error);
      if (seen !== statusEvents) return;
      byId('update-progress').hidden = false;
      byId('update-phase').textContent = 'Não foi possível iniciar a atualização. Tente novamente.';
      start.disabled = false;
    }
  };
  ui.onUpdateStatus(state => {
    statusEvents++;
    render(state);
  });
  const seen = statusEvents;
  ui.updateState().then(state => {
    if (seen === statusEvents) render(state);
  }).catch(console.error);
})();
