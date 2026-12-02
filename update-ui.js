(() => {
  const ui = window.betterSplice;
  if (!ui) return;
  const byId = id => document.getElementById(id);
  const card = byId('update-card');
  function noteText(notes) {
    const raw = Array.isArray(notes) ? notes.map(entry => entry.note || '').join('\n') : String(notes || '');
    const document = new DOMParser().parseFromString(raw.replace(/<\/(?:p|li|h[1-6])>/gi,'\n$&'),'text/html');
    return document.body.textContent.trim().slice(0,3000);
  }
  function render(state) {
    if (!state) return;
    byId('installed-version').textContent = 'v' + state.currentVersion;
    const {status,version} = state;
    const busy = status === 'downloading' || status === 'installing';
    const visible = Boolean(version) && (busy || status === 'error' || status === 'available');
    const required = state.required !== false;
    if (!visible) {
      if (card.open) card.close();
      return;
    }
    const presentation = required ? 'required' : 'notice';
    if (card.open && card.dataset.presentation !== presentation) card.close();
    card.dataset.presentation = presentation;
    if (!card.open) {
      if (required) card.showModal();
      else card.show();
    }
    byId('update-title').textContent = required ? 'Atualização obrigatória' : 'Atualização disponível';
    byId('update-requirement').hidden = !required;
    byId('update-notes').hidden = !required;
    byId('update-version').textContent = 'Versão ' + version;
    byId('update-notes').textContent = noteText(state.notes) || 'Uma nova versão do Better Splice está disponível.';
    byId('update-progress').hidden = !busy && status !== 'error';
    byId('update-phase').textContent = status === 'installing' ? 'Instalando e reiniciando o app…'
      : status === 'error' ? state.message : 'Baixando atualização…';
    const percent = Math.floor(state.percent || 0);
    byId('update-percent').textContent = busy ? percent + '%' : '';
    byId('update-meter').hidden = !busy;
    byId('update-meter').value = percent;
    byId('update-start').hidden = busy;
    byId('update-start').textContent = status === 'error' ? 'Tentar novamente' : 'Atualizar agora';
  }
  card.addEventListener('cancel',event => event.preventDefault());
  byId('update-start').onclick = () => ui.startUpdate().then(render).catch(console.error);
  ui.onUpdateStatus(render);
  ui.updateState().then(render).catch(console.error);
})();
