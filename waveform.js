/*
  waveform.js — waveform real, calculada do áudio da prévia.
  Serve para WavsResolver e Better Splice (só muda a cor).

  Uso básico:
    const wf = RealWaveform.create(canvas, urlDoAudio, {
      played: '#7F77DD',   // cor da parte já tocada
      idle:   '#888780',   // cor da parte que falta
      onSeek: (p) => audio.currentTime = p * audio.duration   // opcional
    });
    wf.setProgress(0.35);  // 0 a 1, chame enquanto o áudio toca
*/
(function (root) {
  const DEFAULT_BARS = 150;
  const MAX_PARALLEL = 3;
  const CACHE_PREFIX = 'wf1:';

  const memory = new Map();
  const shapes = new WeakMap();
  const queue = [];
  let running = 0;
  let audioCtx = null;
  let peakCache;

  let fetchAudio = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.arrayBuffer();
  };

  function setFetcher(fn) {
    fetchAudio = fn;
  }

  function setCache(cache) {
    peakCache = cache;
  }

  function getCtx() {
    if (!audioCtx) audioCtx = new root.OfflineAudioContext(1, 1, 44100);
    return audioCtx;
  }

  function schedule(task) {
    return new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject });
      next();
    });
  }

  function next() {
    while (running < MAX_PARALLEL && queue.length) {
      const job = queue.shift();
      running++;
      job.task().then(job.resolve, job.reject).finally(() => {
        running--;
        next();
      });
    }
  }

  function readCache(key) {
    try {
      const raw = root.localStorage.getItem(CACHE_PREFIX + key);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function writeCache(key, peaks) {
    try {
      root.localStorage.setItem(
        CACHE_PREFIX + key,
        JSON.stringify(peaks.map((p) => Math.round(p * 100) / 100))
      );
    } catch (e) {}
  }

  function computePeaks(audio, bars) {
    const len = audio.length;
    const peaks = new Array(bars).fill(0);

    for (let c = 0; c < audio.numberOfChannels; c++) {
      const data = audio.getChannelData(c);
      for (let i = 0; i < bars; i++) {
        const start = Math.floor(i * len / bars);
        const end = Math.min(len,Math.max(start + 1,Math.floor((i + 1) * len / bars)));
        const step = Math.max(1,Math.floor((end - start) / 400));
        let max = 0;
        for (let j = start; j < end; j += step) {
          const v = Math.abs(data[j]);
          if (v > max) max = v;
        }
        if (max > peaks[i]) peaks[i] = max;
      }
    }

    const top = Math.max(...peaks) || 1;
    return peaks.map((p) => Math.pow(p / top, 0.75));
  }

  async function decodePeaks(bytes,bars) {
    return computePeaks(await getCtx().decodeAudioData(bytes),bars).map(p => Math.round(p * 100) / 100);
  }

  async function decodePreview(bytes,bars) {
    const audio = await getCtx().decodeAudioData(bytes);
    const peaks = computePeaks(audio,bars).map(p => Math.round(p * 100) / 100);
    return {file:encodeWav(audio),peaks};
  }

  async function exportAlignedWav(bytes,{trimStart = true} = {}) {
    const audio = await getCtx().decodeAudioData(bytes);
    if (!trimStart) return encodeWav(audio,0,3);
    const channels = Array.from({length:audio.numberOfChannels},(_,index) => audio.getChannelData(index));
    const limit = Math.min(audio.length,Math.ceil(audio.sampleRate * .1));
    const amplitude = index => channels.reduce((peak,channel) => Math.max(peak,Math.abs(channel[index])),0);
    let peak = 0;
    for (let i = 0; i < limit; i++) peak = Math.max(peak,amplitude(i));
    let start = 0;
    if (peak > 0.0001) {
      const threshold = Math.min(10 ** (-45 / 20),peak * .05);
      let attack = 0;
      while (attack < limit && amplitude(attack) < threshold) attack++;
      start = Math.max(0,attack - Math.round(audio.sampleRate / 1000));
    }
    return encodeWav(audio,start,3);
  }

  function encodeWav(audio,start = 0,bytesPerSample = 2) {
    const channels = Array.from({length:audio.numberOfChannels},(_,index) => audio.getChannelData(index));
    const frameSize = channels.length * bytesPerSample;
    const dataSize = (audio.length - start) * frameSize;
    const padding = dataSize % 2;
    const wav = new ArrayBuffer(44 + dataSize + padding);
    const view = new DataView(wav);
    view.setUint32(0,0x52494646); // RIFF
    view.setUint32(4,36 + dataSize + padding,true);
    view.setUint32(8,0x57415645); // WAVE
    view.setUint32(12,0x666d7420); // fmt
    view.setUint32(16,16,true);
    view.setUint16(20,1,true);
    view.setUint16(22,channels.length,true);
    view.setUint32(24,audio.sampleRate,true);
    view.setUint32(28,audio.sampleRate * frameSize,true);
    view.setUint16(32,frameSize,true);
    view.setUint16(34,bytesPerSample * 8,true);
    view.setUint32(36,0x64617461); // data
    view.setUint32(40,dataSize,true);
    let offset = 44;
    const scale = 2 ** (bytesPerSample * 8 - 1);
    for (let i = start; i < audio.length; i++) {
      for (const channel of channels) {
        const value = Math.max(-1,Math.min(1,channel[i]));
        const sample = Math.round(value * (value < 0 ? scale : scale - 1));
        view.setInt16(offset,sample,true);
        if (bytesPerSample === 3) view.setUint8(offset + 2,sample >> 16);
        offset += bytesPerSample;
      }
    }
    return new Blob([wav],{type:'audio/wav'});
  }

  function cachePeaks(cacheKey,bars,peaks) {
    const key = cacheKey + '|' + bars;
    if (!memory.has(key) && memory.size >= 160) memory.delete(memory.keys().next().value);
    memory.set(key,peaks);
    if (peakCache && key.startsWith('sample-v3:')) peakCache.write(key,peaks).catch(() => {});
  }

  async function getPeaks(url, bars, cacheKey = url, loadBytes) {
    bars = bars || DEFAULT_BARS;
    const key = cacheKey + '|' + bars;
    if (memory.has(key)) return memory.get(key);
    if (memory.size >= 160) memory.delete(memory.keys().next().value);

    const isSample = key.startsWith('sample-v3:');
    const promise = (async () => {
      const cached = peakCache
        ? (isSample ? await peakCache.read(key).catch(() => null) : null)
        : readCache(key);
      if (cached?.length === bars) return cached;
      const peaks = await schedule(async () => {
        const buffer = await (loadBytes ? loadBytes() : fetchAudio(url));
        return decodePeaks(buffer,bars);
      });
      if (memory.get(key) === promise) {
        if (peakCache) {
          if (isSample) peakCache.write(key,peaks).catch(() => {});
        } else writeCache(key,peaks);
      }
      return peaks;
    })();

    memory.set(key, promise);
    try {
      const peaks = await promise;
      if (memory.get(key) === promise) memory.set(key, peaks);
      return memory.get(key) || peaks;
    } catch (err) {
      if (memory.get(key) === promise) memory.delete(key);
      throw err;
    }
  }

  function draw(canvas, peaks, progress, opts) {
    const o = Object.assign(
      { played: '#ffffff', idle: 'rgba(255,255,255,0.35)', barWidth: 3, gap: 2, minHeight: 2 },
      opts
    );
    const dpr = root.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) return;

    const width = Math.round(w * dpr);
    const height = Math.round(h * dpr);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const shapeKey = [w,h,o.barWidth,o.gap,o.minHeight].join(':');
    let cached = shapes.get(canvas);
    if (!cached || cached.key !== shapeKey || cached.peaks !== peaks) {
      const path = new Path2D();
      const count = Math.max(1,Math.floor((w + o.gap) / (o.barWidth + o.gap)));
      const pitch = w / count;
      const barWidth = Math.min(pitch,o.barWidth);
      for (let i = 0; i < count; i++) {
        const from = Math.floor(i * peaks.length / count);
        const to = Math.max(from + 1,Math.floor((i + 1) * peaks.length / count));
        let value = 0;
        for (let j = from; j < to && j < peaks.length; j++) value = Math.max(value,peaks[j]);
        const height = Math.max(o.minHeight,value * h * .92);
        path.roundRect(i * pitch + (pitch - barWidth) / 2,(h - height) / 2,barWidth,height,barWidth / 2);
      }
      cached = {key:shapeKey,peaks,path};
      shapes.set(canvas,cached);
    }
    g.fillStyle = o.idle;
    g.fill(cached.path);
    if (progress > 0) {
      const color = typeof o.played === 'function' ? o.played() : o.played;
      g.save();
      g.beginPath();
      g.rect(0,0,w * progress,h);
      g.clip();
      g.clearRect(0,0,w,h);
      g.fillStyle = color;
      g.fill(cached.path);
      g.restore();
      if (progress < 1 && o.cursor) {
        g.fillStyle = color;
        g.fillRect(w * progress - .5,2,1,Math.max(0,h - 4));
      }
    }
  }

  function create(canvas, url, opts) {
    opts = opts || {};
    const bars = opts.bars || DEFAULT_BARS;
    let peaks = opts.peaks || new Array(bars).fill(0.08);
    let visiblePeaks;
    let start;
    let end;
    let progress = 0;
    let loaded = Boolean(opts.peaks);
    let replaced = loaded;
    let disposed = false;
    let visibility;
    let resize;

    function framePeaks() {
      visiblePeaks = peaks;
      start = 0;
      end = 1;
      if (!opts.focusAttack || peaks.length < 2) return;
      const peak = Math.max(...peaks);
      if (!peak) return;
      const attack = peaks.findIndex(value => value >= peak * .06);
      const tail = peaks.findLastIndex(value => value >= peak * .025);
      const first = Math.max(0,attack - Math.ceil(peaks.length * .015));
      const last = Math.min(peaks.length,tail + 1 + Math.ceil(peaks.length * .03));
      if (!first && last === peaks.length) return;
      visiblePeaks = peaks.slice(first,last);
      start = first / peaks.length;
      end = last / peaks.length;
    }

    const clamp = value => Math.min(1,Math.max(0,value));
    const toAudioProgress = position => start + clamp(position) * (end - start);
    const redraw = () => {
      if (!disposed) draw(canvas,visiblePeaks,clamp((progress - start) / (end - start)),opts);
    };

    framePeaks();
    async function load() {
      if (loaded || disposed) return;
      loaded = true;
      try {
        const result = await getPeaks(url,bars,opts.cacheKey,opts.loadBytes);
        if (!replaced && !disposed) {
          peaks = result;
          framePeaks();
        }
      } catch (e) {
        console.warn('Waveform: não foi possível ler o áudio', e);
      }
      redraw();
    }

    if (!loaded && 'IntersectionObserver' in root) {
      visibility = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          visibility.disconnect();
          load();
        }
      });
      visibility.observe(canvas);
    } else {
      load();
    }

    if ('ResizeObserver' in root) {
      resize = new ResizeObserver(redraw);
      resize.observe(canvas);
    }

    const seek = (e) => {
      const r = canvas.getBoundingClientRect();
      if (r.width) opts.onSeek(toAudioProgress((e.clientX - r.left) / r.width));
    };
    if (opts.onSeek) {
      canvas.style.cursor = 'pointer';
      canvas.addEventListener('click', seek);
    }

    redraw();

    return {
      setProgress(p) {
        const next = clamp(p || 0);
        if (next === progress) return;
        progress = next;
        redraw();
      },
      redraw,
      toAudioProgress,
      setPeaks(next) {
        if (disposed || next === peaks) return;
        loaded = replaced = true;
        visibility?.disconnect();
        peaks = next;
        framePeaks();
        redraw();
      },
      destroy() {
        disposed = true;
        visibility?.disconnect();
        resize?.disconnect();
        canvas.removeEventListener('click', seek);
      },
    };
  }

  const api = { create,getPeaks,decodePeaks,decodePreview,exportAlignedWav,cachePeaks,setFetcher,setCache,draw };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.RealWaveform = api;
})(typeof window !== 'undefined' ? window : globalThis);
