(() => {
  const ui = window.betterSplice;
  if (!ui) return;
  const byId = id => document.getElementById(id);
  let dismissed;
  const card = byId('update-card');
  function noteText(notes) {
    const raw = Array.isArray(notes) ? notes.map(entry => entry.note || '').join('\n') : String(notes || '');
    const document = new DOMParser().parseFromString(raw.replace(/<\/(?:p|li|h[1-6])>/gi,'\n$&'),'text/html');
    return document.body.textContent.trim().slice(0,3000);
  }
  function render(state) {
    if (!state) return;
    byId('installed-version').textContent = 'v' + state.currentVersion;
    card.dataset.version = state.version || '';
    const {status,version} = state;
    const busy = status === 'downloading' || status === 'installing';
    card.hidden = !version || (!busy && status !== 'error' && (status !== 'available' || dismissed === version));
    if (card.hidden) return;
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
    byId('update-dismiss').hidden = busy;
  }
  byId('update-dismiss').onclick = () => { dismissed = card.dataset.version; card.hidden = true; };
  byId('update-start').onclick = () => ui.startUpdate().then(render).catch(console.error);
  ui.onUpdateStatus(render);
  ui.updateState().then(render).catch(console.error);
})();
