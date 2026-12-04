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
    if (!audioCtx) audioCtx = new root.OfflineAudioContext(1, 1, 12000);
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
    const block = Math.max(1, Math.floor(len / bars));
    const step = Math.max(1, Math.floor(block / 400));
    const peaks = new Array(bars).fill(0);

    for (let c = 0; c < audio.numberOfChannels; c++) {
      const data = audio.getChannelData(c);
      for (let i = 0; i < bars; i++) {
        const start = i * block;
        const end = Math.min(len, start + block);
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

  async function getPeaks(url, bars, cacheKey = url, loadBytes) {
    bars = bars || DEFAULT_BARS;
    const key = cacheKey + '|' + bars;
    if (memory.has(key)) return memory.get(key);
    if (memory.size >= 160) memory.delete(memory.keys().next().value);

    const isSample = key.startsWith('sample:');
    const promise = (async () => {
      const cached = peakCache
        ? (isSample ? await peakCache.read(key).catch(() => null) : null)
        : readCache(key);
      if (cached?.length === bars) return cached;
      const peaks = await schedule(async () => {
        const buffer = await (loadBytes ? loadBytes() : fetchAudio(url));
        return computePeaks(await getCtx().decodeAudioData(buffer), bars).map(p => Math.round(p * 100) / 100);
      });
      if (peakCache) {
        if (isSample) peakCache.write(key,peaks).catch(() => {});
      } else writeCache(key,peaks);
      return peaks;
    })();

    memory.set(key, promise);
    try {
      const peaks = await promise;
      if (memory.get(key) === promise) memory.set(key, peaks);
      return peaks;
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
        path.roundRect(i * pitch,(h - height) / 2,barWidth,height,barWidth / 2);
      }
      cached = {key:shapeKey,peaks,path};
      shapes.set(canvas,cached);
    }
    g.fillStyle = o.idle;
    g.fill(cached.path);
    if (progress > 0) {
      g.save();
      g.beginPath();
      g.rect(0,0,w * progress,h);
      g.clip();
      g.clearRect(0,0,w,h);
      g.fillStyle = typeof o.played === 'function' ? o.played() : o.played;
      g.fill(cached.path);
      g.restore();
    }
  }

  function create(canvas, url, opts) {
    opts = opts || {};
    const bars = opts.bars || DEFAULT_BARS;
    let peaks = new Array(bars).fill(0.08);
    let progress = 0;
    let loaded = false;
    let disposed = false;
    let visibility;
    let resize;

    const redraw = () => {
      if (!disposed) draw(canvas, peaks, progress, opts);
    };

    async function load() {
      if (loaded || disposed) return;
      loaded = true;
      try {
        peaks = await getPeaks(url,bars,opts.cacheKey,opts.loadBytes);
      } catch (e) {
        console.warn('Waveform: não foi possível ler o áudio', e);
      }
      redraw();
    }

    if ('IntersectionObserver' in root) {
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
      if (r.width) opts.onSeek(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)));
    };
    if (opts.onSeek) {
      canvas.style.cursor = 'pointer';
      canvas.addEventListener('click', seek);
    }

    redraw();

    return {
      setProgress(p) {
        const next = Math.min(1, Math.max(0, p || 0));
        if (next === progress) return;
        progress = next;
        redraw();
      },
      redraw,
      destroy() {
        disposed = true;
        visibility?.disconnect();
        resize?.disconnect();
        canvas.removeEventListener('click', seek);
      },
    };
  }

  const api = { create, getPeaks, setFetcher, setCache, draw };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.RealWaveform = api;
})(typeof window !== 'undefined' ? window : globalThis);
