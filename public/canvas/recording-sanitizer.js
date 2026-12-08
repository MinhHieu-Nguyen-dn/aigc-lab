'use strict';
/* Normalizes a recorded run (run.json) before it is replayed. A recording is an untrusted artifact:
   it can be seeded from a shared demo pack or written by any local process, so every field that
   reaches the DOM is rebuilt here to the same shape the live pipeline produces — numeric ids and
   durations, an allowlist of reference ids and joins, hex-only palette entries, data: image URLs
   only for photos, and run-relative media paths. Anything unrecognized is dropped. The renderers
   additionally escape every interpolation; this is the normalization layer behind that escaping.
   Loaded as a classic script before app.js/deck.js; exposed as globalThis.wcSanitizeRecording. */
(function () {
  const RUN_ID = /^run-\d{8}-\d{6}$/;
  const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(png|jpe?g|webp|mp4)$/i;
  const LOCAL_PATH = /^\/output\/run-\d{8}-\d{6}\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(png|jpe?g|webp|mp4)$/i;
  const DATA_IMAGE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
  const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
  const HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/;
  const ASSET_ID = /^A\d{1,2}$/;
  const KINDS = ['product', 'character', 'scene', 'prop'];
  const NODE_STATUS = ['idle', 'running', 'done', 'error', 'skipped'];
  const TASK_STATUS = ['idle', 'queued', 'pass', 'SUBMITTING', 'UPLOADING', 'SPLITTING', 'PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'done', 'error'];
  const RATIOS = ['9:16', '16:9', '1:1'];
  const RESOLUTIONS = ['480P', '720P', '1080P'];
  const TRANSITIONS = ['none', 'fade', 'dissolve', 'fadeblack', 'fadewhite', 'smoothleft', 'circleopen'];
  const SIZES = ['1024*1024', '864*1536', '1536*864'];
  const NODES = ['concept', 'assets', 'story', 'video', 'edit', 'final'];

  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const arr = (v) => (Array.isArray(v) ? v : []);
  const str = (v, max = 2000) => (typeof v === 'string' ? v.slice(0, max) : '');
  const num = (v, min, max, fallback) => {
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
    return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
  };
  const int = (v, min, max, fallback) => Math.round(num(v, min, max, fallback));
  const bool = (v) => v === true;
  const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
  const ts = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
  const model = (v) => (typeof v === 'string' && MODEL_ID.test(v) ? v : '');
  const fileName = (v) => (typeof v === 'string' && FILE_NAME.test(v) && !v.includes('..') ? v : null);
  const localPath = (v) => (typeof v === 'string' && LOCAL_PATH.test(v) && !v.includes('..') ? v : null);
  const remoteUrl = (v) => (typeof v === 'string' && /^https:\/\//.test(v) && v.length <= 4096 ? v : null);
  const dataImage = (v) => (typeof v === 'string' && v.length <= 4_000_000 && DATA_IMAGE.test(v) ? v : null);
  const mediaUrl = (v) => localPath(v) || remoteUrl(v) || dataImage(v);
  const ossUrl = (v) => (typeof v === 'string' && /^oss:\/\/[A-Za-z0-9._/-]{1,300}$/.test(v) ? v : null);
  const hexList = (v, max) => arr(v).filter((p) => typeof p === 'string' && HEX_COLOR.test(p)).slice(0, max);
  const stringMap = (v) => {
    const out = {};
    if (!isObj(v)) return out;
    for (const [k, val] of Object.entries(v).slice(0, 12)) out[str(k, 40)] = str(val, 120);
    return out;
  };
  const usage = (v) => {
    if (!isObj(v)) return null;
    const out = {};
    for (const k of ['prompt_tokens', 'completion_tokens', 'input_tokens', 'output_tokens', 'output_video_duration', 'duration', 'image_count']) {
      if (typeof v[k] === 'number' && Number.isFinite(v[k])) out[k] = v[k];
    }
    return Object.keys(out).length ? out : null;
  };
  const prompt = (v) => (isObj(v) ? { system: str(v.system, 20000), user: str(v.user, 20000), images: int(v.images, 0, 3, 0) } : null);

  // One generated media task (video take/shot, edit unit): ids and times numeric, media paths safe.
  function mediaTask(v, idFallback) {
    if (!isObj(v)) return null;
    return {
      id: int(v.id, 0, 999, idFallback),
      status: oneOf(v.status, TASK_STATUS, 'idle'),
      model: model(v.model),
      prompt: str(v.prompt, 8000),
      actualPrompt: str(v.actualPrompt, 8000),
      taskId: str(v.taskId, 100),
      map: stringMap(v.map),
      local: localPath(v.local),
      remoteUrl: remoteUrl(v.remoteUrl),
      url: mediaUrl(v.url),
      dur: num(v.dur, 0, 3600, 0),
      duration: num(v.duration, 0, 3600, 0),
      start: num(v.start, 0, 3600, 0),
      usage: usage(v.usage),
      startedAt: ts(v.startedAt),
      finishedAt: ts(v.finishedAt),
      error: str(v.error, 500),
    };
  }

  function conceptData(v) {
    if (!isObj(v)) return null;
    return {
      title: str(v.title, 300), logline: str(v.logline, 600), target: str(v.target, 300),
      mood: str(v.mood, 300), music: str(v.music, 600), product_description: str(v.product_description, 2000),
      palette: hexList(v.palette, 8),
      assets: arr(v.assets).slice(0, 5).map((a, i) => ({
        id: `A${i + 1}`,
        name: str(isObj(a) ? a.name : '', 200) || `A${i + 1}`,
        kind: oneOf(isObj(a) ? a.kind : null, KINDS, 'prop'),
        use_product_photo: bool(isObj(a) && a.use_product_photo),
        prompt: str(isObj(a) ? a.prompt : '', 4000),
      })),
    };
  }

  function storyData(v, assetIds) {
    if (!isObj(v)) return null;
    const allowed = new Set(assetIds);
    return {
      shots: arr(v.shots).slice(0, 6).map((s, i) => {
        const o = isObj(s) ? s : {};
        const refs = [...new Set(arr(o.refs).filter((r) => typeof r === 'string' && (allowed.size ? allowed.has(r) : ASSET_ID.test(r))))].slice(0, 4);
        return {
          id: i + 1, title: str(o.title, 300) || `Shot ${i + 1}`, duration: num(o.duration, 0.05, 600, 6),
          refs, prompt: str(o.prompt, 8000), camera: str(o.camera, 1000), sound: str(o.sound, 1000), edit: str(o.edit, 2000),
        };
      }),
      music: str(v.music, 1000), global_edit: str(v.global_edit, 2000), cta: str(v.cta, 300),
    };
  }

  function nodeBase(v) {
    const o = isObj(v) ? v : {};
    return { status: oneOf(o.status, NODE_STATUS, 'idle'), startedAt: ts(o.startedAt), finishedAt: ts(o.finishedAt), error: str(o.error, 500) };
  }

  // Call-log req/res payloads are display-only (the API drawer). Keep the live logging shape —
  // long data: URLs shortened — and cap each payload so a seeded recording cannot push multi-MB
  // strings through JSON.stringify + highlighting on the main thread. Oversized payloads become
  // a truncated preview string; the marker fits inside the cap so re-sanitizing is a no-op.
  const CALL_PAYLOAD_MAX = 20000;
  const CALL_TRUNCATED = '… [payload truncated]';
  function callPayload(v) {
    if (v == null) return null;
    if (typeof v === 'string') return v.length <= CALL_PAYLOAD_MAX ? v : v.slice(0, CALL_PAYLOAD_MAX - CALL_TRUNCATED.length) + CALL_TRUNCATED;
    let text;
    try {
      text = JSON.stringify(v, (k, val) => (typeof val === 'string' && val.startsWith('data:') && val.length > 200 ? `${val.slice(0, 32)}… (${val.length} base64 chars)` : val));
    } catch { return null; }
    if (typeof text !== 'string') return null;
    if (text.length <= CALL_PAYLOAD_MAX) return JSON.parse(text);
    return text.slice(0, CALL_PAYLOAD_MAX - CALL_TRUNCATED.length) + CALL_TRUNCATED;
  }

  function calls(v) {
    const out = {};
    for (const node of NODES) {
      out[node] = arr(isObj(v) ? v[node] : null).slice(0, 40).map((c, i) => {
        const o = isObj(c) ? c : {};
        return {
          id: typeof o.id === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(o.id) ? o.id : `c${i}`,
          at: ts(o.at) || 0,
          method: oneOf(o.method, ['GET', 'POST'], 'GET'),
          path: str(o.path, 300),
          label: str(o.label, 200),
          req: callPayload(o.req),
          res: callPayload(o.res),
          status: typeof o.status === 'number' && Number.isFinite(o.status) ? o.status : str(o.status, 20) || null,
          ms: typeof o.ms === 'number' && Number.isFinite(o.ms) ? o.ms : null,
          polls: int(o.polls, 0, 10000, 0),
        };
      });
    }
    return out;
  }

  function prices(v) {
    const out = {};
    if (!isObj(v)) return out;
    for (const [m, p] of Object.entries(v).slice(0, 60)) {
      if (!MODEL_ID.test(m) || !isObj(p)) continue;
      const row = {};
      for (const k of ['in', 'out', 'img', 'v480', 'v720', 'v1080']) {
        if (typeof p[k] === 'number' && Number.isFinite(p[k])) row[k] = p[k];
      }
      if (Object.keys(row).length) out[m] = row;
    }
    return out;
  }

  function sanitizeRecording(rec) {
    if (!isObj(rec)) return null;
    const briefIn = isObj(rec.brief) ? rec.brief : {};
    const conceptIn = isObj(rec.concept) ? rec.concept : {};
    const assetsIn = isObj(rec.assets) ? rec.assets : {};
    const storyIn = isObj(rec.story) ? rec.story : {};
    const videoIn = isObj(rec.video) ? rec.video : {};
    const editIn = isObj(rec.edit) ? rec.edit : {};
    const finalIn = isObj(rec.final) ? rec.final : {};

    const brief = {
      images: arr(briefIn.images).slice(0, 3).map((im) => ({ dataUrl: dataImage(isObj(im) ? im.dataUrl : null), name: str(isObj(im) ? im.name : '', 200) })).filter((im) => im.dataUrl),
      product: str(briefIn.product, 300), direction: str(briefIn.direction, 4000),
      ratio: oneOf(briefIn.ratio, RATIOS, '9:16'),
      shots: int(briefIn.shots, 1, 12, 5), shotDur: num(briefIn.shotDur, 1, 60, 6),
    };

    const conceptDataOut = conceptData(conceptIn.data);
    const assetItems = arr(assetsIn.items).slice(0, 5).map((it, i) => {
      const o = isObj(it) ? it : {};
      return {
        id: typeof o.id === 'string' && ASSET_ID.test(o.id) ? o.id : `A${i + 1}`,
        name: str(o.name, 200) || `A${i + 1}`, kind: oneOf(o.kind, KINDS, 'prop'),
        useProduct: bool(o.useProduct), prompt: str(o.prompt, 4000),
        status: oneOf(o.status, TASK_STATUS, 'idle'), model: model(o.model),
        url: mediaUrl(o.url), local: localPath(o.local),
        startedAt: ts(o.startedAt), finishedAt: ts(o.finishedAt), error: str(o.error, 500),
      };
    });
    const assetIds = assetItems.map((a) => a.id);
    const storyDataOut = storyData(storyIn.data, assetIds);

    const videoRan = isObj(videoIn.ran) ? { mode: oneOf(videoIn.ran.mode, ['single', 'shots'], 'single'), model: model(videoIn.ran.model), res: oneOf(videoIn.ran.res, RESOLUTIONS, '720P') } : null;
    const editUnits = arr(editIn.units).slice(0, 60).map((u, i) => {
      const base = mediaTask(u, i) || {};
      const o = isObj(u) ? u : {};
      return {
        ...base,
        key: str(o.key, 80), src: oneOf(o.src, ['take', 'shot'], 'shot'),
        shot: int(o.shot, 0, 59, 0), shots: arr(o.shots).slice(0, 12).map((n) => int(n, 1, 60, 1)),
        idx: int(o.idx, 0, 999, i), whole: bool(o.whole), enabled: bool(o.enabled),
        instruction: str(o.instruction, 2000), seg: fileName(o.seg), segVer: ts(o.segVer),
        ossUrl: ossUrl(o.ossUrl), ossFile: fileName(o.ossFile), ossAt: ts(o.ossAt), audioOrig: bool(o.audioOrig),
      };
    });
    const finalResult = isObj(finalIn.result) && localPath(finalIn.result.path) ? {
      path: localPath(finalIn.result.path), file: fileName(finalIn.result.file) || '',
      duration: num(finalIn.result.duration, 0, 3600, 0), width: int(finalIn.result.width, 0, 16384, 0),
      height: int(finalIn.result.height, 0, 16384, 0), bytes: num(finalIn.result.bytes, 0, 1e12, 0),
    } : null;

    return {
      v: 2,
      runId: typeof rec.runId === 'string' && RUN_ID.test(rec.runId) ? rec.runId : '',
      brief,
      concept: { ...nodeBase(conceptIn), model: model(conceptIn.model), temperature: num(conceptIn.temperature, 0, 2, 0.8), raw: str(conceptIn.raw, 200000), data: conceptDataOut, prompt: prompt(conceptIn.prompt), usage: usage(conceptIn.usage) },
      assets: { ...nodeBase(assetsIn), editModel: model(assetsIn.editModel), genModel: model(assetsIn.genModel), size: oneOf(assetsIn.size, SIZES, '1024*1024'), promptExtend: bool(assetsIn.promptExtend), items: assetItems },
      story: { ...nodeBase(storyIn), model: model(storyIn.model), temperature: num(storyIn.temperature, 0, 2, 0.7), raw: str(storyIn.raw, 200000), data: storyDataOut, prompt: prompt(storyIn.prompt), usage: usage(storyIn.usage) },
      video: {
        ...nodeBase(videoIn), model: model(videoIn.model), mode: oneOf(videoIn.mode, ['single', 'shots'], 'single'),
        resolution: oneOf(videoIn.resolution, RESOLUTIONS, '720P'), audio: bool(videoIn.audio), promptExtend: bool(videoIn.promptExtend),
        includeProduct: bool(videoIn.includeProduct), seed: str(videoIn.seed, 20), ran: videoRan,
        take: mediaTask(videoIn.take, 0), shots: arr(videoIn.shots).slice(0, 6).map((s, i) => mediaTask(s, i + 1)).filter(Boolean),
      },
      edit: {
        ...nodeBase(editIn), enabled: bool(editIn.enabled), model: model(editIn.model), resolution: oneOf(editIn.resolution, RESOLUTIONS, '720P'),
        audio: oneOf(editIn.audio, ['origin', 'auto'], 'origin'), promptExtend: bool(editIn.promptExtend),
        shotCfg: arr(editIn.shotCfg).slice(0, 6).map((c) => ({ enabled: bool(isObj(c) && c.enabled), instruction: str(isObj(c) ? c.instruction : '', 2000) })),
        global: { enabled: bool(isObj(editIn.global) && editIn.global.enabled), instruction: str(isObj(editIn.global) ? editIn.global.instruction : '', 2000) },
        units: editUnits,
      },
      final: {
        ...nodeBase(finalIn), transition: oneOf(finalIn.transition, TRANSITIONS, 'fade'), fade: num(finalIn.fade, 0.1, 3, 0.5),
        result: finalResult,
        clips: arr(finalIn.clips).slice(0, 60).map((c) => ({ label: str(isObj(c) ? c.label : '', 200), file: fileName(isObj(c) ? c.file : null) || '', audioFile: fileName(isObj(c) ? c.audioFile : null), edited: bool(isObj(c) && c.edited), dur: num(isObj(c) ? c.dur : 0, 0, 3600, 0) })),
        joins: arr(finalIn.joins).slice(0, 59).map((j) => oneOf(j, ['cut', 'fade'], 'cut')),
      },
      calls: calls(rec.calls),
      prices: prices(rec.prices),
    };
  }

  globalThis.wcSanitizeRecording = sanitizeRecording;
})();
