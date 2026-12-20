const http = require('node:http');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const fs = require('node:fs/promises');
const { statSync } = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } = require('node:crypto');

const origin = 'https://splice.com';
let local;
let signedInFetch;
let access = { packs:false, samples:false };
const exec = promisify(execFile);
let preferences = process.env.BETTER_SPLICE_SETTINGS || path.join(__dirname, 'settings.json');
let collectionFile;
let dragFiles;
const unregisteredDownloads = new Map();
const fileTasks = new Map();
const defaultFolder = path.join(homedir(), 'Downloads', 'Better Splice');
const collections = new Set(['hip-hop','house','pop','trap','rnb','techno','cinematic','ambient','synthwave']);
const catalog = new Map();
const cache = new Map();
const packIndexes = new Map();
const packPages = new Map();
const samples = new Map();
const catalogLimit = 2000;
const sampleLimit = 10000;
const recentPreviewLimit = 4;
const referenceKey = randomBytes(32);
const previewCache = new Map();
const samplePreviewPattern = /^\/audio_samples\/[a-f0-9]{64}(?:-scrambled)?\/[a-f0-9]{64}\.mp3$/i;
const packPreviewPattern = /^https:\/\/s3-us-west-1\.amazonaws\.com\/spliceblob\.splice\.com\/sample_pack_demos\/[a-f0-9-]+\/demo\.mp3$/i;
const wavePattern = /^https:\/\/(?:spliceblob\.splice\.com\/|s3-us-west-1\.amazonaws\.com\/spliceblob\.splice\.com\/)audio_samples\/[a-f0-9]{64}\.wv\.json$/i;
const types = { '/': ['index.html','text/html'], '/app.js': ['app.js','text/javascript'], '/notification.js': ['notification.js','text/javascript'], '/style.css': ['style.css','text/css'], '/wavs-ui.css': ['wavs-ui.css','text/css'], '/assets/better-splice.png': ['assets/better-splice.png','image/png'] };
types['/update-ui.js'] = ['update-ui.js','text/javascript'];
types['/assets/inter.woff2'] = ['assets/inter.woff2','font/woff2'];
types['/assets/inter-tight.woff2'] = ['assets/inter-tight.woff2','font/woff2'];
types['/waveform.js'] = ['waveform.js','text/javascript'];

function remember(map, limit, record) {
  map.delete(record.id);
  map.set(record.id,record);
  if (map.size > limit) map.delete(map.keys().next().value);
  return record;
}

// Open views and playback queues can outlive the server's recent entries.
function itemReference(type, record) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm',referenceKey,iv);
  cipher.setAAD(Buffer.from(type));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(record),'utf8'),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64url');
}

function referencedItem(type, id, reference) {
  if (typeof reference !== 'string') return;
  try {
    const bytes = Buffer.from(reference,'base64url');
    const cipher = createDecipheriv('aes-256-gcm',referenceKey,bytes.subarray(0,12));
    cipher.setAAD(Buffer.from(type));
    cipher.setAuthTag(bytes.subarray(12,28));
    const record = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString('utf8'));
    if (record.id === id) return record;
  } catch { /* Ignore invalid references. */ }
}

function findSample(id, reference) {
  const sample = samples.get(id) || referencedItem('sample',id,reference);
  if (sample) return remember(samples,sampleLimit,sample);
}

async function findPack(id, reference) {
  let pack = catalog.get(id) || referencedItem('pack',id,reference);
  if (!pack) {
    const state = await readLibrary();
    pack = [...state.favorites,...state.recentPreviews].find(item => item?.type === 'pack' && item.id === id)?.pack;
  }
  if (pack) return remember(catalog,catalogLimit,pack);
}

function searchResult(html, page, accepts) {
  let best;
  for (const match of html.matchAll(/<script\b[^>]*data-sveltekit-fetched[^>]*>([\s\S]*?)<\/script>/g)) {
    let result;
    try { result = JSON.parse(JSON.parse(match[1]).body).data?.assetsSearch; } catch { continue; }
    if (!Array.isArray(result?.items) || result.pagination_metadata?.currentPage !== page || !accepts(result.items)) continue;
    if (!best || result.items.length > best.items.length) best = result;
  }
  if (!best) throw new Error('Não foi possível ler esta página do catálogo.');
  return best;
}

function packRecord(item) {
  const files = item.files || [];
  const cover = files.find(file => file.asset_file_type_slug === 'cover_image' && file.url?.startsWith('https://splice-res.cloudinary.com/'));
  const preview = files.find(file => ['demo_mp3','preview_mp3'].includes(file.asset_file_type_slug) && packPreviewPattern.test(file.url));
  const slugs = [item.provider?.permalink_slug, item.permalink_slug];
  return {
    id: item.uuid, name: item.name, maker: item.provider?.name || '', genre: item.main_genre || '',
    image: cover?.url || '', preview:preview?.url || '',
    official: slugs.every(slug => typeof slug === 'string' && /^[\w-]+$/.test(slug)) ? origin + '/sounds/packs/' + slugs.join('/') : origin + '/sounds/search/packs'
  };
}

function parsePage(html, page, pageLimit) {
    const result = searchResult(html, page, items => !items.length || items[0].asset_type_slug === 'pack');
    const packs = result.items.filter(item => item.asset_type_slug === 'pack').map(packRecord);
    return { page, total: result.response_metadata.records, pages: Math.min(pageLimit, result.pagination_metadata.totalPages), packs };
}

function spliceFetch(url, authenticated = false, timeout = 18000) {
  const options = { redirect:'error', signal:AbortSignal.timeout(timeout) };
  return authenticated && signedInFetch ? signedInFetch(url,{...options,credentials:'include',cache:'no-store'}) : fetch(url,options);
}

async function refreshSpliceAccess() {
  if (!signedInFetch) return access;
  const candidates = [
    ['packs','/sounds/search/packs?page=101',101,'pack'],
    ['samples','/sounds/genres/hip-hop/samples?page=2',2,'sample']
  ];
  const results = await Promise.all(candidates.map(async ([key,route,page,type]) => {
    try {
      const response = await spliceFetch(origin + route,true);
      if (!response.ok) return [key,false];
      const result = searchResult(await response.text(),page,items => items[0]?.asset_type_slug === type);
      return [key,Boolean(result.items.length)];
    } catch { return [key,false]; }
  }));
  access = Object.fromEntries(results);
  cache.clear();
  return access;
}

function load(page, genre, term, sort, refresh) {
  const extended = access.packs;
  const key = JSON.stringify([genre,page,term,sort,extended]);
  const cached = cache.get(key);
  if (!refresh && cached && Date.now() - cached.created < 120000) return cached.task;
  const task = (async () => {
    const route = genre ? '/sounds/genres/' + genre + '/packs' : '/sounds/search/packs';
    const query = new URLSearchParams({page});
    if (term) query.set('filepath',term);
    if (sort) query.set('sort',sort);
    const url = origin + route + '?' + query;
    async function read(authenticated) {
      const response = await spliceFetch(url,authenticated,authenticated && page <= 100 ? 5500 : 18000);
      if (!response.ok) throw new Error('O Splice respondeu com HTTP ' + response.status + '.');
      return parsePage(await response.text(),page,authenticated ? 1000 : 100);
    }
    let result;
    try { result = await read(extended); }
    catch (error) {
      if (!extended || page > 100) throw error;
      result = await read(false);
    }
    result.packs = result.packs.map(pack => {
      remember(catalog,catalogLimit,pack);
      return { ...pack, reference:itemReference('pack',pack) };
    });
    return result;
  })();
  if (cache.size >= 100) cache.delete(cache.keys().next().value);
  cache.set(key, { task, created:Date.now() });
  task.catch(() => { if (cache.get(key)?.task === task) cache.delete(key); });
  return task;
}

function classify(tags) {
  const aliases = { vocals:'vocal', drums:'drums', percussion:'percussão', hats:'hi-hat', kicks:'kick', snares:'snare', claps:'clap', keys:'teclas', synth:'synth', fx:'efeitos', guitar:'guitarra', bass:'baixo', cymbals:'pratos', rides:'ride', shakers:'shaker', rims:'rim', '808':'808', loops:'loops' };
  const priorities = ['vocals','kicks','snares','hats','claps','808','rides','cymbals','shakers','rims','percussion','drums','guitar','keys','synth','bass','fx'];
  const selected = priorities.find(tag => tags.includes(tag));
  return aliases[selected || tags[0]] || tags[0] || 'outros';
}

async function loadFiles(pack, page, indexing = false) {
  if (!pack.official.startsWith(origin + '/sounds/packs/')) throw new Error('Pack sem página de arquivos.');
  const url = pack.official + '/samples?page=' + page;
  const options = { timeout: indexing ? 45000 : 19000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 };
  const retry = indexing ? ['--retry','2','--retry-max-time','30'] : [];
  const { stdout } = await exec('curl.exe', ['--fail','--silent','--show-error','--location','--proto','=https','--max-time','17',...retry,url], options);
  const source = searchResult(stdout, page, items => !items.length || items[0].asset_type_slug === 'sample');
  let description = '';
  for (const match of stdout.matchAll(/<script\b[^>]*data-sveltekit-fetched[^>]*>([\s\S]*?)<\/script>/g)) {
    try {
      const detail = JSON.parse(JSON.parse(match[1]).body).data?.pack;
      if (detail?.uuid === pack.id && typeof detail.description === 'string') {
        description = detail.description.trim();
        break;
      }
    } catch { /* Skip unrelated page data. */ }
  }
  const taxonomies = Object.fromEntries((source.tag_summary || []).map(({tag}) => [tag.label,tag.taxonomy?.name]));
  return { ...formatSamples(source,page, {pack,page}), description, taxonomies };
}

function readPackPage(pack,page,indexing = false) {
  const key = JSON.stringify([pack.id,page]);
  const cached = packPages.get(key);
  if (cached && (!cached.expires || cached.expires > Date.now())) return cached.task;
  const entry = { task:loadFiles(pack,page,indexing) };
  packPages.delete(key);
  packPages.set(key,entry);
  entry.task.then(() => {
    entry.expires = Date.now() + 120000;
    if (packPages.size > 120) {
      const oldest = [...packPages].find(([id,value]) => id !== key && value.expires);
      if (oldest) packPages.delete(oldest[0]);
    }
  },() => { if (packPages.get(key) === entry) packPages.delete(key); });
  return entry.task;
}

function indexPack(pack,res) {
  let entry = packIndexes.get(pack.id);
  if (entry?.expires > Date.now()) return entry.task;
  if (!entry || entry.expires) {
    entry = beginPackIndex(pack);
  }
  entry.readers++;
  res.once('close',() => {
    if (--entry.readers !== 0 || entry.expires) return;
    entry.cancelled = true;
    if (packIndexes.get(pack.id) === entry) packIndexes.delete(pack.id);
  });
  return entry.task;
}

function beginPackIndex(pack) {
  const entry = {readers:0,cancelled:false};
  entry.task = (async () => {
    const first = await readPackPage(pack,1,true);
    const pages = [first];
    for (let page = 2; page <= first.pages; page += 2) {
      // A page already in flight can still be shared with manual pagination.
      if (entry.cancelled) return;
      const batch = Array.from({length:Math.min(2,first.pages - page + 1)},(_,offset) => readPackPage(pack,page + offset,true));
      pages.push(...await Promise.all(batch));
    }
    if (entry.cancelled) return;
    const files = new Map(pages.flatMap(({files}) => files.map(sample => [sample.id,sample])));
    return { files:[...files.values()], total:first.total,
      taxonomies:Object.assign({},...pages.map(page => page.taxonomies)) };
  })();
  packIndexes.set(pack.id,entry);
  entry.task.then(() => {
    if (entry.cancelled) return;
    entry.expires = Date.now() + 120000;
    if (packIndexes.size > 12) {
      const oldest = [...packIndexes].find(([id,value]) => id !== pack.id && value.expires);
      if (oldest) packIndexes.delete(oldest[0]);
    }
  },() => { if (packIndexes.get(pack.id) === entry) packIndexes.delete(pack.id); });
  return entry;
}

function formatSamples(source,page,locator) {
  const modes = {major:'maj',minor:'min',maj:'maj',min:'min'};
  const files = source.items.filter(item => typeof item.name === 'string').map(item => {
    const tags = (item.tags || []).map(tag => tag.label).filter(Boolean);
    const waveform = item.files?.find(file => file.asset_file_type_slug === 'waveform' && wavePattern.test(file.url))?.url;
    const candidate = item.files?.find(file => file.asset_file_type_slug === 'preview_mp3')?.url;
    const preview = URL.parse(candidate || '');
    const publicPreview = preview?.origin === 'https://spliceproduction.s3.us-west-1.amazonaws.com' &&
      !preview.username && !preview.password && samplePreviewPattern.test(preview.pathname) ? preview.href : null;
    const relative = item.name.split('/');
    const parent = item.parents?.items?.find(asset => asset.__typename === 'PackAsset' || asset.asset_type_slug === 'pack') ||
      item.parents?.items?.[0];
    const pack = parent && packRecord(parent);
    const sourcePack = !locator?.pack && pack?.id && pack.name && pack.official.startsWith(origin + '/sounds/packs/')
      ? {...pack,reference:itemReference('pack',pack)} : undefined;
    const tonality = item.key && [item.key[0].toUpperCase() + item.key.slice(1),modes[item.chord_type]].filter(Boolean).join(' ');
    const record = { id: item.uuid, name: relative.at(-1), tags, category: classify(tags),
      duration: item.duration, bpm: item.bpm, key: item.key, tonality, kind:item.asset_category_slug,
      waveform, packName: pack?.name, image:pack?.image };
    const sample = remember(samples,sampleLimit,{ ...record, preview:publicPreview, locator });
    return { ...record, sourcePack, hasPreview:Boolean(publicPreview), reference:itemReference('sample',sample) };
  });
  return { files, page, total: source.response_metadata.records, pages: source.pagination_metadata.totalPages };
}

function sampleSearchFilters(params) {
  const filters = new URLSearchParams();
  for (const tag of new Set(params.getAll('tags'))) {
    if (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tag)) filters.append('tags',tag);
  }
  const kind = params.get('asset_category_slug');
  if (['loop','oneshot'].includes(kind)) filters.set('asset_category_slug',kind);
  const key = params.get('key');
  if (key && /^[a-g][#b]?$/i.test(key)) filters.set('key',key.toLowerCase());
  const mode = params.get('chord_type');
  if (['major','minor'].includes(mode)) filters.set('chord_type',mode);
  for (const name of ['bpm','min_bpm','max_bpm']) {
    const value = params.get(name);
    if (value && /^[1-9]\d{0,2}$/.test(value)) filters.set(name,value);
  }
  return filters;
}

async function searchSamples(term,page,sort,probe,filters = '') {
  const query = new URLSearchParams(filters);
  query.set('filepath',term);
  if (sort) query.set('sort',sort);
  const url = origin + '/sounds/search/samples?' + query;
  async function read(targetPage, authenticated) {
    const response = await spliceFetch(url + (targetPage > 1 ? '&page=' + targetPage : ''),authenticated,authenticated && targetPage === 1 ? 5500 : 18000);
    if (!response.ok) throw new Error('O Splice respondeu com HTTP ' + response.status + '.');
    return searchResult(await response.text(),targetPage,items => !items.length || items[0].asset_type_slug === 'sample');
  }
  let source;
  let expanded = page > 1;
  if (page > 1) {
    if (!signedInFetch) throw new Error('Esta busca só está disponível pela página pública.');
    source = await read(page,true);
  } else if (signedInFetch) {
    const [first,second] = await Promise.allSettled([read(1,true),probe && read(2,true)]);
    if (first.status === 'fulfilled') {
      source = first.value;
      if (second.status === 'fulfilled' && second.value) {
        const firstIds = new Set(source.items.map(item => item.uuid));
        expanded = second.value.items.some(item => !firstIds.has(item.uuid));
      }
    }
  }
  source ??= await read(1,false);
  const data = formatSamples(source,page,{term,page,sort,filters:String(filters)});
  const facets = (source.tag_summary || []).flatMap(({tag}) =>
    tag?.uuid && tag.label ? [{id:tag.uuid,label:tag.label,taxonomy:tag.taxonomy?.name}] : []);
  return { ...data, facets, pages: expanded ? data.pages : 1, expanded, official:url };
}

async function refreshSample({id,locator,name,sample}) {
  const title = name || sample?.name;
  let result;
  try {
    if (locator) result = locator.pack ? await loadFiles(locator.pack,locator.page) :
      await searchSamples(locator.term,locator.page,locator.sort,false,locator.filters);
  } catch (error) {
    if (!title) throw error;
  }
  let match = result?.files.find(file => file.id === id && file.hasPreview);
  if (!match && title) {
    const term = path.parse(title).name.slice(0,120);
    if (term) {
      const found = await searchSamples(term,1,'',false);
      match = found.files.find(file => file.id === id && file.hasPreview);
    }
  }
  if (match) return findSample(id,match.reference);
}

function getSamplePreview(sample, retry = true) {
  if (!sample?.preview) throw new Error('Prévia indisponível para este sample.');
  const key = sample.preview;
  if (previewCache.has(key)) return previewCache.get(key);
  if (previewCache.size >= 12) previewCache.delete(previewCache.keys().next().value);
  const signal = AbortSignal.timeout(20000);
  const download = (async () => {
    const response = await fetch(key, {redirect:'error',signal});
    if (response.status === 403) {
      await response.body?.cancel();
      if (retry && sample.locator) {
        const updated = await refreshSample(sample);
        if (updated?.preview && updated.preview !== key) return getSamplePreview(updated,false);
      }
      throw new Error('O link da prévia expirou. Atualize o pack ou a pesquisa.');
    }
    if (!response.ok || !response.body) throw new Error('A prévia está indisponível no Splice.');
    const bytes = await body(response.body, 12 * 1024 * 1024);
    if (!bytes.length) throw new Error('O Splice retornou uma prévia vazia.');
    return bytes;
  })().catch(error => {
    if (!signal.aborted && error.name !== 'TimeoutError') throw error;
    throw Object.assign(new Error('A prévia demorou para carregar.'),{code:'PREVIEW_TIMEOUT'});
  });
  previewCache.set(key, download);
  download.catch(() => {
    if (previewCache.get(key) === download) previewCache.delete(key);
  });
  return download;
}

function withFile(file, operation) {
  const task = (fileTasks.get(file) || Promise.resolve()).then(operation);
  const settled = task.catch(() => {});
  fileTasks.set(file,settled);
  settled.then(() => { if (fileTasks.get(file) === settled) fileTasks.delete(file); });
  return task;
}

async function writeJson(file, state) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temporary,JSON.stringify(state),{flag:'wx'});
    await fs.rename(temporary,file);
  } finally {
    await fs.rm(temporary,{force:true}).catch(() => {});
  }
}

function waveformPeakFile() {
  return path.join(path.dirname(preferences),'waveform-peaks.json');
}
async function readWaveformPeaks(file) {
  const stored = await fs.readFile(file,'utf8').then(JSON.parse).catch(() => ({}));
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
}
const waveformCacheKey = /^sample-v3:[\w-]{1,128}\|384$/;

async function readJson(file, defaults, valid) {
  let contents;
  try { contents = await fs.readFile(file,'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return defaults; throw error; }
  let state;
  try { state = JSON.parse(contents); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  if (state && typeof state === 'object' && !Array.isArray(state) && valid(state)) return state;

  const date = new Date().toISOString().replace(/:/g,'-');
  await fs.copyFile(file,file + '.corrompido-' + date + '-' + randomUUID(),fs.constants.COPYFILE_EXCL);
  await writeJson(file,defaults);
  return defaults;
}

function readSettings(file) {
  return readJson(file,{}, state => state.folder == null || typeof state.folder === 'string');
}

function folder() {
  const file = preferences;
  return withFile(file,async () => (await readSettings(file)).folder || defaultFolder);
}

async function setFolder(selected) {
  if (typeof selected !== 'string' || !path.win32.isAbsolute(selected) || !/^(?:[A-Za-z]:[\\/]|\\\\)/.test(selected)) {
    throw new Error('Escolha uma pasta absoluta do Windows.');
  }
  const directory = path.resolve(selected);
  await fs.mkdir(directory,{recursive:true});
  const file = preferences;
  await withFile(file,async () => {
    const settings = await readSettings(file);
    await writeJson(file,{...settings,folder:directory});
  });
  return directory;
}

async function readLibraryFile(file) {
  const state = await readJson(file,{volume:.35,favorites:[],history:[]}, state =>
    (state.volume == null || Number.isFinite(state.volume)) &&
    (state.favorites == null || Array.isArray(state.favorites)) &&
    (state.history == null || Array.isArray(state.history)));
  return { volume:state.volume ?? .35, favorites:state.favorites || [], history:state.history || [],
    recentPreviews:Array.isArray(state.recentPreviews)
      ? state.recentPreviews.filter(entry => entry?.pack || entry?.sample).slice(0,recentPreviewLimit)
      : [] };
}

function readLibrary() {
  const file = collectionFile;
  return withFile(file,() => readLibraryFile(file));
}

function updateLibrary(edit) {
  const file = collectionFile;
  return withFile(file,async () => {
    const state = await readLibraryFile(file);
    edit(state);
    await writeJson(file,state);
    return state;
  });
}

function registerDownload(entry) {
  return updateLibrary(state => {
    if (!state.history.some(item => item?.id === entry.id)) state.history.unshift(entry);
  });
}

async function historyFile(id) {
  const entry = (await readLibrary()).history.find(item => item?.id === id);
  if (!entry) throw new Error('Download não encontrado no histórico.');
  const file = await fs.stat(entry.file).catch(() => null);
  if (!file?.isFile()) throw new Error('O arquivo foi movido ou removido.');
  return entry.file;
}

function safeName(value) {
  const name = String(value).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').trim().replace(/^\.+|[. ]+$/g,'').slice(0,100);
  return !name || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ? '_' + name : name;
}

function previewDragFiles(directory) {
  const ready = new Map();
  const pending = new Map();

  function rememberSavedPreview(id,file) {
    return remember(ready,512,{id,file}).file;
  }

  function dragPreviewFile(id) {
    if (typeof id !== 'string' || !id || id.length > 128) return;
    const entry = ready.get(id);
    if (entry && statSync(entry.file,{throwIfNoEntry:false})?.isFile()) {
      return remember(ready,512,entry).file;
    }
    ready.delete(id);
  }

  async function prepareDragPreview(id) {
    if (typeof id !== 'string' || !id || id.length > 128) return;
    const existing = dragPreviewFile(id);
    if (existing) return existing;
    if (pending.has(id)) return pending.get(id);
    const task = (async () => {
      const {history} = await readLibrary();
      for (const entry of history) {
        if (entry?.sampleId !== id || typeof entry.file !== 'string' || !path.isAbsolute(entry.file) ||
            entry.wavTiming !== 'preserve-loops' || path.extname(entry.file).toLowerCase() !== '.wav') continue;
        if ((await fs.stat(entry.file).catch(() => null))?.isFile()) return rememberSavedPreview(id,entry.file);
      }
    })();
    pending.set(id,task);
    try { return await task; }
    finally { pending.delete(id); }
  }

  async function cacheDragWav(sample,bytes) {
    if (dragPreviewFile(sample.id)) return;
    if (!directory) throw new Error('Pasta temporária do arrasto indisponível.');
    const subfolder = path.join(directory,createHash('sha256').update(sample.id).digest('hex'));
    const file = path.join(subfolder,safeName(path.parse(sample.name).name) + '.wav');
    await fs.mkdir(subfolder,{recursive:true});
    const temporary = path.join(subfolder,randomUUID() + '.tmp');
    try {
      await fs.writeFile(temporary,bytes,{flag:'wx'});
      if (!dragPreviewFile(sample.id)) {
        await fs.rename(temporary,file);
        if (!dragPreviewFile(sample.id)) rememberSavedPreview(sample.id,file);
      }
    } finally {
      await fs.rm(temporary,{force:true}).catch(() => {});
    }
  }

  return { dragPreviewFile,prepareDragPreview,rememberSavedPreview,cacheDragWav };
}

async function body(req, limit) {
  const buffers = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('O arquivo ultrapassa o limite de tamanho.');
    buffers.push(chunk);
  }
  return Buffer.concat(buffers);
}

async function saveAudio(category, filename, bytes) {
  // Keep existing percussion downloads in the same directory.
  const destination = path.join(await folder(), safeName(category === 'percussão' ? 'percussao' : category));
  await fs.mkdir(destination,{recursive:true});
  const ext = path.extname(filename);
  const name = safeName(path.basename(filename,ext));
  for (let version = 1; ; version++) {
    const target = path.join(destination,name + (version > 1 ? ' (' + version + ')' : '') + ext);
    try { await fs.writeFile(target,bytes,{flag:'wx'}); return target; }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
}

function json(res, data) {
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  if (req.headers.host !== '127.0.0.1:' + server.address()?.port) { res.writeHead(403).end(); return; }
  const url = new URL(req.url, local);
  res.setHeader('X-Content-Type-Options','nosniff');
  try {
    if (req.method === 'POST' && req.headers.origin === local) {
      if (url.pathname === '/api/waveform-peaks') {
        const {key,peaks} = JSON.parse(await body(req,8192));
        if (typeof key !== 'string' || !waveformCacheKey.test(key) || !Array.isArray(peaks) ||
            peaks.length !== 384 || !peaks.every(value => Number.isFinite(value) && value >= 0 && value <= 1)) {
          res.writeHead(400).end(); return;
        }
        const file = waveformPeakFile();
        await withFile(file,async () => {
          const entries = await readWaveformPeaks(file);
          delete entries[key];
          entries[key] = peaks;
          for (const oldest of Object.keys(entries).slice(0,-160)) delete entries[oldest];
          await writeJson(file,entries);
        });
        json(res,{saved:true});
        return;
      }
      if (url.pathname === '/api/volume') {
        const { volume } = JSON.parse(await body(req,512));
        if (!Number.isFinite(volume) || volume < 0 || volume > 1) throw new Error('Volume inválido.');
        await updateLibrary(state => { state.volume = volume; });
        json(res,{ volume });
        return;
      }
      if (url.pathname === '/api/favorite') {
        const { type,id,selected,reference } = JSON.parse(await body(req,32768));
        if (!['pack','sample'].includes(type) || typeof id !== 'string' || typeof selected !== 'boolean') throw new Error('Favorito inválido.');
        const source = selected && (type === 'pack' ? await findPack(id,reference) : findSample(id,reference));
        if (selected && !source) throw new Error('Item indisponível para salvar.');
        const state = await updateLibrary(state => {
          state.favorites = state.favorites.filter(item => item.type !== type || item.id !== id);
          if (!selected) return;
          if (type === 'pack') state.favorites.unshift({type,id,pack:source});
          else {
            const {preview,locator,...sample} = source;
            state.favorites.unshift({type,id,sample,locator});
          }
        });
        json(res,state);
        return;
      }
      if (url.pathname === '/api/sidebar') {
        const { compact } = JSON.parse(await body(req,256));
        if (typeof compact !== 'boolean') throw new Error('Preferência de menu inválida.');
        const file = preferences;
        await withFile(file,async () => {
          const settings = await readSettings(file);
          await writeJson(file,{...settings,sidebarCompact:compact});
        });
        json(res,{compact});
        return;
      }
      if (url.pathname === '/api/settings') {
        const { folder: selected } = JSON.parse(await body(req,16384));
        json(res,{ folder:await setFolder(selected) });
        return;
      }
      if (url.pathname === '/api/recent-preview') {
        const {type,id,reference} = JSON.parse(await body(req,32768));
        if (!['pack','sample'].includes(type) || typeof id !== 'string') throw new Error('Prévia inválida.');
        const source = type === 'pack' ? await findPack(id,reference) : findSample(id,reference);
        if (!source?.preview) throw new Error('Prévia indisponível.');
        const {preview,locator,...sample} = source;
        const entry = type === 'pack' ? {type,id,pack:source} : {type,id,sample,locator};
        const state = await updateLibrary(library => {
          library.recentPreviews = [entry,...library.recentPreviews.filter(item => item.type !== type || item.id !== id)]
            .slice(0,recentPreviewLimit);
        });
        json(res,state.recentPreviews);
        return;
      }
      if (url.pathname === '/api/register-download') {
        const {id} = JSON.parse(await body(req,512));
        const entry = unregisteredDownloads.get(id);
        if (!entry) {
          const recorded = (await readLibrary()).history.find(item => item?.id === id);
          if (recorded) json(res,{entry:recorded});
          else res.writeHead(404).end();
          return;
        }
        await registerDownload(entry);
        unregisteredDownloads.delete(id);
        json(res,{entry});
        return;
      }
      if (url.pathname === '/api/save-preview' || url.pathname === '/api/prepare-drag-wav') {
        const forDrag = url.pathname === '/api/prepare-drag-wav';
        const id = url.searchParams.get('id');
        const sample = findSample(id,url.searchParams.get('reference'));
        if (!sample?.preview) throw new Error('Prévia indisponível para este sample.');
        const bytes = await body(req,64 * 1024 * 1024);
        if (bytes.length < 48 || bytes.toString('ascii',0,4) !== 'RIFF' ||
          bytes.readUInt32LE(4) !== bytes.length - 8 || bytes.toString('ascii',8,16) !== 'WAVEfmt ' ||
          bytes.readUInt32LE(16) !== 16 || bytes.readUInt16LE(20) !== 1 ||
          bytes.readUInt16LE(34) !== 24 || bytes.toString('ascii',36,40) !== 'data' ||
          bytes.readUInt32LE(40) + bytes.readUInt32LE(40) % 2 !== bytes.length - 44) {
          throw new Error('A prévia WAV está inválida.');
        }
        if (res.destroyed) return;
        if (forDrag) {
          await dragFiles.cacheDragWav(sample,bytes);
          json(res,{ready:true});
          return;
        }
        const pending = [...unregisteredDownloads.values()].find(entry => entry.sampleId === id);
        if (pending && (await fs.stat(pending.file).catch(() => null))?.isFile()) {
          json(res,{file:pending.file,pendingHistory:pending.id});
          return;
        }
        if (pending) unregisteredDownloads.delete(pending.id);
        const name = path.parse(sample.name).name + '.wav';
        const file = await saveAudio(sample.category,name,bytes);
        const entry = {id:randomUUID(),sampleId:sample.id,name:sample.name,category:sample.category,
          pack:sample.packName || sample.locator?.pack?.name, file, wavTiming:'preserve-loops', savedAt:new Date().toISOString()};
        dragFiles.rememberSavedPreview(sample.id,file);
        try { await registerDownload(entry); }
        catch (error) {
          console.error('Histórico de download:',error.message);
          remember(unregisteredDownloads,128,entry);
          json(res,{file,pendingHistory:entry.id});
          return;
        }
        json(res,{file,entry});
        return;
      }
    }
    if (req.method !== 'GET') { res.writeHead(405).end(); return; }
    if (url.pathname === '/api/waveform-peaks') {
      const key = url.searchParams.get('key');
      if (!key || !waveformCacheKey.test(key)) { res.writeHead(400).end(); return; }
      const entries = await readWaveformPeaks(waveformPeakFile());
      const peaks = entries[key];
      json(res,Array.isArray(peaks) && peaks.length === 384 &&
        peaks.every(value => Number.isFinite(value) && value >= 0 && value <= 1) ? peaks : null);
      return;
    }
    if (url.pathname === '/api/settings') {
      const file = preferences;
      const settings = await withFile(file,() => readSettings(file));
      json(res,{folder:settings.folder || defaultFolder,sidebarCompact:settings.sidebarCompact === true});
      return;
    }
    if (url.pathname === '/api/library') { json(res,await readLibrary()); return; }
    if (['/api/favorite-sample','/api/recent-sample'].includes(url.pathname)) {
      const id = url.searchParams.get('id');
      const state = await readLibrary();
      const entries = url.pathname === '/api/recent-sample' ? state.recentPreviews : state.favorites;
      const favorite = entries.find(item => item?.type === 'sample' && item.id === id);
      if (!favorite) { res.writeHead(404).end(); return; }
      const sample = findSample(id) || await refreshSample(favorite);
      if (!sample) throw new Error('O sample mudou de página no Splice. Procure pelo nome para encontrá-lo novamente.');
      const {preview,locator,...metadata} = sample;
      json(res,{...metadata,hasPreview:Boolean(preview),reference:itemReference('sample',sample)});
      return;
    }
    if (url.pathname === '/api/packs') {
      const page = Number(url.searchParams.get('page') || 1);
      if (!Number.isInteger(page) || page < 1 || page > (access.packs ? 1000 : 100)) { res.writeHead(400).end(); return; }
      const genre = url.searchParams.get('genre') || '';
      if (genre && !collections.has(genre)) { res.writeHead(400).end(); return; }
      const term = (url.searchParams.get('q') || '').trim().slice(0,120);
      const sort = url.searchParams.get('sort') === 'recency' ? 'recency' : '';
      const result = await load(page,genre,term,sort,url.searchParams.get('refresh') === '1');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(result));
      return;
    }
    if (url.pathname === '/api/search-samples') {
      const term = (url.searchParams.get('q') || '').trim().slice(0,120);
      const page = Number(url.searchParams.get('page') || 1);
      if (!term || !Number.isSafeInteger(page) || page < 1 || page > 500000) { res.writeHead(400).end(); return; }
      const sort = url.searchParams.get('sort') === 'recency' ? 'recency' : '';
      json(res, await searchSamples(term,page,sort,url.searchParams.get('probe') !== '0',sampleSearchFilters(url.searchParams)));
      return;
    }
    if (url.pathname === '/api/files') {
      const id = url.searchParams.get('id');
      const pack = await findPack(id,url.searchParams.get('reference'));
      const page = Number(url.searchParams.get('page') || 1);
      if (!pack || !Number.isSafeInteger(page) || page < 1 || page > 1000) { res.writeHead(404).end(); return; }
      if (res.destroyed) return;
      const files = await (url.searchParams.get('scope') === 'pack' ? indexPack(pack,res) : readPackPage(pack,page));
      if (!res.destroyed) json(res,files);
      return;
    }
    if (url.pathname === '/api/wave') {
      const sample = findSample(url.searchParams.get('id'),url.searchParams.get('reference'));
      if (!sample?.waveform) { res.writeHead(404).end(); return; }
      const waveform = await fetch(sample.waveform,{redirect:'error',signal:AbortSignal.timeout(8000)});
      if (!waveform.ok) { res.writeHead(404).end(); return; }
      const values = await waveform.json();
      if (!Array.isArray(values)) { res.writeHead(404).end(); return; }
      const bins = Math.min(384, values.length);
      json(res,Array.from({length:bins},(_, index) => {
        const start = Math.floor(index * values.length / bins);
        const end = Math.floor((index + 1) * values.length / bins);
        const segment = values.slice(start,end).map(value => Math.min(1,Math.abs(Number(value)) || 0));
        const peak = Math.max(...segment);
        const rms = Math.sqrt(segment.reduce((sum,value) => sum + value * value,0) / segment.length);
        return .72 * peak + .28 * rms;
      }));
      return;
    }
    if (url.pathname === '/api/pack-preview') {
      const id = url.searchParams.get('id');
      const pack = await findPack(id,url.searchParams.get('reference'));
      if (!packPreviewPattern.test(pack?.preview)) { res.writeHead(404).end(); return; }
      const abort = new AbortController();
      res.once('close',() => abort.abort());
      const signal = AbortSignal.any([abort.signal,AbortSignal.timeout(600000)]);
      const limit = 100 * 1024 * 1024;
      const chunkSize = 512 * 1024;
      const readRange = (start,end) => fetch(pack.preview,{
        redirect:'error',signal,headers:{Range:'bytes=' + start + '-' + end}
      });
      const upstream = await readRange(0,chunkSize - 1);
      const range = /^bytes 0-(\d+)\/(\d+)$/.exec(upstream.headers.get('content-range') || '');
      const size = upstream.status === 206 ? Number(range?.[2]) : Number(upstream.headers.get('content-length'));
      if (!upstream.ok || !upstream.body || !Number.isSafeInteger(size) || size < 1 || size > limit ||
          (upstream.status === 206 && Number(range[1]) !== Math.min(size,chunkSize) - 1)) {
        await upstream.body?.cancel();
        res.writeHead(502).end();
        return;
      }
      res.writeHead(200,{'Content-Type':upstream.headers.get('content-type') || 'audio/mpeg','Content-Length':size});
      async function* media() {
        if (upstream.status === 200) {
          yield* Readable.fromWeb(upstream.body);
          return;
        }
        yield* Readable.fromWeb(upstream.body);
        const workers = 8;
        for (let offset = chunkSize; offset < size; offset += workers * chunkSize) {
          const count = Math.min(workers,Math.ceil((size - offset) / chunkSize));
          const pieces = await Promise.all(Array.from({length:count},async (_,index) => {
            const start = offset + index * chunkSize;
            const end = Math.min(start + chunkSize,size) - 1;
            const response = await readRange(start,end);
            if (response.status !== 206 || response.headers.get('content-range') !== ('bytes ' + start + '-' + end + '/' + size)) {
              await response.body?.cancel();
              throw new Error('O servidor de áudio não entregou o trecho solicitado.');
            }
            const bytes = Buffer.from(await response.arrayBuffer());
            if (bytes.length !== end - start + 1) throw new Error('Trecho de áudio incompleto.');
            return bytes;
          }));
          yield* pieces;
        }
      }
      await pipeline(media(),res);
      return;
    }
    if (url.pathname === '/api/preview') {
      const sample = findSample(url.searchParams.get('id'),url.searchParams.get('reference'));
      const bytes = await getSamplePreview(sample);
      const headers = {'Content-Type':'audio/mpeg','Cache-Control':'no-store','Accept-Ranges':'bytes'};
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      if (range) {
        const start = Number(range[1]);
        const end = Math.min(range[2] ? Number(range[2]) : bytes.length - 1, bytes.length - 1);
        if (start > end) {
          res.writeHead(416, {'Content-Range':'bytes */' + bytes.length}).end();
          return;
        }
        headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + bytes.length;
        headers['Content-Length'] = end - start + 1;
        res.writeHead(206, headers).end(bytes.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, {...headers,'Content-Length':bytes.length}).end(bytes);
      return;
    }
    if (!Object.hasOwn(types,url.pathname)) { res.writeHead(404).end(); return; }
    const [file, mime] = types[url.pathname];
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: https://splice-res.cloudinary.com; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    res.writeHead(200,{ 'Content-Type':mime.startsWith('text/') ? mime + '; charset=utf-8' : mime }).end(await fs.readFile(path.join(__dirname,file)));
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) { res.destroy(); return; }
    if (error.code === 'PREVIEW_TIMEOUT') {
      res.writeHead(504,{'Content-Type':'application/json; charset=utf-8'})
        .end(JSON.stringify({error:error.message,code:error.code}));
      return;
    }
    res.writeHead(502,{ 'Content-Type':'application/json; charset=utf-8' }).end(JSON.stringify({error:error.message}));
  }
});

function startServer({catalogFetch,settingsPath,dragDirectory} = {}) {
  signedInFetch = catalogFetch;
  preferences = settingsPath || preferences;
  collectionFile = path.join(path.dirname(preferences),path.basename(preferences,'.json') + '-library.json');
  dragFiles = previewDragFiles(dragDirectory);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      local = 'http://127.0.0.1:' + server.address().port;
      resolve({ url: local, refreshSpliceAccess, historyFile, folder, setFolder, ...dragFiles, close: () => server.close() });
    });
  });
}

module.exports = { startServer };
