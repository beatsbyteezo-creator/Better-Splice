const $ = selector => document.querySelector(selector);
const audio = $('audio');
const number = new Intl.NumberFormat('pt-BR');
const sampleSeconds = new Intl.NumberFormat('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2});
let current;
let request = 0;
const dock = $('#bottom-player');
const playerWave = $('#bottom-player-waveform');
const playerToggle = $('#bottom-player-toggle');
let playerSamples = [];
let playerPack;
let playingSample;
let pendingRowSeek;
let waveLoading = false;
let dockWave;
let activeWavePeaks;
let downloadTimer;
let activeDownload;
let searchTerm = '';
let searchMode = 'samples';
let samplePage = 1;
let sampleSearch;
let catalogKey;
let activeView = 'library';
let activeSidebar = 'home';
let packReturn;
let packLoad;
let library = { favorites:[],history:[] };
let downloadedSamples = new Set();
const seenPacks = new Set();
const packSampleCounts = new Map();
let recentPreviews = [];
let recordedPlayback;
let shelvesRequest = 0;
const recentRefreshInterval = 60000;
let lastRecentCheck = 0;
let recentCheckRunning = false;
let previewWarmTimer;
const waveStyle = {
  played:() => document.body.dataset.theme === 'light' ? '#475569' : '#e2e8f0',
  idle:'rgba(184,197,207,.56)',bars:384,barWidth:2,gap:1,cursor:true
};
const emptyWave = [.08];
let waveFrame;
let paintedRow;

function item(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(text, onClick, className) {
  const node = item('button', text, className);
  node.type = 'button';
  node.onclick = onClick;
  return node;
}
function renderPagination(nav,page,pages,go) {
  nav.replaceChildren();
  nav.hidden = pages <= 1;
  if (pages <= 1) return nav;
  const links = item('div','','pagination-pages');
  const previous = button('← Anterior',() => go(page - 1),'pagination-direction');
  const next = button('Próxima →',() => go(page + 1),'pagination-direction');
  previous.disabled = page === 1;
  next.disabled = page >= pages;
  const first = Math.floor((page - 1) / 10) * 10 + 1;
  for (let value = first; value <= Math.min(first + 9,pages); value++) {
    const link = button(number.format(value),() => { if (value !== page) go(value); },'pagination-page');
    link.setAttribute('aria-label','Página ' + number.format(value));
    link.dataset.page = String(value);
    if (value === page) link.setAttribute('aria-current','page');
    links.append(link);
  }
  nav.append(previous,links,next);
  if (pages > 10) {
    const jump = item('details','','pagination-jump');
    const trigger = item('summary','…');
    trigger.title = 'Ir para uma página · ' + number.format(pages) + ' páginas';
    trigger.setAttribute('aria-label',trigger.title);
    const form = item('form');
    const input = item('input');
    input.type = 'number';
    input.min = '1';
    input.max = String(pages);
    input.value = String(page);
    input.required = true;
    input.setAttribute('aria-label','Número da página');
    form.append(input,item('button','Ir'));
    form.onsubmit = event => {
      event.preventDefault();
      if (input.valueAsNumber !== page) go(input.valueAsNumber);
      jump.open = false;
    };
    jump.append(trigger,form);
    links.append(jump);
  }
  return nav;
}
function notice(message = '', retry) {
  const host = $('#notice');
  host.textContent = message;
  if (retry) host.append(button('Tentar novamente',retry,'destination-button'));
}
function loading(target, message) {
  const indicator = item('span','','studio-loader');
  const spinner = item('span','','sweep-line');
  spinner.setAttribute('aria-hidden','true');
  indicator.append(spinner,item('span',message));
  target.replaceChildren(indicator);
  target.setAttribute('aria-busy','true');
}
function dismissDownload() {
  const toast = $('#download-status');
  clearTimeout(downloadTimer);
  toast.classList.add('is-leaving');
  downloadTimer = setTimeout(() => { toast.classList.add('hidden'); toast.classList.remove('is-leaving'); },700);
}
$('#dismiss-download-status').onclick = dismissDownload;
$('#cancel-preview').onclick = () => activeDownload?.abort();
function downloadStatus(message, cover, state, retry, retryLabel = 'Tentar novamente') {
  clearTimeout(downloadTimer);
  const toast = $('#download-status');
  const art = $('#download-artwork');
  const progress = $('#download-progress-bar');
  $('#download-message').textContent = message;
  art.classList.toggle('hidden', !cover);
  if (cover) art.src = cover;
  toast.classList.remove('hidden','is-leaving');
  toast.classList.toggle('has-artwork',Boolean(cover));
  toast.classList.toggle('success',state === 'saved');
  toast.setAttribute('aria-busy',String(state === 'downloading'));
  progress.classList.toggle('hidden',state !== 'downloading');
  $('#cancel-preview').classList.toggle('hidden',state !== 'downloading');
  const retryButton = $('#retry-preview-download');
  retryButton.classList.toggle('hidden',!retry);
  retryButton.textContent = retryLabel;
  retryButton.onclick = retry || null;
  if (state !== 'downloading' && !retry) downloadTimer = setTimeout(dismissDownload,3600);
}
async function responseError(response) {
  const data = await response.json().catch(() => ({}));
  return Object.assign(new Error(data.error || 'O conteúdo está indisponível.'),{code:data.code});
}
async function api(route, options) {
  const response = await fetch('/api/' + route, options);
  if (!response.ok) throw await responseError(response);
  return response.json().catch(() => ({}));
}
RealWaveform.setCache({
  read: key => api('waveform-peaks?' + new URLSearchParams({key})),
  write: (key,peaks) => api('waveform-peaks',{method:'POST',body:JSON.stringify({key,peaks})})
});
const previewRetryMessage = 'A prévia demorou para carregar. Tentando novamente…';
async function withPreviewRetry(load, onRetry, signal) {
  try { return await load(); }
  catch (error) {
    signal?.throwIfAborted();
    if (error.code !== 'PREVIEW_TIMEOUT') throw error;
    onRetry?.();
    return load();
  }
}
function show(name, active) {
  const sequence = ++request;
  packLoad?.abort();
  packLoad = undefined;
  finishLoading($('#status'));
  clearTimeout(previewWarmTimer);
  activeView = name;
  activeSidebar = active;
  for (const id of ['library','details','preferences','favorites-view']) $('#' + id).hidden = id !== name;
  for (const id of ['home','browse','new-releases','settings','favorites']) {
    const link = $('#' + id);
    link.classList.toggle('is-active',id === active);
    if (id === active) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
  if (name === 'library') $('#catalog-title').textContent = $('#' + active).lastChild.textContent;
  $('#home-genres').hidden = active !== 'home';
  $('#favorite-shelf').hidden = active !== 'home' || !library.favorites.length;
  updatePlayedShelf();
  document.body.classList.toggle('pack-view-active',name === 'details');
  notice();
  $('.shell').scrollTop = 0;
  return sequence;
}
function applyLibrary(state) {
  library = state;
  downloadedSamples = new Set(state.history.map(entry => entry?.sampleId));
  const favoritePacks = state.favorites.filter(entry => entry.type === 'pack').map(entry => entry.pack);
  fillShelf('favorite-list',favoritePacks.slice(0,14));
  $('#favorite-list').hidden = !favoritePacks.length;
  $('#favorite-shelf').hidden = activeSidebar !== 'home' || !state.favorites.length;
  for (const control of document.querySelectorAll('.library-favorite')) updateFavorite(control);
  for (const badge of document.querySelectorAll('.downloaded-badge')) {
    badge.hidden = !downloadedSamples.has(badge.dataset.sample);
  }
}
function updateFavorite(control) {
  const saved = library.favorites.some(entry => entry.type === control.dataset.type && entry.id === control.dataset.id);
  control.textContent = saved ? '♥' : '♡';
  control.setAttribute('aria-pressed',String(saved));
  control.title = saved ? 'Remover dos favoritos' : 'Adicionar aos favoritos';
  control.setAttribute('aria-label',control.title + ' · ' + control.dataset.name);
}
function itemRoute(route,{id,reference}) {
  const query = new URLSearchParams({id});
  if (reference) query.set('reference',reference);
  return route + '?' + query;
}
function favoriteButton(type,record) {
  const control = button('',async () => {
    control.disabled = true;
    try {
      const state = await api('favorite',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({type,id:record.id,reference:record.reference,selected:control.getAttribute('aria-pressed') !== 'true'})});
      applyLibrary(state);
      if (activeView === 'favorites-view') renderFavorites();
    } catch (error) { notice(error.message); }
    finally { control.disabled = false; }
  },'library-favorite');
  control.dataset.type = type;
  control.dataset.id = record.id;
  control.dataset.name = record.name;
  updateFavorite(control);
  return control;
}
function renderFavorites() {
  const content = $('#favorite-content');
  const packs = library.favorites.filter(entry => entry.type === 'pack');
  const samples = library.favorites.filter(entry => entry.type === 'sample');
  const grid = item('div','','catalog-list');
  grid.append(...packs.map(entry => card(entry.pack)));
  const list = item('div','','local-list');
  for (const {sample,locator} of samples) {
    const row = item('article','','local-record');
    const details = item('div');
    details.append(item('strong',sample.name),item('p',sample.packName || locator.pack?.name || sample.category,'muted'));
    const listen = button('Ouvir prévia',async () => {
      listen.disabled = true;
      try {
        const fresh = await api('favorite-sample?id=' + encodeURIComponent(sample.id));
        if (!fresh.hasPreview) throw new Error('Este favorito está sem prévia disponível.');
        playSample(fresh,{name:sample.packName || locator.pack?.name || 'Splice',image:sample.image || locator.pack?.image},[fresh]);
      } catch (error) { notice(error.message); }
      finally { listen.disabled = false; }
    },'destination-button');
    row.append(details,listen);
    if (window.betterSplice?.preparePreviewDrag) {
      enablePreviewDrag(row,sample,() => api('favorite-sample?id=' + encodeURIComponent(sample.id)));
    }
    row.append(favoriteButton('sample',sample));
    list.append(row);
  }
  content.replaceChildren(item('h2','Packs'),packs.length ? grid : item('p','Nenhum pack salvo.','muted'),
    item('h2','Samples'),samples.length ? list : item('p','Nenhum sample salvo.','muted'));
}
function renderHistory() {
  const list = $('#history-list');
  const date = new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'});
  const records = library.history.filter(entry => entry && typeof entry === 'object').map(entry => {
    const row = item('article','','local-record');
    const details = item('div');
    const filename = (typeof entry.file === 'string' && entry.file.split(/[\\/]/).at(-1)) || entry.name || 'Arquivo sem nome';
    const saved = Date.parse(entry.savedAt);
    const timestamp = Number.isFinite(saved) ? date.format(saved) : '';
    details.append(item('strong',filename),item('p',[entry.pack,entry.category,timestamp].filter(Boolean).join(' · '),'muted'));
    row.append(details,button('Abrir na pasta',async () => {
      try { await window.betterSplice.revealDownload(entry.id); }
      catch (error) { notice(error.message.replace(/^.*?Error: /,'')); }
    },'destination-button'));
    return row;
  });
  list.replaceChildren(...(records.length ? records : [item('p','Nenhum download registrado ainda.','muted')]));
  $('#history-count').textContent = records.length ? number.format(records.length) + (records.length === 1 ? ' arquivo' : ' arquivos') : '';
}
function cover(pack, className) {
  if (!pack.image) return item('span','♪',className + ' sample-cover-fallback');
  const image = item('img','',className);
  image.src = pack.image;
  image.alt = '';
  image.loading = 'lazy';
  return image;
}
function packCardMeta(meta,pack) {
  const count = packSampleCounts.get(pack.id);
  meta.textContent = [pack.genre,count == null ? '' : number.format(count) + (count === 1 ? ' sample' : ' samples')]
    .filter(Boolean).join(' · ');
}
function card(pack) {
  const result = item('article','','catalog-card');
  result.dataset.packId = pack.id;
  const target = button('',() => openPack(pack),'catalog-open catalog-cover-button');
  target.setAttribute('aria-label','Abrir pack ' + pack.name);
  const media = item('span','','catalog-media');
  media.append(cover(pack,'catalog-cover'));
  target.append(media);
  const shell = item('div','','catalog-media-shell');
  shell.append(target);
  if (pack.preview) {
    const preview = button('▶',() => playPackPreview(pack),'catalog-pack-preview');
    preview.dataset.packPreview = pack.id;
    preview.setAttribute('aria-label','Ouvir prévia do pack ' + pack.name);
    shell.append(preview);
  }
  const details = button('',() => openPack(pack),'catalog-open catalog-card-body');
  details.append(item('span',pack.name,'catalog-pack-title'));
  const metadata = item('span','','catalog-meta');
  packCardMeta(metadata,pack);
  details.append(metadata);
  result.append(shell,favoriteButton('pack',pack),details,item('div',pack.maker,'catalog-card-footer'));
  return result;
}
function showPackPlaceholders(container) {
  container.replaceChildren(...Array.from({length:7},() => {
    const placeholder = item('div','','catalog-placeholder');
    placeholder.setAttribute('aria-hidden','true');
    placeholder.append(item('div','','catalog-skeleton-cover'),item('span'),item('span'));
    return placeholder;
  }));
}
function render(refresh) {
  const entries = current.packs;
  $('#grid').replaceChildren(...entries.map(card));
  const featured = activeSidebar === 'home' && current.page === 1 && !$('#genre').value && !searchTerm && !$('#sort').value;
  $('#featured').hidden = !featured;
  fillShelf('shelf',featured ? entries.slice(0,14) : []);
  if (featured && entries.length) loadRecentShelf(refresh);
  else $('#new-shelf').hidden = true;
  renderCatalogStatus();
}
function renderCatalogStatus() {
  $('#status').textContent = current.packs.length + ' nesta página · ' + number.format(current.total) + ' packs no Splice' +
    (!searchTerm && !$('#genre').value ? ' · ' + number.format(seenPacks.size) + ' packs carregados nesta sessão' : '');
}
async function loadRecentShelf(refresh = false) {
  const navigation = request;
  const attempt = ++shelvesRequest;
  lastRecentCheck = Date.now();
  const shelf = $('#new-list');
  if (!shelf.querySelector('.catalog-card')) {
    showPackPlaceholders(shelf);
    $('#new-shelf').hidden = false;
  }
  try {
    const result = await api('packs?' + new URLSearchParams({page:1,sort:'recency',refresh:Number(refresh)}));
    if (navigation !== request || attempt !== shelvesRequest) return;
    fillShelf('new-list',result.packs.slice(0,14));
    $('#new-shelf').hidden = !result.packs.length;
  } catch {
    if (navigation === request && attempt === shelvesRequest && !shelf.querySelector('.catalog-card')) {
      shelf.replaceChildren();
      $('#new-shelf').hidden = true;
    }
  }
}
async function refreshRecentCatalog() {
  if (document.hidden || activeView !== 'library' || searchTerm || $('#genre').value ||
      recentCheckRunning || Date.now() - lastRecentCheck < recentRefreshInterval ||
      $('#status').getAttribute('aria-busy') === 'true') return;
  const sort = $('#sort').value;
  const recent = sort === 'recency';
  if (!recent && activeSidebar !== 'home') return;
  const key = JSON.stringify(['','',sort]);
  if ((sort && !recent) || (catalogKey === key && current.page !== 1)) return;
  const navigation = request;
  lastRecentCheck = Date.now();
  recentCheckRunning = true;
  try {
    const data = await api('packs?page=1&sort=recency&refresh=1');
    if (navigation !== request) return;
    const container = recent ? $('#grid') : $('#new-list');
    const packs = recent ? data.packs : data.packs.slice(0,14);
    const samePacks = container.children.length === packs.length &&
      packs.every((pack,index) => container.children[index].dataset.packId === pack.id);
    if (!samePacks) {
      const cards = new Map(Array.from(container.children,child => [child.dataset.packId,child]));
      for (const [index,pack] of packs.entries()) {
        const node = cards.get(pack.id) || card(pack);
        const at = container.children[index];
        if (node !== at) container.insertBefore(node,at || null);
      }
      while (container.children.length > packs.length) container.lastElementChild.remove();
    }
    if (recent) {
      const previous = catalogKey === key ? current : undefined;
      current = data;
      catalogKey = key;
      for (const pack of packs) seenPacks.add(pack.id);
      if (previous?.pages !== data.pages) {
        renderPagination($('#catalog-pagination'),1,data.pages,openPage);
      }
      if (!packs.length && !container.children.length) {
        container.append(item('p','Nenhum pack encontrado.','muted'));
      }
      if (!samePacks || previous?.total !== data.total) renderCatalogStatus();
    } else {
      $('#new-shelf').hidden = !packs.length;
      if (!samePacks) {
        shelfPositions.delete(container);
        requestAnimationFrame(() => updateShelfControls(container));
      }
    }
  } catch {
    // Keep the visible catalog and retry on the next check.
  } finally {
    recentCheckRunning = false;
  }
}
function showError(message, retry) {
  const status = $('#status');
  status.replaceChildren(item('span',message),button('Tentar novamente',retry,'destination-button'));
  status.scrollIntoView({block:'nearest'});
}
async function openPage(page, refresh = false) {
  updatePlayedShelf();
  const id = ++request;
  const genre = $('#genre').value;
  const sort = $('#sort').value;
  const key = JSON.stringify([searchTerm,genre,sort]);
  const sameCatalog = catalogKey === key && Boolean(current);
  const homeOverview = activeSidebar === 'home' && !searchTerm && !sort && !genre && page === 1;
  for (const control of $('#home-genres').children) {
    control.setAttribute('aria-pressed',String(control.dataset.genre === genre));
  }
  $('#grid').hidden = false;
  const showPlaceholders = !sameCatalog || current.page !== page;
  if (showPlaceholders) showPackPlaceholders($('#grid'));
  const results = $('#search-results');
  destroyRowWaves(results);
  results.replaceChildren();
  results.hidden = true;
  $('#controls').hidden = false;
  $('#catalog-pagination').hidden = !sameCatalog || current.pages <= 1;
  $('#results-title').textContent = searchTerm ? 'Resultados de packs' : sort === 'recency' ? 'Packs recentes' : 'Catálogo de packs';
  if (!homeOverview) {
    $('#new-shelf').hidden = true;
    $('#featured').hidden = true;
  } else if (showPlaceholders) {
    showPackPlaceholders($('#shelf'));
    $('#featured').hidden = false;
  }
  loading($('#status'),'Carregando página ' + page + '…');
  $('#library').classList.add('page-loading');
  try {
    if (page === 1 && !genre && !searchTerm && sort === 'recency') lastRecentCheck = Date.now();
    const data = await api('packs?' + new URLSearchParams({page,genre,q:searchTerm,sort,refresh:Number(refresh)}));
    if (id !== request) return;
    current = data;
    catalogKey = key;
    for (const pack of data.packs) seenPacks.add(pack.id);
    renderPagination($('#catalog-pagination'),data.page,data.pages,openPage);
    render(refresh);
    if (!data.packs.length) $('#grid').replaceChildren(item('p','Nenhum pack encontrado para esta busca.','muted'));
    $('.shell').scrollTop = 0;
  } catch (error) {
    if (id === request) {
      if (showPlaceholders) {
        $('#grid').replaceChildren();
        $('#featured').hidden = true;
      }
      showError(error.message,() => openPage(page,true));
    }
  } finally {
    if (id === request) finishLoading($('#status'));
  }
}
async function runSearch(page = 1, refresh = false) {
  updatePlayedShelf();
  const term = searchTerm;
  const filterHost = $('#search-filters');
  $('#search-modes').hidden = !term;
  filterHost.hidden = !term || searchMode === 'packs';
  if (!term || sampleSearch?.term !== term) {
    filterHost.replaceChildren();
    sampleSearch = term ? {term,params:new URLSearchParams()} : undefined;
  }
  if (filterHost.hidden) return openPage(page,refresh);
  const id = ++request;
  $('#featured').hidden = true;
  $('#new-shelf').hidden = true;
  $('#grid').hidden = true;
  $('#controls').hidden = true;
  $('#catalog-pagination').hidden = true;
  const results = $('#search-results');
  const sort = $('#sort').value;
  const key = JSON.stringify([term,sort,String(sampleSearch.params)]);
  $('#results-title').textContent = 'Samples para “' + term + '”';
  results.hidden = false;
  if (results.dataset.query !== key) {
    samplePage = 1;
    destroyRowWaves(results);
    results.replaceChildren();
  }
  loading($('#status'),'Buscando samples para “' + term + '”…');
  try {
    const params = new URLSearchParams({q:term,page,sort,probe:0});
    for (const [name,value] of sampleSearch.params) params.append(name,value);
    const data = await api('search-samples?' + params);
    if (id !== request) return;
    if (!filterHost.firstChild) filterHost.append(searchSampleFilters(data.facets,sampleSearch));
    const queue = data.files.filter(sample => sample.hasPreview);
    const list = item('div','','sample-list search-sample-list');
    list.append(...data.files.map(sample => fileRow(sample,{name:sample.packName || 'Splice',image:sample.image},queue)));
    const official = item('a','Ver todos os resultados no Splice ↗','destination-button');
    official.href = data.official;
    official.target = '_blank';
    official.rel = 'noopener';
    destroyRowWaves(results);
    results.replaceChildren(list);
    results.dataset.query = key;
    samplePage = page;
    $('#status').textContent = number.format(data.total) + ' resultados no Splice · ' + data.files.length + ' nesta página';
    function paginate(pages) {
      official.remove();
      const pagination = item('nav','','pagination');
      pagination.setAttribute('aria-label','Paginação dos resultados de samples');
      results.append(renderPagination(pagination,page,pages,runSearch));
    }
    if (!data.files.length) list.append(item('p',sampleSearch.params.size
      ? 'Nenhum sample corresponde aos filtros.' : 'Nenhum sample encontrado. Tente outro termo.','muted'));
    if (data.expanded && data.pages > 1) paginate(data.pages);
    else if (data.total > data.files.length) {
      results.append(official);
      const ids = new Set(data.files.map(sample => sample.id));
      params.set('page','2');
      api('search-samples?' + params).then(next => {
        if (id === request && next.files.some(sample => !ids.has(sample.id))) {
          paginate(next.pages);
        }
      }).catch(() => {});
    }
    if (page > 1) $('#results-title').scrollIntoView({block:'nearest'});
  } catch (error) {
    if (id === request) showError(error.message,() => runSearch(page));
  } finally {
    if (id === request) finishLoading($('#status'));
  }
}

function searchSampleFilters(facets,state) {
  const panel = item('div','','pack-filters');
  const controls = item('div','','pack-filter-controls');
  const tags = item('div','','pack-filter-tags');
  const extra = item('div','','pack-filter-tags');
  extra.hidden = true;
  const selections = new Set();
  const selects = new Map();
  const chips = new Map();
  const tempo = new URLSearchParams();
  function apply() {
    const params = new URLSearchParams(tempo);
    const ids = new Set(selections);
    for (const [name,select] of selects) {
      if (!select.value) continue;
      if (name === 'Instrument' || name === 'Genre') ids.add(select.value);
      else if (name === 'key') {
        const [key,mode] = select.value.split(':');
        params.set('key',key);
        if (mode) params.set('chord_type',mode);
      } else params.set(name,select.value);
    }
    for (const [id,chip] of chips) chip.setAttribute('aria-pressed',String(ids.has(id)));
    for (const id of [...ids].sort()) params.append('tags',id);
    if (String(state.params) !== String(params)) {
      state.params = params;
      void runSearch();
    }
  }
  function addSelect(name,label,choices) {
    if (!choices.length) return;
    const field = item('label','','pack-filter-field');
    const select = item('select');
    for (const [value,text] of [['','Todos'],...choices]) {
      const option = item('option',text);
      option.value = value;
      select.append(option);
    }
    select.onchange = apply;
    selects.set(name,select);
    field.append(item('span',label),select);
    controls.append(field);
  }
  for (const [taxonomy,label] of [['Instrument','Instrumentos'],['Genre','Gêneros']]) {
    addSelect(taxonomy,label,facets.filter(tag => tag.taxonomy === taxonomy).map(tag => [tag.id,tag.label]));
  }
  const notes = ['C','C#','Db','D','D#','Eb','E','F','F#','Gb','G','G#','Ab','A','A#','Bb','B'];
  addSelect('key','Tonalidade',notes.flatMap(note => [[note,note],
    [note + ':major',note + ' maior'],[note + ':minor',note + ' menor']]));
  const bpm = item('details','','search-bpm');
  const trigger = item('summary','BPM','pack-filter-tag');
  const form = item('form','','search-bpm-form');
  const mode = item('select');
  mode.setAttribute('aria-label','Tipo de filtro de BPM');
  const exactOption = item('option','Exato');
  exactOption.value = 'exact';
  const rangeOption = item('option','Intervalo');
  rangeOption.value = 'range';
  mode.append(exactOption,rangeOption);
  const fields = ['BPM exato','BPM mínimo','BPM máximo'].map(label => {
    const input = item('input');
    input.type = 'number';
    input.min = '1';
    input.max = '999';
    input.placeholder = label;
    input.setAttribute('aria-label',label);
    return input;
  });
  const [exact,min,max] = fields;
  mode.onchange = () => {
    exact.disabled = exact.hidden = mode.value === 'range';
    min.disabled = max.disabled = min.hidden = max.hidden = !exact.hidden;
    max.setCustomValidity('');
  };
  mode.onchange();
  max.oninput = min.oninput = () => max.setCustomValidity('');
  form.onsubmit = event => {
    event.preventDefault();
    if (!min.hidden && min.value && max.value && min.valueAsNumber > max.valueAsNumber) {
      max.setCustomValidity('O BPM máximo precisa ser maior ou igual ao mínimo.');
      max.reportValidity();
      return;
    }
    for (const [name,input] of [['bpm',exact],['min_bpm',min],['max_bpm',max]]) {
      if (input.hidden || !input.value) tempo.delete(name);
      else tempo.set(name,input.value);
    }
    trigger.textContent = tempo.size ? 'BPM · ' + (tempo.get('bpm') || (min.value && max.value
      ? min.value + '–' + max.value : min.value ? '≥ ' + min.value : '≤ ' + max.value)) : 'BPM';
    bpm.open = false;
    apply();
  };
  form.append(mode,...fields,item('button','Aplicar','pack-filter-tag'));
  bpm.append(trigger,form);
  controls.append(bpm);
  addSelect('asset_category_slug','Tipo',[['oneshot','One-shot'],['loop','Loop']]);
  controls.append(button('Limpar filtros',() => {
    for (const select of selects.values()) select.value = '';
    selections.clear();
    for (const name of ['bpm','min_bpm','max_bpm']) tempo.delete(name);
    form.reset();
    mode.onchange();
    trigger.textContent = 'BPM';
    bpm.open = false;
    apply();
  },'pack-filter-tag'));
  facets.forEach(({id,label},index) => {
    const chip = button(label,() => {
      if (chip.getAttribute('aria-pressed') === 'true') {
        selections.delete(id);
        for (const select of selects.values()) if (select.value === id) select.value = '';
      } else selections.add(id);
      apply();
    },'pack-filter-tag');
    chip.setAttribute('aria-pressed','false');
    chips.set(id,chip);
    (index < 12 ? tags : extra).append(chip);
  });
  if (facets.length > 12) {
    const more = button('Mais tags',() => {
      extra.hidden = !extra.hidden;
      more.textContent = extra.hidden ? 'Mais tags' : 'Menos tags';
      more.setAttribute('aria-expanded',String(!extra.hidden));
    },'pack-filter-tag');
    more.setAttribute('aria-expanded','false');
    tags.append(more);
  }
  panel.append(controls,tags,extra);
  return panel;
}
function finishLoading(status) {
  status.setAttribute('aria-busy','false');
  $('#library').classList.remove('page-loading');
}
function destroyRowWaves(container) {
  for (const canvas of container.querySelectorAll('.sample-waveform')) canvas.realWave?.destroy();
}
function playerDuration() {
  return Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : (playingSample?.duration || 0) / 1000;
}
function playerRow(sample) {
  const scope = activeView === 'details' ? $('#details') : activeView === 'library' ? $('#search-results') : null;
  return sample && scope?.querySelector('canvas[data-id="' + CSS.escape(sample.id) + '"]');
}
function focusKickAttack(sample) {
  return sample?.category === 'kick' && sample.kind !== 'loop';
}
function showDockWave(peaks,sample) {
  dockWave?.destroy();
  dockWave = RealWaveform.create(playerWave,'',{...waveStyle,peaks,focusAttack:focusKickAttack(sample)});
}
function paintPlayerWave() {
  if (dock.classList.contains('hidden')) return;
  const duration = playerDuration();
  const elapsed = !audio.src ? 0 : duration ? (audio.ended ? duration : Math.min(audio.currentTime,duration)) : audio.currentTime;
  const progress = duration ? elapsed / duration : 0;
  const row = playerRow(playingSample);
  playerWave.classList.toggle('is-wave-loading',waveLoading && !dockWave);
  if (dockWave) dockWave.setProgress(progress);
  else RealWaveform.draw(playerWave,emptyWave,0,waveStyle);
  if (paintedRow !== row) setRowProgress(paintedRow,0);
  if (activeWavePeaks) row?.realWave?.setPeaks(activeWavePeaks);
  setRowProgress(row,progress);
  paintedRow = row;
  const time = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2,'0') +
    (duration > 0 && duration < 10 ? ',' + Math.floor((seconds % 1) * 10) : '');
  const clock = $('#bottom-player-time');
  const label = time(elapsed) + ' / ' + time(duration);
  if (clock.textContent !== label) clock.textContent = label;
  const position = String(Math.round(progress * 100));
  if (playerWave.getAttribute('aria-valuenow') !== position) playerWave.setAttribute('aria-valuenow',position);
}
function advanceWave() {
  waveFrame = null;
  paintPlayerWave();
  if (!audio.paused && !audio.ended) waveFrame = requestAnimationFrame(advanceWave);
}
function attemptPlay() {
  const source = audio.src;
  dock.classList.add('is-buffering');
  audio.play().catch(error => {
    if (error.name !== 'AbortError' && audio.src === source) {
      dock.classList.remove('is-buffering');
      notice('O player do app não conseguiu tocar esta prévia.');
    }
  });
}
function playSample(sample, pack, queue, startAt) {
  const samePreview = !sample.packPreview && !playingSample?.packPreview && playingSample?.id === sample.id;
  if (queue) playerSamples = queue;
  playerPack = pack;
  const index = playerSamples.findIndex(entry => entry.id === sample.id);
  $('#bottom-player-previous').disabled = index <= 0;
  $('#bottom-player-next').disabled = index < 0 || index >= playerSamples.length - 1;
  if (samePreview) { togglePlayer(); return; }
  notice();
  resetSampleAudio();
  resetPackAudio();
  playingSample = sample;
  pendingRowSeek = startAt;
  $('#bottom-player-title').textContent = sample.name;
  $('#bottom-player-subtitle').textContent = sample.packPreview ? 'Prévia do pack · ' + pack.maker : sample.packName || pack.name;
  const image = $('#bottom-player-cover');
  image.classList.toggle('hidden',!pack.image);
  $('#bottom-player-cover-fallback').classList.toggle('hidden',Boolean(pack.image));
  if (pack.image) image.src = pack.image;
  dock.classList.remove('hidden');
  document.body.classList.add('player-active');
  dockWave?.destroy();
  dockWave = undefined;
  activeWavePeaks = undefined;
  waveLoading = true;
  paintPlayerWave();
  if (sample.packPreview) loadPackAudio(sample);
  else loadSampleAudio(sample);
}
let sampleRequest;
let sampleObjectUrl;
function resetSampleAudio() {
  sampleRequest?.abort();
  if (sampleObjectUrl) URL.revokeObjectURL(sampleObjectUrl);
  sampleObjectUrl = undefined;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
}
async function loadSampleAudio(sample) {
  if (playingSample !== sample) return;
  if (sampleRequest && !sampleRequest.signal.aborted) return;
  const job = new AbortController();
  sampleRequest = job;
  const {signal} = job;
  const url = '/api/' + itemRoute('preview',sample);
  const subtitle = $('#bottom-player-subtitle');
  const label = sample.packName || playerPack.name;
  notice();
  subtitle.textContent = 'Carregando prévia…';
  waveLoading = true;
  dock.classList.add('is-buffering');
  paintPlayerWave();
  try {
    const bytes = await withPreviewRetry(async () => {
      const response = await fetch(url,{signal});
      if (!response.ok) throw await responseError(response);
      return response.arrayBuffer();
    },() => { subtitle.textContent = previewRetryMessage; },signal);
    signal.throwIfAborted();
    const original = new Blob([bytes],{type:'audio/mpeg'});
    const preview = await RealWaveform.decodePreview(bytes,waveStyle.bars).catch(() => null);
    signal.throwIfAborted();
    activeWavePeaks = preview?.peaks || emptyWave;
    if (preview) RealWaveform.cachePeaks('sample-v3:' + sample.id,waveStyle.bars,preview.peaks);
    sampleObjectUrl = URL.createObjectURL(preview?.file || original);
    audio.src = sampleObjectUrl;
    showDockWave(activeWavePeaks,sample);
    subtitle.textContent = label;
    attemptPlay();
  } catch (error) {
    if (!signal.aborted) {
      subtitle.textContent = label;
      dock.classList.remove('is-buffering');
      notice(error.message,() => loadSampleAudio(sample));
    }
  } finally {
    if (sampleRequest === job) {
      sampleRequest = undefined;
      waveLoading = false;
      paintPlayerWave();
    }
  }
}
let packRequest;
let packObjectUrl;
function resetPackAudio() {
  packRequest?.abort();
  packRequest = null;
  if (packObjectUrl) URL.revokeObjectURL(packObjectUrl);
  packObjectUrl = null;
}
async function loadPackAudio(sample) {
  if (packRequest) return;
  const request = new AbortController();
  packRequest = request;
  waveLoading = true;
  paintPlayerWave();
  const subtitle = document.getElementById('bottom-player-subtitle');
  subtitle.textContent = 'Carregando prévia do pack…';
  dock.classList.add('is-buffering');
  try {
    const response = await fetch('/api/' + itemRoute('pack-preview',sample),{signal:request.signal});
    if (!response.ok) throw new Error('Prévia do pack indisponível.');
    const size = Number(response.headers.get('content-length'));
    const reader = response.body.getReader();
    const chunks = [];
    let loaded = 0;
    let percent = -1;
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      const next = Math.min(100,Math.floor(loaded * 100 / size));
      if (size && next !== percent && !request.signal.aborted) {
        percent = next;
        subtitle.textContent = 'Carregando prévia do pack · ' + percent + '%';
      }
    }
    const file = new Blob(chunks,{type:response.headers.get('content-type') || 'audio/mpeg'});
    if (request.signal.aborted) return;
    subtitle.textContent = 'Prévia do pack · ' + playerPack.maker;
    packObjectUrl = URL.createObjectURL(file);
    audio.src = packObjectUrl;
    showDockWave(emptyWave);
    attemptPlay();
    const peaks = await RealWaveform.decodePeaks(await file.arrayBuffer(),waveStyle.bars).catch(() => null);
    if (!request.signal.aborted && peaks) dockWave?.setPeaks(peaks);
  } catch {
    if (!request.signal.aborted && !packObjectUrl) {
      dock.classList.remove('is-buffering');
      subtitle.textContent = 'Prévia indisponível · tente reproduzir novamente';
    }
  } finally {
    if (packRequest === request) {
      packRequest = null;
      waveLoading = false;
      paintPlayerWave();
    }
  }
}
function togglePlayer() {
  if (audio.paused) {
    if (playingSample?.packPreview && !packObjectUrl) loadPackAudio(playingSample);
    else if (playingSample && !playingSample.packPreview && !sampleObjectUrl) loadSampleAudio(playingSample);
    else attemptPlay();
  } else audio.pause();
}
function playPackPreview(pack) {
  if (playingSample?.packPreview && playingSample.id === pack.id) { togglePlayer(); return; }
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  const preview = {id:pack.id,name:pack.name,reference:pack.reference,packPreview:true};
  playSample(preview,pack,[preview]);
}
window.betterSplice?.onWindowAudioPause(() => {
  if (sampleRequest && !sampleObjectUrl) {
    sampleRequest.abort();
    $('#bottom-player-subtitle').textContent = playingSample.packName || playerPack.name;
    dock.classList.remove('is-buffering');
  }
  if (packRequest && !packObjectUrl) {
    resetPackAudio();
    waveLoading = false;
    paintPlayerWave();
    document.getElementById('bottom-player-subtitle').textContent = 'Prévia do pack · ' + playerPack.maker;
    dock.classList.remove('is-buffering');
  }
  audio.pause();
});
function skip(delta) {
  const index = playerSamples.findIndex(sample => sample.id === playingSample?.id);
  const next = playerSamples[index + delta];
  if (index >= 0 && next) playSample(next,next.packName ? {name:next.packName,image:next.image || playerPack.image} : playerPack);
}
$('#bottom-player-previous').onclick = () => skip(-1);
$('#bottom-player-next').onclick = () => skip(1);
playerToggle.onclick = togglePlayer;
$('#bottom-player-repeat').onclick = event => {
  audio.loop = !audio.loop;
  event.currentTarget.setAttribute('aria-pressed',String(audio.loop));
  event.currentTarget.classList.toggle('is-active',audio.loop);
};
window.addEventListener('keydown',event => {
  if (event.key.toLowerCase() !== 'r' || event.repeat || event.ctrlKey || event.altKey || event.metaKey ||
      dock.classList.contains('hidden') || event.target.closest?.('input, select, textarea, [contenteditable]')) return;
  $('#bottom-player-repeat').click();
});
const volume = $('#bottom-player-volume');
let volumeChanged = false;
function updateVolume() {
  audio.volume = Number(volume.value);
  volume.style.setProperty('--volume-level',volume.value * 100 + '%');
}
volume.oninput = () => { volumeChanged = true; updateVolume(); };
volume.onchange = () => {
  volumeChanged = true;
  updateVolume();
  api('volume',{method:'POST',headers:{'Content-Type':'application/json'},keepalive:true,body:JSON.stringify({volume:Number(volume.value)})})
    .catch(error => notice(error.message));
};
updateVolume();
function seek(seconds) {
  if (!Number.isFinite(audio.duration) || !Number.isFinite(seconds)) return;
  audio.currentTime = Math.max(0,Math.min(audio.duration,seconds));
  paintPlayerWave();
}
function setRowProgress(row,progress) {
  if (!row?.realWave) return;
  row.realWave.setProgress(progress);
  const percent = String(Math.round(progress * 100));
  if (row.getAttribute('aria-valuenow') !== percent) row.setAttribute('aria-valuenow',percent);
}
function seekSampleRow(sample,pack,queue,position) {
  if (playingSample?.packPreview || playingSample?.id !== sample.id) {
    playSample(sample,pack,queue,position);
  } else if (sampleObjectUrl && Number.isFinite(audio.duration) && audio.duration > 0) {
    pendingRowSeek = undefined;
    seek(position * audio.duration);
  } else {
    pendingRowSeek = position;
    if (!sampleObjectUrl) loadSampleAudio(playingSample);
  }
}
playerWave.onclick = event => {
  const rect = playerWave.getBoundingClientRect();
  if (!rect.width) return;
  const position = (event.clientX - rect.left) / rect.width;
  seek((dockWave ? dockWave.toAudioProgress(position) : position) * playerDuration());
};
playerWave.onkeydown = event => {
  const positions = {ArrowLeft:audio.currentTime - 2,ArrowRight:audio.currentTime + 2,Home:0,End:playerDuration()};
  if (!Object.hasOwn(positions,event.key)) return;
  event.preventDefault();
  seek(positions[event.key]);
};
new ResizeObserver(paintPlayerWave).observe(playerWave);
audio.addEventListener('loadedmetadata',() => {
  if (pendingRowSeek == null || !sampleObjectUrl || audio.src !== sampleObjectUrl ||
      !Number.isFinite(audio.duration) || audio.duration <= 0) {
    paintPlayerWave();
    return;
  }
  const position = pendingRowSeek;
  pendingRowSeek = undefined;
  seek(position * audio.duration);
});
for (const event of ['emptied','seeking','seeked']) audio.addEventListener(event,paintPlayerWave);
audio.addEventListener('timeupdate',() => { if (waveFrame == null) paintPlayerWave(); });
audio.addEventListener('playing',() => {
  if (waveFrame === undefined || waveFrame === null) advanceWave();
  if (!playingSample || recordedPlayback === playingSample) return;
  recordedPlayback = playingSample;
  const sample = playingSample;
  const type = sample.packPreview ? 'pack' : 'sample';
  api('recent-preview',{method:'POST',body:JSON.stringify({type,id:sample.id,reference:sample.reference})})
    .then(renderPlayedShelf).catch(() => {});
});
for (const event of ['pause','ended','error','waiting']) audio.addEventListener(event,() => {
  if (waveFrame) cancelAnimationFrame(waveFrame);
  waveFrame = null;
  paintPlayerWave();
});
audio.addEventListener('waiting',() => {
  const duration = playerDuration();
  if (!audio.paused && (!duration || duration - audio.currentTime > .12)) dock.classList.add('is-buffering');
});
for (const event of ['playing','pause','ended','error']) audio.addEventListener(event,() => dock.classList.remove('is-buffering'));
for (const event of ['play','pause','ended']) {
  audio.addEventListener(event, () => {
    const playing = !audio.paused && !audio.ended;
    playerToggle.classList.toggle('is-playing',playing);
    playerToggle.setAttribute('aria-label',playing ? 'Pausar prévia' : 'Reproduzir prévia');
    for (const control of document.querySelectorAll('[data-pack-preview]')) {
      const active = playing && Boolean(playingSample?.packPreview) && control.dataset.packPreview === playingSample.id;
      control.textContent = active ? 'Ⅱ' : '▶';
      control.classList.toggle('is-playing',active);
      control.setAttribute('aria-pressed',String(active));
    }
    for (const control of document.querySelectorAll('.sample-play')) {
      const active = playing && playingSample?.id === control.dataset.id;
      control.setAttribute('aria-label',(active ? 'Pausar prévia de ' : 'Ouvir prévia de ') + control.dataset.name);
      control.closest('.sample').classList.toggle('is-playing',active);
    }
  });
}
async function alignedPreview(sample,signal,onRetry) {
  const bytes = await withPreviewRetry(async () => {
    const response = await fetch('/api/' + itemRoute('preview',sample),{signal});
    if (!response.ok) throw await responseError(response);
    return response.arrayBuffer();
  },onRetry,signal);
  signal?.throwIfAborted();
  return RealWaveform.exportAlignedWav(bytes,{trimStart:sample.kind === 'oneshot'}).catch(() => {
    throw new Error('Não foi possível converter esta prévia para WAV.');
  });
}
function enablePreviewDrag(row,sample,resolveSample) {
  row.draggable = true;
  row.classList.add('preview-draggable');
  row.title = 'Arraste a prévia WAV para outro programa';
  let timer;
  let pending;
  let gesture;
  let releaseGesture;
  function prepare() {
    clearTimeout(timer);
    if (!pending) {
      const bridge = window.betterSplice;
      pending = bridge.preparePreviewDrag(sample.id).then(async ready => {
        if (ready) return true;
        const record = resolveSample ? await resolveSample() : sample;
        const body = await alignedPreview(record);
        await api(itemRoute('prepare-drag-wav',record),{method:'POST',body});
        return bridge.preparePreviewDrag(sample.id);
      }).catch(() => false).finally(() => { pending = undefined; });
    }
    return pending;
  }
  row.addEventListener('pointerenter',() => { timer = setTimeout(prepare,150); });
  row.addEventListener('pointerleave',() => clearTimeout(timer));
  row.addEventListener('pointerdown',event => {
    if (event.button !== 0) return;
    releaseGesture?.();
    const target = {allowed:!event.target.closest('button,a,input'),dragged:false,held:true};
    gesture = target;
    if (!target.allowed) return;
    const release = (event) => {
      if (event?.pointerId != null && event.pointerId !== pointerId) return;
      target.held = false;
      window.removeEventListener('pointerup',release,true);
      window.removeEventListener('pointercancel',release,true);
      window.removeEventListener('blur',release);
      if (releaseGesture === release) releaseGesture = undefined;
    };
    const {pointerId} = event;
    releaseGesture = release;
    window.addEventListener('pointerup',release,true);
    window.addEventListener('pointercancel',release,true);
    window.addEventListener('blur',release);
    prepare();
  });
  row.addEventListener('click',event => {
    if (!gesture?.dragged || event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  },true);
  row.addEventListener('dragstart',async event => {
    event.preventDefault();
    const drag = gesture;
    if (!drag?.allowed) return;
    drag.dragged = true;
    const start = () => window.betterSplice.startPreviewDrag(sample.id).catch(() => false);
    if (await start()) return;
    if (gesture !== drag || !row.isConnected) return;
    notice('Preparando a prévia para arrastar…');
    const ready = await prepare();
    if (gesture !== drag || !row.isConnected) return;
    if (ready && drag.held && await start()) { notice(); return; }
    notice(ready ? 'Prévia pronta. Arraste pela forma de onda ou pelo nome.' : 'Não foi possível preparar a prévia.');
  });
}
function fileRow(sample, pack, queue, {showCover = true} = {}) {
  const row = item('article','','sample');
  const displayName = sample.name.replace(/\.[^.]+$/,'') || sample.name;
  const play = button('',() => playSample(sample,pack,queue),'sample-play');
  play.disabled = !sample.hasPreview;
  play.dataset.id = sample.id;
  play.dataset.name = sample.name;
  const playing = !audio.paused && !audio.ended && playingSample?.id === sample.id;
  row.classList.toggle('is-playing',playing);
  play.setAttribute('aria-label',(playing ? 'Pausar prévia de ' : 'Ouvir prévia de ') + sample.name);
  if (sample.hasPreview) {
    const warm = () => {
      clearTimeout(previewWarmTimer);
      previewWarmTimer = setTimeout(() => {
        fetch('/api/' + itemRoute('preview',sample),{headers:{Range:'bytes=0-63'}})
          .then(response => response.arrayBuffer()).catch(() => {});
      }, 220);
    };
    play.addEventListener('pointerenter',warm);
    play.addEventListener('focus',warm);
    play.addEventListener('pointerleave',() => clearTimeout(previewWarmTimer));
    play.addEventListener('blur',() => clearTimeout(previewWarmTimer));
  }
  const wave = item('canvas','','sample-waveform');
  wave.width = 288;
  wave.height = 40;
  wave.dataset.id = sample.id;
  wave.setAttribute('aria-label','Forma de onda de ' + sample.name);
  const waveWrap = item('div','','sample-waveform-wrap');
  if (sample.hasPreview) {
    waveWrap.append(wave);
    wave.tabIndex = 0;
    wave.setAttribute('role','slider');
    wave.setAttribute('aria-valuemin','0');
    wave.setAttribute('aria-valuemax','100');
    wave.setAttribute('aria-valuenow','0');
    const move = position => seekSampleRow(sample,pack,queue,position);
    wave.realWave = RealWaveform.create(wave,'/api/' + itemRoute('preview',sample),{
      ...waveStyle,cacheKey:'sample-v3:' + sample.id,onSeek:move,focusAttack:focusKickAttack(sample)
    });
    wave.onkeydown = event => {
      const current = Number(wave.getAttribute('aria-valuenow')) / 100;
      const positions = {Home:0,End:1,ArrowLeft:current - .05,ArrowDown:current - .05,
        ArrowRight:current + .05,ArrowUp:current + .05};
      if (!Object.hasOwn(positions,event.key)) return;
      event.preventDefault();
      move(Math.max(0,Math.min(1,positions[event.key])));
    };
  }
  if (playingSample?.id === sample.id) queueMicrotask(paintPlayerWave);
  const title = item('div','','sample-content');
  const metadata = item('div','','sample-details');
  const duration = Number.isFinite(sample.duration) ? sampleSeconds.format(sample.duration / 1000) + ' s' : '';
  for (const label of [sample.category,sample.bpm && sample.bpm + ' BPM',sample.tonality || sample.key,duration].filter(Boolean)) {
    metadata.append(item('span',label,'sample-detail'));
  }
  const downloaded = item('span','Baixado','sample-detail downloaded-badge');
  downloaded.dataset.sample = sample.id;
  downloaded.hidden = !downloadedSamples.has(sample.id);
  metadata.append(downloaded);
  const name = item('div',displayName,'sample-title');
  name.title = displayName;
  title.append(name,metadata);
  row.append(play);
  if (showCover) {
    const source = sample.sourcePack;
    const artwork = cover(source || pack,source ? 'sample-cover-artwork' : 'sample-cover');
    artwork.draggable = false;
    if (source) {
      const open = button('',() => openPack(source),'sample-cover sample-pack-link');
      open.setAttribute('aria-label','Abrir pack ' + source.name);
      open.title = 'Abrir pack ' + source.name;
      open.append(artwork);
      row.append(open);
    } else row.append(artwork);
  }
  row.append(waveWrap,title);
  const actions = item('div','','sample-actions');
  actions.append(favoriteButton('sample',sample));
  if (sample.hasPreview && window.betterSplice?.preparePreviewDrag) {
    wave.title = 'Clique para avançar. Arraste para levar o WAV a outro programa.';
    enablePreviewDrag(row,sample);
  }
  async function downloadPreview() {
    if (activeDownload) { notice('Aguarde o download atual ou cancele para baixar outro sample.'); return; }
    const job = new AbortController();
    activeDownload = job;
    notice();
    prepareNotificationSound();
    control.disabled = true;
    const label = control.textContent;
    control.textContent = 'Baixando…';
    downloadStatus('Baixando ' + sample.name + '…',pack.image,'downloading');
    try {
      const retryStatus = () => downloadStatus(previewRetryMessage,pack.image,'downloading');
      const body = await alignedPreview(sample,job.signal,retryStatus);
      const saved = await api(itemRoute('save-preview',sample),{method:'POST',signal:job.signal,body});
      const success = 'WAV salvo em ' + saved.file;
      function showSaved(entry) {
        if (entry) applyLibrary({...library,history:[entry,...library.history.filter(item => item?.id !== entry.id)]});
        if (activeView === 'preferences') renderHistory();
        downloadStatus(success,pack.image,'saved');
      }
      if (saved.pendingHistory) {
        const retryButton = $('#retry-preview-download');
        const register = async () => {
          retryButton.disabled = true;
          try {
            const result = await api('register-download',{method:'POST',body:JSON.stringify({id:saved.pendingHistory})});
            showSaved(result.entry);
          } catch { showPendingHistory(); }
          finally { retryButton.disabled = false; }
        };
        const showPendingHistory = () => downloadStatus(success + '. Falta registrar no histórico.',
          pack.image,'saved',register,'Registrar no histórico');
        showPendingHistory();
      } else showSaved(saved.entry);
      playNotificationBubble();
    } catch (error) {
      const retry = error.code === 'PREVIEW_TIMEOUT' ? downloadPreview : undefined;
      downloadStatus(error.name === 'AbortError' ? 'Download cancelado.' : error.message,pack.image,'error',retry);
    } finally {
      activeDownload = null;
      control.disabled = false;
      control.textContent = label;
    }
  }
  const control = button('Baixar WAV',downloadPreview,'sample-download');
  control.title = 'Exporta a prévia em WAV. O início só é ajustado em samples avulsos.';
  if (sample.hasPreview) actions.append(control);
  row.append(actions);
  return row;
}
function packSampleFilters(files,taxonomies,state,render,toolbar) {
  const panel = item('div','','pack-filters');
  const controls = item('div','','pack-filter-controls');
  const chips = item('div','','pack-filter-tags pack-active-filters');
  chips.setAttribute('role','group');
  chips.setAttribute('aria-label','Filtros ativos');
  const tagCounts = new Map();
  const {selectedTags,values:selectedValues} = state;
  const selects = [];
  for (const sample of files) {
    for (const tag of new Set(sample.tags)) tagCounts.set(tag,(tagCounts.get(tag) || 0) + 1);
  }
  const tags = [...tagCounts.keys()].sort((a,b) => tagCounts.get(b) - tagCounts.get(a) || a.localeCompare(b));
  for (const tag of selectedTags) if (!tagCounts.has(tag)) tags.push(tag);
  const kinds = {loop:'Loop',oneshot:'One-shot'};
  const groups = [
    ['Instrumentos',tags.filter(tag => taxonomies[tag] === 'Instrument'),(sample,value) => sample.tags.includes(value)],
    ['Gêneros',tags.filter(tag => taxonomies[tag] === 'Genre'),(sample,value) => sample.tags.includes(value)],
    ['Tonalidade',[...new Set(files.map(sample => sample.tonality).filter(Boolean))].sort(),(sample,value) => sample.tonality === value],
    ['BPM',[...new Set(files.map(sample => sample.bpm).filter(bpm => bpm > 0))].sort((a,b) => a - b),
      (sample,value) => Number(sample.bpm) === Number(value)],
    ['Tipo',Object.keys(kinds).filter(kind => files.some(sample => sample.kind === kind)),
      (sample,value) => sample.kind === value,value => kinds[value]]
  ];
  for (const [label,values,matches,format = String] of groups) {
    const current = selectedValues.get(label);
    if (current && !values.some(value => String(value) === current)) values.push(current);
    if (!values.length) continue;
    const field = item('label','','pack-filter-field');
    const select = item('select');
    const any = item('option','Todos');
    any.value = '';
    select.append(any);
    for (const value of values) {
      const option = item('option',format(value));
      option.value = String(value);
      select.append(option);
    }
    select.value = current || '';
    select.onchange = () => {
      if (select.value) selectedValues.set(label,select.value);
      else selectedValues.delete(label);
      updateSelection();
    };
    selects.push({label,select,matches,format});
    field.append(item('span',label),select);
    controls.append(field);
  }
  const extra = item('div','','pack-filter-tags pack-extra-tags');
  extra.id = 'pack-extra-tags';
  extra.setAttribute('role','group');
  extra.setAttribute('aria-label','Etiquetas do pack');
  extra.hidden = !state.expanded;
  const tagButtons = new Map(tags.map(tag => {
    const control = button(tag,() => {
      if (selectedTags.has(tag)) selectedTags.delete(tag);
      else selectedTags.add(tag);
      updateSelection();
    },'pack-filter-tag');
    if (tagCounts.has(tag)) control.title = number.format(tagCounts.get(tag)) + ' samples';
    extra.append(control);
    return [tag,control];
  }));
  const more = button('Mais tags',() => {
    state.expanded = !state.expanded;
    updateExpansion();
  },'pack-filter-tag');
  more.setAttribute('aria-controls',extra.id);
  function updateExpansion() {
    extra.hidden = !state.expanded;
    more.textContent = extra.hidden ? 'Mais tags' : 'Menos tags';
    more.setAttribute('aria-expanded',String(!extra.hidden));
  }
  function selectionChip(label, remove) {
    const chip = button(label + ' ×',remove,'pack-filter-tag pack-active-filter');
    chip.setAttribute('aria-label','Remover filtro ' + label);
    return chip;
  }
  function refreshChips() {
    const selections = [];
    for (const {label,select,format} of selects) {
      if (!select.value) continue;
      selections.push(selectionChip(label + ': ' + format(select.value),() => {
        select.value = '';
        select.onchange();
        select.focus({preventScroll:true});
      }));
    }
    for (const [tag,control] of tagButtons) {
      const selected = selectedTags.has(tag);
      control.setAttribute('aria-pressed',String(selected));
      if (!selected) continue;
      selections.push(selectionChip(tag,() => {
        selectedTags.delete(tag);
        updateSelection();
        (extra.hidden ? more : control).focus({preventScroll:true});
      }));
    }
    chips.replaceChildren(...selections);
    chips.hidden = !selections.length;
  }
  function updateSelection() {
    refreshChips();
    render();
  }
  const clear = button('Limpar filtros',() => {
    for (const {select} of selects) select.value = '';
    selectedValues.clear();
    selectedTags.clear();
    updateSelection();
  },'pack-filter-tag');
  controls.append(clear);
  if (tags.length) controls.append(more);
  controls.append(toolbar);
  panel.append(controls,chips,extra);
  updateExpansion();
  refreshChips();
  return {
    panel,
    matches:sample => selects.every(({select,matches}) => !select.value || matches(sample,select.value)) &&
      [...selectedTags].every(tag => sample.tags.includes(tag))
  };
}

async function openPack(pack) {
  if (activeView !== 'details') packReturn = {view:activeView,sidebar:activeSidebar,scroll:$('.shell').scrollTop,focus:document.activeElement};
  const details = $('#details');
  destroyRowWaves(details);
  const id = show('details','browse');
  packLoad = new AbortController();
  const options = {signal:packLoad.signal};
  details.scrollTop = 0;
  const navigation = item('div','','pack-navigation');
  navigation.append(button('← Voltar',() => {
    const previous = packReturn || {view:'library',sidebar:'home',scroll:0};
    show(previous.view,previous.sidebar);
    requestAnimationFrame(() => {
      $('.shell').scrollTop = previous.scroll;
      if (previous.focus?.isConnected) previous.focus.focus({preventScroll:true});
    });
  },'pack-back-button'));
  const head = item('article','','pack-head is-loading');
  const info = item('div','','pack-info');
  const title = item('div','','pack-title-row');
  title.append(item('h1',pack.name,'pack-title'),favoriteButton('pack',pack));
  info.append(item('p',pack.maker,'pack-creator'),title);
  if (pack.genre) info.append(item('span',pack.genre,'sample-detail'));
  const description = item('p','','pack-description');
  description.hidden = true;
  info.append(description);
  head.append(cover(pack,'pack-cover'),info);
  const heading = item('header','','samples-head');
  heading.append(item('h2','Samples do pack'));
  const toolbar = item('div','','sample-toolbar');
  const field = item('label','','sample-search');
  field.append(item('span','⌕'));
  const filter = item('input');
  filter.type = 'search';
  filter.placeholder = 'Buscar por nome…';
  filter.setAttribute('aria-label','Buscar samples por nome');
  field.append(filter);
  const status = item('span','','sample-filter-status');
  status.setAttribute('aria-live','polite');
  const bar = item('div','','pack-loading-line sweep-line');
  bar.setAttribute('aria-label','Carregando arquivos');
  bar.setAttribute('role','status');
  info.append(bar);
  toolbar.append(field,status);
  const list = item('div','','sample-list');
  details.replaceChildren(navigation,head);
  try {
    const route = itemRoute('files',pack);
    let data = await api(route,options);
    if (id !== request) return;
    if (Number.isSafeInteger(data.total) && data.total >= 0) {
      if (!packSampleCounts.has(pack.id) && packSampleCounts.size >= 300) {
        packSampleCounts.delete(packSampleCounts.keys().next().value);
      }
      packSampleCounts.set(pack.id,data.total);
      for (const meta of document.querySelectorAll('[data-pack-id="' + CSS.escape(pack.id) + '"] .catalog-meta')) {
        packCardMeta(meta,pack);
      }
    }
    bar.remove();
    head.classList.remove('is-loading');
    if (data.description) {
      description.textContent = data.description;
      description.hidden = false;
    }
    const progress = item('div','','pack-filter-progress');
    progress.setAttribute('role','status');
    progress.hidden = true;
    const pagination = item('nav','','pagination');
    pagination.setAttribute('aria-label','Paginação dos samples do pack');
    const filterPanel = item('div');
    details.append(heading,filterPanel,progress,list,pagination);
    const pageSize = data.files.length || 30;
    let index;
    let filters;
    let page = 1;
    let pageRequest = 0;
    let requestedPage;
    const state = {values:new Map(),selectedTags:new Set(),expanded:false};
    const hasFilters = () => state.values.size > 0 || state.selectedTags.size > 0;
    function updateFilters(source) {
      const active = document.activeElement;
      const focused = filterPanel.contains(active);
      const key = focused && (active.tagName === 'SELECT' ? active.previousElementSibling.textContent : active.textContent);
      filters = packSampleFilters(source.files,source.taxonomies,state,() => render(index ? 1 : page),toolbar);
      filterPanel.replaceChildren(filters.panel);
      if (focused) {
        const control = [...filterPanel.querySelectorAll('select,button')].find(node =>
          node.tagName === active.tagName && (node.tagName === 'SELECT' ? node.previousElementSibling.textContent : node.textContent) === key);
        (active === filter ? filter : control)?.focus({preventScroll:true});
      }
    }
    function render(next = page) {
      const query = filter.value.trim().toLocaleLowerCase();
      const files = (index?.files || data.files).filter(sample =>
        sample.name.toLocaleLowerCase().includes(query) && (!filters || filters.matches(sample)));
      const pages = index ? Math.ceil(files.length / pageSize) : data.pages;
      page = Math.min(next,Math.max(1,pages));
      const visible = index ? files.slice((page - 1) * pageSize,page * pageSize) : files;
      const queue = visible.filter(sample => sample.hasPreview);
      destroyRowWaves(list);
      list.replaceChildren(...visible.map(sample => fileRow(sample,pack,queue,{showCover:false})));
      if (!visible.length) list.append(item('p','Nenhum sample encontrado.','pack-filter-progress'));
      status.textContent = index ? number.format(files.length) +
        (query || hasFilters() ? ' de ' + number.format(index.files.length) : '') + ' samples'
        : (query || hasFilters() ? number.format(files.length) + ' nesta página · ' : '') + number.format(data.total) + ' samples';
      renderPagination(pagination,page,pages,go);
    }
    async function go(next) {
      if (!index) {
        requestedPage = next;
        const pending = ++pageRequest;
        try {
          const result = await api(route + '&page=' + next,options);
          if (id !== request || index || pending !== pageRequest) return;
          requestedPage = undefined;
          data = result;
          updateFilters(data);
        } catch (error) {
          if (id === request && !index && pending === pageRequest) {
            requestedPage = undefined;
            notice(error.message);
          }
          return;
        }
      }
      render(next);
      toolbar.scrollIntoView({block:'nearest'});
    }
    async function loadFilters() {
      if (data.pages > 1) {
        const indicator = item('span','','sweep-line pack-filter-indicator');
        indicator.setAttribute('aria-hidden','true');
        progress.hidden = false;
        progress.replaceChildren(indicator,item('span',number.format(data.files.length) + ' de ' +
          number.format(data.total) + ' samples disponíveis · Carregando o restante do pack…'));
      }
      try {
        const result = data.pages <= 1 ? data : await api(route + '&scope=pack',options);
        while (id === request && filterPanel.querySelector('select:open')) {
          await new Promise(resolve => setTimeout(resolve,120));
        }
        if (id !== request) return;
        index = result;
        updateFilters(index);
        if (index.files.length < index.total) {
          progress.hidden = false;
          progress.textContent = 'Filtros disponíveis para ' + number.format(index.files.length) +
            ' dos ' + number.format(index.total) + ' samples informados pelo catálogo.';
        } else {
          progress.remove();
        }
        render(requestedPage ?? (filter.value.trim() || hasFilters() ? 1 : page));
        requestedPage = undefined;
      } catch (error) {
        if (id === request) {
          progress.hidden = false;
          progress.textContent = 'Os filtros estão limitados à página atual. ';
          progress.append(button('Tentar novamente',loadFilters,'pack-filter-tag'));
        }
      }
    }
    filter.oninput = () => render(index ? 1 : page);
    if (data.pages > 1) updateFilters(data);
    render();
    void loadFilters();
  } catch (error) {
    if (id === request) {
      bar.remove();
      head.classList.remove('is-loading');
      status.textContent = error.message;
      details.append(toolbar);
    }
  } finally {
    if (id === request) status.setAttribute('aria-busy','false');
  }
}
function updateFolder(path) {
  $('#folder').textContent = path;
  $('#folder').title = path;
}
function settings() {
  show('preferences','settings');
  renderHistory();
}
async function chooseFolder() {
  $('#choose-folder').disabled = true;
  try {
    const path = await window.betterSplice.chooseDownloadFolder();
    if (path) {
      updateFolder(path);
      notice('Pasta de downloads atualizada.');
    }
  } catch (error) { notice(error.message.replace(/^.*?Error: /,'')); }
  finally { $('#choose-folder').disabled = false; }
}
$('#choose-folder').onclick = chooseFolder;
$('#open-folder').onclick = async () => {
  try { await window.betterSplice.openDownloadFolder(); }
  catch (error) { notice(error.message.replace(/^.*?Error: /,'')); }
};
function setTheme(theme) {
  document.body.dataset.theme = theme;
  $('#theme-label').textContent = theme === 'light' ? 'Tema escuro' : 'Tema claro';
  $('#theme').title = $('#theme-label').textContent;
  dockWave?.redraw();
  for (const row of document.querySelectorAll('.sample-waveform')) row.realWave?.redraw();
}
setTheme('dark');
const sidebarToggle = $('#sidebar-toggle');
function setSidebarCompact(compact) {
  document.body.classList.toggle('sidebar-compact',compact);
  sidebarToggle.setAttribute('aria-pressed',String(compact));
  sidebarToggle.title = compact ? 'Expandir menu' : 'Recolher menu';
  sidebarToggle.setAttribute('aria-label',sidebarToggle.title);
}
let sidebarChanged = false;
sidebarToggle.onclick = async () => {
  const compact = sidebarToggle.getAttribute('aria-pressed') !== 'true';
  sidebarChanged = true;
  setSidebarCompact(compact);
  try { await api('sidebar',{method:'POST',body:JSON.stringify({compact})}); }
  catch (error) { notice(error.message); }
};
function updateWindowControls(maximized) {
  if (typeof maximized !== 'boolean') return;
  const control = $('#window-maximize');
  control.querySelector('.icon-maximize').toggleAttribute('hidden',maximized);
  control.querySelector('.icon-restore').toggleAttribute('hidden',!maximized);
  control.title = maximized ? 'Restaurar janela' : 'Maximizar';
  control.setAttribute('aria-label',control.title);
}
for (const [id,command] of [
  ['window-minimize','minimize'],['window-maximize','toggle-maximize'],['window-close','close']
]) {
  $('#' + id).onclick = () => window.betterSplice?.windowCommand(command).then(updateWindowControls).catch(console.error);
}
window.betterSplice?.onWindowMaximized(updateWindowControls);
$('#theme').onclick = () => setTheme(document.body.dataset.theme === 'light' ? 'dark' : 'light');
$('#home').onclick = () => {
  show('library','home');
  $('#filter').value = searchTerm = '';
  $('#sort').value = $('#genre').value = '';
  searchMode = 'samples';
  $('#search-samples').setAttribute('aria-pressed','true');
  $('#search-packs').setAttribute('aria-pressed','false');
  $('#search-modes').hidden = true;
  $('#search-results').hidden = true;
  runSearch();
};
$('#browse').onclick = () => {
  show('library','browse');
  setSearchMode('packs');
  runSearch();
};
$('#new-releases').onclick = () => {
  show('library','new-releases');
  $('#filter').value = searchTerm = '';
  $('#genre').value = '';
  $('#sort').value = 'recency';
  runSearch(1,true);
};
$('#settings').onclick = settings;
$('#favorites').onclick = () => {
  show('favorites-view','favorites');
  renderFavorites();
};
const accountButton = $('#splice-account');
const welcome = $('#welcome');
const spliceConnect = $('#splice-connect');
async function finishWelcome() {
  if (welcome.open) welcome.close();
  await window.betterSplice?.dismissWelcome();
}
async function applySpliceAccess(access, announce) {
  if (!access) return;
  const expanded = [];
  if (access.packs) expanded.push('packs');
  if (access.samples) expanded.push('samples');
  const avatar = $('#splice-avatar');
  const connected = Boolean(access.signedIn || expanded.length || access.avatar);
  $('#splice-account-label').textContent = connected ? 'Minha conta' : 'Entrar no Splice';
  $('#splice-account').title = $('#splice-account-label').textContent;
  avatar.hidden = !access.avatar;
  $('#splice-account-icon').hidden = Boolean(access.avatar);
  if (access.avatar) avatar.src = access.avatar;
  else avatar.removeAttribute('src');
  if (connected) await finishWelcome();
  if ((connected || announce) && activeView === 'library') await runSearch();
  if (announce) notice(expanded.length
    ? 'Paginação ampliada para ' + expanded.join(' e ') + '.'
    : connected ? 'Conta conectada. O Splice ainda não retornou páginas extras nesta consulta.'
      : 'A sessão ainda não foi confirmada. Você pode tentar entrar novamente.');
}
accountButton.onclick = async () => {
  if (!window.betterSplice || accountButton.disabled) return;
  accountButton.disabled = true;
  notice();
  spliceConnect.showModal();
  try { await applySpliceAccess(await window.betterSplice.openSpliceSignIn(),true); }
  catch (error) { notice(error.message.replace(/^.*?Error: /,''),() => accountButton.click()); }
  finally {
    if (spliceConnect.open) spliceConnect.close();
    accountButton.disabled = false;
  }
};
window.betterSplice?.onSpliceSignInReady?.(() => { if (spliceConnect.open) spliceConnect.close(); });
function cancelSpliceConnection() {
  window.betterSplice?.cancelSpliceSignIn().catch(error => notice(error.message));
}
$('#splice-connect-cancel').onclick = cancelSpliceConnection;
spliceConnect.addEventListener('cancel',event => {
  event.preventDefault();
  cancelSpliceConnection();
});
$('#welcome-skip').onclick = () => finishWelcome().catch(error => notice(error.message));
$('#welcome-login').onclick = () => {
  welcome.close();
  accountButton.click();
};
welcome.addEventListener('cancel',event => {
  event.preventDefault();
  finishWelcome().catch(error => notice(error.message));
});
$('#genre').onchange = () => openPage(1);
for (const option of $('#genre').options) {
  const shortcut = button(option.value ? option.textContent : 'Todos',() => {
    $('#filter').value = searchTerm = '';
    $('#sort').value = '';
    $('#genre').value = option.value;
    runSearch();
  },'destination-button');
  shortcut.dataset.genre = option.value;
  $('#home-genres').append(shortcut);
}
$('#view-all-favorites').onclick = () => $('#favorites').click();
$('#sort').onchange = () => runSearch();
$('#refresh-library').onclick = () => {
  const key = JSON.stringify([searchTerm,$('#genre').value,$('#sort').value]);
  const page = searchTerm && searchMode === 'samples' ? samplePage : catalogKey === key ? current.page : 1;
  runSearch(page,true);
};
const suggestionMenu = $('#search-suggestions');
const searchField = $('#filter');
let suggestionTimer;
let suggestionRequest;
function closeSuggestions() {
  clearTimeout(suggestionTimer);
  suggestionRequest?.abort();
  suggestionMenu.hidden = true;
}
function submitSearch(term,mode) {
  closeSuggestions();
  searchField.value = searchTerm = term;
  if (mode) setSearchMode(mode);
  runSearch();
}
$('#search-form').onsubmit = event => { event.preventDefault(); submitSearch(searchField.value.trim()); };
searchField.addEventListener('input',() => {
  closeSuggestions();
  const q = searchField.value.trim();
  if (q.length < 2) return;
  suggestionTimer = setTimeout(async () => {
    const controller = new AbortController();
    suggestionRequest = controller;
    const options = {signal:controller.signal};
    const [packs,samples] = await Promise.allSettled([
      api('packs?' + new URLSearchParams({q,page:1}),options),
      api('search-samples?' + new URLSearchParams({q,page:1,probe:0}),options)
    ]);
    if (controller.signal.aborted || activeView !== 'library') return;
    const groups = [];
    for (const [title,records,action] of [
      ['Packs',packs.value?.packs,pack => { searchField.focus(); closeSuggestions(); openPack(pack); }],
      ['Samples',samples.value?.files,sample => { searchField.focus(); submitSearch(sample.name.replace(/\.[^.]+$/,''),'samples'); }]
    ]) {
      if (!records?.length) continue;
      const group = item('section');
      group.append(item('h2',title));
      for (const record of records.slice(0,3)) group.append(button(record.name,() => action(record),'suggestion-result'));
      groups.push(group);
    }
    suggestionMenu.replaceChildren(...groups);
    suggestionMenu.hidden = !groups.length;
  },300);
});
$('.catalog-query').addEventListener('focusout',event => {
  if (!event.currentTarget.contains(event.relatedTarget)) closeSuggestions();
});
$('.catalog-query').addEventListener('keydown',event => {
  if (suggestionMenu.hidden) return;
  if (event.key === 'Escape') { event.preventDefault(); searchField.focus(); closeSuggestions(); }
  if (event.key === 'ArrowDown' && event.target === searchField) {
    event.preventDefault();
    suggestionMenu.querySelector('button')?.focus();
  }
});
const shelfPositions = new WeakMap();
function updateShelfControls(shelf) {
  const remaining = shelf.scrollWidth - shelf.clientWidth - shelf.scrollLeft;
  const overflow = shelf.scrollWidth - shelf.clientWidth > 2;
  shelf.classList.toggle('can-scroll-right',remaining > 2);
  for (const control of document.querySelectorAll('[data-shelf="' + shelf.id + '"]')) control.disabled = !overflow;
}
function fillShelf(id,packs) {
  const shelf = document.getElementById(id);
  shelfPositions.delete(shelf);
  shelf.replaceChildren(...packs.map(card));
  shelf.scrollLeft = 0;
  requestAnimationFrame(() => updateShelfControls(shelf));
}
const shelfObserver = new ResizeObserver(entries => entries.forEach(entry => updateShelfControls(entry.target)));
for (const shelf of document.querySelectorAll('#shelf,#new-list,#favorite-list')) {
  shelfObserver.observe(shelf);
  shelf.addEventListener('scroll',() => updateShelfControls(shelf),{passive:true});
  for (const event of ['scrollend','wheel','pointerdown']) shelf.addEventListener(event,() => shelfPositions.delete(shelf));
}
for (const control of document.querySelectorAll('[data-shelf]')) control.onclick = () => {
  const shelf = document.getElementById(control.dataset.shelf);
  const max = shelf.scrollWidth - shelf.clientWidth;
  if (max <= 2 || !shelf.firstElementChild) return;
  const first = shelf.firstElementChild.getBoundingClientRect().left;
  const offsets = [...new Set([...Array.from(shelf.children,card =>
    Math.round(Math.min(max,Math.max(0,card.getBoundingClientRect().left - first)))),max])];
  const position = shelfPositions.get(shelf) ?? shelf.scrollLeft;
  const index = offsets.reduce((nearest,value,i) => Math.abs(value - position) < Math.abs(offsets[nearest] - position) ? i : nearest,0);
  const direction = Number(control.dataset.step);
  const last = offsets.length - 1;
  const wrapped = direction < 0 ? index === 0 : index === last;
  const target = wrapped ? (direction < 0 ? last : 0) : Math.max(0,Math.min(last,index + direction * 5));
  const next = offsets[target];
  shelfPositions.set(shelf,next);
  const instant = wrapped || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches;
  shelf.scrollTo({left:next,behavior:instant ? 'instant' : 'smooth'});
};
function updateMotionState() {
  document.body.classList.toggle('motion-paused',document.hidden || !document.hasFocus());
}
for (const event of ['focus','blur']) window.addEventListener(event,updateMotionState);
document.addEventListener('visibilitychange',updateMotionState);
updateMotionState();
const visibleMotion = new IntersectionObserver(entries => {
  for (const entry of entries) entry.target.toggleAttribute('data-offscreen',!entry.isIntersecting);
});
const motionSelectors = '.sweep-line,.catalog-skeleton-cover';
function observeMotion(node) {
  if (!(node instanceof Element)) return;
  if (node.matches(motionSelectors)) visibleMotion.observe(node);
  for (const child of node.querySelectorAll(motionSelectors)) visibleMotion.observe(child);
}
observeMotion(document.body);
new MutationObserver(records => {
  for (const record of records) {
    for (const node of record.addedNodes) observeMotion(node);
    for (const node of record.removedNodes) {
      if (!(node instanceof Element) || node.isConnected) continue;
      if (node.matches(motionSelectors)) visibleMotion.unobserve(node);
      for (const child of node.querySelectorAll(motionSelectors)) visibleMotion.unobserve(child);
    }
  }
}).observe(document.body,{childList:true,subtree:true});
window.addEventListener('keydown',event => {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
  event.preventDefault();
  if (activeView !== 'library') show('library','browse');
  $('#filter').focus();
});
function setSearchMode(mode) {
  searchMode = mode;
  for (const entry of ['samples','packs']) $('#search-' + entry).setAttribute('aria-pressed',String(mode === entry));
}
function updatePlayedShelf() {
  $('#played-shelf').hidden = activeSidebar !== 'home' || Boolean(searchTerm || $('#genre').value) || !recentPreviews.length;
}
function renderPlayedShelf(entries) {
  recentPreviews = entries.filter(entry => entry?.pack || entry?.sample);
  const cards = recentPreviews.map(entry => {
    const media = entry.pack || entry.sample;
    const name = entry.pack ? media.name : media.name.replace(/\.[^.]+$/,'') || media.name;
    const control = button('',async () => {
      if (entry.pack) { playPackPreview(entry.pack); return; }
      control.disabled = true;
      try {
        const sample = await api('recent-sample?id=' + encodeURIComponent(entry.id));
        if (!sample.hasPreview) throw new Error('Esta prévia não está mais disponível.');
        playSample(sample,{name:sample.packName || 'Splice',image:sample.image},[sample]);
      } catch (error) { notice(error.message); }
      finally { control.disabled = false; }
    },'played-preview');
    control.setAttribute('aria-label','Ouvir prévia de ' + name);
    control.append(cover(media,'played-cover'),item('span',name,'played-name'),item('span','▶','played-play'));
    return control;
  });
  $('#played-list').replaceChildren(...cards);
  updatePlayedShelf();
}
for (const mode of ['samples','packs']) $('#search-' + mode).onclick = () => {
  setSearchMode(mode);
  runSearch();
};
api('settings').then(data => {
  if (!$('#folder').textContent) updateFolder(data.folder);
  if (!sidebarChanged) setSidebarCompact(data.sidebarCompact === true);
}).catch(error => notice(error.message));
api('library').then(state => {
  applyLibrary(state);
  if (!recordedPlayback) renderPlayedShelf(state.recentPreviews || []);
  if (!volumeChanged) {
    volume.value = String(state.volume);
    updateVolume();
  }
  if (activeView === 'favorites-view') renderFavorites();
  if (activeView === 'preferences') renderHistory();
}).catch(error => notice(error.message));
function showIntro(loading) {
  const intro = $('#startup');
  const layout = $('.app-layout');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const listeners = new AbortController();
  const options = {signal:listeners.signal};
  return new Promise(resolve => {
    function dismiss() {
      clearTimeout(limit);
      listeners.abort();
      intro.remove();
      layout.inert = false;
      resolve();
    }
    const limit = setTimeout(dismiss,8000);
    if (reduced.matches) { dismiss(); return; }
    layout.inert = true;
    for (let i = 0; i < 25; i++) {
      const bar = document.createElement('i');
      bar.style.height = (4 + Math.abs(Math.sin(i * 1.7)) * 20 * Math.sin(i / 24 * Math.PI)) + 'px';
      bar.style.animationDelay = (-i * .09) + 's';
      intro.querySelector('.intro-wave').append(bar);
    }
    intro.addEventListener('pointerdown',dismiss,options);
    window.addEventListener('keydown',dismiss,options);
    document.addEventListener('visibilitychange',() => { if (document.hidden) dismiss(); },options);
    reduced.addEventListener('change',dismiss,options);
    document.addEventListener('update-visible',dismiss,options);
    const minimum = new Promise(done => setTimeout(done,2100));
    Promise.allSettled([loading,minimum]).then(() => {
      if (intro.isConnected) intro.animate([{opacity:1},{opacity:0}],{duration:300,easing:'ease-out'}).onfinish = dismiss;
    });
  });
}
const introFinished = showIntro(openPage(1));
setInterval(refreshRecentCatalog,5000);
window.addEventListener('focus',refreshRecentCatalog);
document.addEventListener('visibilitychange',refreshRecentCatalog);
if (window.betterSplice) {
  Promise.all([window.betterSplice.shouldShowWelcome(),window.betterSplice.refreshSpliceAccess()])
    .then(async ([firstStart,access]) => {
      await applySpliceAccess(access,false);
      await introFinished;
      if (firstStart && !access?.packs && !access?.samples && !access?.avatar && !$('#update-card').matches(':modal')) {
        welcome.showModal();
      }
    }).catch(() => {});
}
