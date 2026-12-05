const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const util = require('util');
const { getDatasetDir, sanitizeDeviceId } = require('../utils/helpers');

const execFileAsync = util.promisify(execFile);

// Solo archivos .mp4 para mantener correspondencia exacta de contenedor, extension y MIME type
const VIDEO_EXT_REGEX = /\.mp4$/i;
const TEMP_SUFFIX = '.opt.tmp.mp4';

// Configuracion de umbrales y aislamiento estricto de recursos
const MIN_SIZE_BYTES = Number(process.env.COMPRESS_MIN_SIZE_MB || 15) * 1024 * 1024; // 15 MB
const MIN_BITRATE_BPS = Number(process.env.COMPRESS_MIN_BITRATE_BPS || 2500000); // 2.5 Mbps
const MIN_FREE_DISK_BYTES = Number(process.env.COMPRESS_MIN_FREE_DISK_GB || 5) * 1024 * 1024 * 1024; // 5 GB
const MIN_SAVINGS_RATIO = 0.15; // Reemplazar solo si ahorra al menos 15%
const MAX_CONCURRENT_COMPRESSIONS = 1;
const COOL_DOWN_MS = 2000;

// Estado en memoria de la cola FIFO
const pendingQueue = [];
const queuedKeys = new Set();
let activeJob = null;
let isProcessing = false;
const recentCompleted = [];
const MAX_RECENT_HISTORY = 20;

function isVideoFilename(filename) {
  if (!filename) return false;
  if (filename.endsWith(TEMP_SUFFIX)) return false;
  return VIDEO_EXT_REGEX.test(filename);
}

function getCompressionStatePath(safeDeviceId) {
  return path.join(getDatasetDir(), 'devices', safeDeviceId, 'compression_state.json');
}

function readCompressionState(safeDeviceId) {
  const filePath = getCompressionStatePath(safeDeviceId);
  if (!fs.existsSync(filePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.warn(`[COMPRESSOR] Error leyendo estado para ${safeDeviceId}: ${err.message}`);
    return {};
  }
}

function saveCompressionState(safeDeviceId, stateObj) {
  const filePath = getCompressionStatePath(safeDeviceId);
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(stateObj, null, 2), 'utf8');
  } catch (err) {
    console.error(`[COMPRESSOR] Error guardando estado para ${safeDeviceId}: ${err.message}`);
  }
}

function getFreeDiskBytes(dirPath) {
  try {
    const target = fs.existsSync(dirPath) ? dirPath : getDatasetDir();
    if (typeof fs.statfsSync === 'function') {
      const stats = fs.statfsSync(target);
      return Number(stats.bavail) * Number(stats.bsize);
    }
  } catch (err) {
    console.warn(`[COMPRESSOR] No se pudo consultar espacio libre: ${err.message}`);
  }
  return null;
}

/**
 * Inspecciona metadatos tecnicos de un video usando ffprobe
 */
async function probeVideo(filePath) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      filePath
    ], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 });

    const data = JSON.parse(stdout || '{}');
    const streams = Array.isArray(data.streams) ? data.streams : [];
    const videoStream = streams.find(s => s.codec_type === 'video');
    const format = data.format || {};

    const duration = parseFloat(format.duration || (videoStream && videoStream.duration) || '0') || 0;
    const size = parseInt(format.size || '0', 10) || 0;
    let bitRate = parseInt((videoStream && videoStream.bit_rate) || format.bit_rate || '0', 10) || 0;
    if (!bitRate && duration > 0 && size > 0) {
      bitRate = Math.round((size * 8) / duration);
    }

    return {
      valid: Boolean(videoStream && duration > 0),
      hasVideoStream: Boolean(videoStream),
      codecName: videoStream ? videoStream.codec_name : null,
      width: videoStream ? Number(videoStream.width || 0) : 0,
      height: videoStream ? Number(videoStream.height || 0) : 0,
      duration,
      size,
      bitRate
    };
  } catch (err) {
    return { valid: false, error: err.message };
  }
}

/**
 * Elimina archivos temporales .opt.tmp.mp4 huerfanos tras reinicios inesperados
 */
function cleanupOrphanTempFiles() {
  const devicesBase = path.join(getDatasetDir(), 'devices');
  if (!fs.existsSync(devicesBase)) return 0;
  let removed = 0;

  try {
    const entries = fs.readdirSync(devicesBase, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dlDir = path.join(devicesBase, entry.name, 'downloads');
      if (!fs.existsSync(dlDir)) continue;
      const files = fs.readdirSync(dlDir);
      for (const f of files) {
        if (f.endsWith(TEMP_SUFFIX)) {
          try {
            fs.unlinkSync(path.join(dlDir, f));
            removed++;
          } catch (e) {}
        }
      }
    }
    if (removed > 0) {
      console.log(`[COMPRESSOR] Limpiados ${removed} archivo(s) temporal(es) huerfano(s).`);
    }
  } catch (err) {
    console.warn(`[COMPRESSOR] Error limpiando temporales: ${err.message}`);
  }
  return removed;
}

/**
 * Encola un video .mp4 para compresion en segundo plano (con deduplicacion)
 */
function enqueueVideoCompression(deviceId, filePath, filename, options = {}) {
  const safeId = sanitizeDeviceId(deviceId);
  if (!safeId || !filePath) return false;

  const resolvedName = filename || path.basename(filePath);
  if (!isVideoFilename(resolvedName)) return false;

  const key = `${safeId}::${filePath}`;
  if (queuedKeys.has(key)) return false;
  if (activeJob && activeJob.key === key) return false;

  if (!fs.existsSync(filePath)) return false;

  let sizeBytes = options.sizeBytes || 0;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    sizeBytes = st.size;
  } catch (e) {
    return false;
  }

  if (sizeBytes < MIN_SIZE_BYTES) return false;

  const state = readCompressionState(safeId);
  if (state[resolvedName] && ['compressed', 'skipped_already_optimal', 'skipped_no_savings'].includes(state[resolvedName].status)) {
    return false;
  }

  const job = {
    key,
    deviceId: safeId,
    filePath,
    filename: resolvedName,
    originalSizeBytes: sizeBytes,
    enqueuedAt: Date.now(),
    priority: options.priority || 'normal'
  };

  queuedKeys.add(key);
  if (options.front) {
    pendingQueue.unshift(job);
  } else {
    pendingQueue.push(job);
  }

  processNextCompression();
  return true;
}

/**
 * Escanea todos los dispositivos y encola videos .mp4 historicos ordenados de mayor a menor tamano
 */
function scanAndEnqueueExistingVideos() {
  const devicesBase = path.join(getDatasetDir(), 'devices');
  if (!fs.existsSync(devicesBase)) return 0;

  const candidates = [];

  try {
    const entries = fs.readdirSync(devicesBase, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const safeId = entry.name;
      const dlDir = path.join(devicesBase, safeId, 'downloads');
      if (!fs.existsSync(dlDir)) continue;

      const state = readCompressionState(safeId);
      const files = fs.readdirSync(dlDir);

      for (const f of files) {
        if (!isVideoFilename(f)) continue;
        if (state[f] && ['compressed', 'skipped_already_optimal', 'skipped_no_savings'].includes(state[f].status)) {
          continue;
        }
        const fullPath = path.join(dlDir, f);
        try {
          const st = fs.statSync(fullPath);
          if (st.isFile() && st.size >= MIN_SIZE_BYTES) {
            candidates.push({
              deviceId: safeId,
              filePath: fullPath,
              filename: f,
              sizeBytes: st.size
            });
          }
        } catch (e) {}
      }
    }

    // Ordenar de mayor a menor tamano para liberar espacio rapidamente
    candidates.sort((a, b) => b.sizeBytes - a.sizeBytes);

    let added = 0;
    for (const c of candidates) {
      if (enqueueVideoCompression(c.deviceId, c.filePath, c.filename, { sizeBytes: c.sizeBytes })) {
        added++;
      }
    }

    console.log(`[COMPRESSOR] Escaneo inicial completado: ${added} video(s) .mp4 elegible(s) encolado(s).`);
    return added;
  } catch (err) {
    console.error(`[COMPRESSOR] Error en escaneo inicial: ${err.message}`);
    return 0;
  }
}

function processNextCompression() {
  if (isProcessing || MAX_CONCURRENT_COMPRESSIONS < 1 || pendingQueue.length === 0) {
    return;
  }

  const job = pendingQueue.shift();
  queuedKeys.delete(job.key);
  isProcessing = true;

  runCompressionJob(job)
    .catch(err => {
      console.error(`[COMPRESSOR] Error no controlado en ${job.filename}:`, err.message);
    })
    .finally(() => {
      activeJob = null;
      isProcessing = false;
      if (pendingQueue.length > 0) {
        setTimeout(processNextCompression, COOL_DOWN_MS);
      }
    });
}

async function runCompressionJob(job) {
  const { deviceId, filePath, filename } = job;

  if (!fs.existsSync(filePath)) {
    return;
  }

  // Verificar espacio minimo libre antes de iniciar
  const freeBytes = getFreeDiskBytes(path.dirname(filePath));
  if (freeBytes !== null && freeBytes < MIN_FREE_DISK_BYTES) {
    console.warn(`[COMPRESSOR] Espacio libre insuficiente (${(freeBytes / (1024 ** 3)).toFixed(2)} GB). Pausando compresion de ${filename}.`);
    queuedKeys.add(job.key);
    pendingQueue.push(job);
    await new Promise(r => setTimeout(r, 5 * 60 * 1000));
    return;
  }

  let origStat;
  try {
    origStat = fs.statSync(filePath);
  } catch (e) {
    return;
  }

  if (origStat.size < MIN_SIZE_BYTES) {
    return;
  }

  const probe = await probeVideo(filePath);
  const state = readCompressionState(deviceId);

  if (!probe.valid) {
    state[filename] = {
      status: 'failed',
      reason: probe.error || 'ffprobe_invalid',
      originalSizeBytes: origStat.size,
      updatedAt: new Date().toISOString()
    };
    saveCompressionState(deviceId, state);
    return;
  }

  // Omitir videos cuyo bitrate ya sea optimo (<= 2.5 Mbps)
  if (probe.bitRate > 0 && probe.bitRate <= MIN_BITRATE_BPS) {
    state[filename] = {
      status: 'skipped_already_optimal',
      originalSizeBytes: origStat.size,
      bitRateBps: probe.bitRate,
      updatedAt: new Date().toISOString()
    };
    saveCompressionState(deviceId, state);
    console.log(`[COMPRESSOR] Omitido (ya optimo, ${(probe.bitRate / 1e6).toFixed(2)} Mbps): ${filename}`);
    return;
  }

  const tempPath = `${filePath}${TEMP_SUFFIX}`;
  if (fs.existsSync(tempPath)) {
    try { fs.unlinkSync(tempPath); } catch (e) {}
  }

  const startedAt = Date.now();
  let lastProcessedSec = 0;

  activeJob = {
    key: job.key,
    deviceId,
    filename,
    originalSizeBytes: origStat.size,
    durationSeconds: probe.duration,
    bitRateBps: probe.bitRate,
    width: probe.width,
    height: probe.height,
    startedAt,
    progressPct: 0,
    elapsedSeconds: 0,
    etaSeconds: null,
    speed: null
  };

  console.log(`[COMPRESSOR] Iniciando conversion (1 nucleo estricto, baja RAM): ${filename} (${(origStat.size / (1024 * 1024)).toFixed(1)} MB, ${(probe.bitRate / 1e6).toFixed(2)} Mbps)`);

  // Filtro de escala consciente de orientacion: 1080p max en horizontal (1920x1080) y vertical (1080x1920), sin agrandar ni estirar
  const scaleFilter = "scale='if(gt(iw,ih),min(1920,iw),min(1080,iw))':'if(gt(iw,ih),min(1080,ih),min(1920,ih))':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2";

  const ffmpegArgs = [
    '-y',
    '-threads', '1', // 1 hilo en decodificador
    '-i', filePath,
    '-filter_threads', '1',
    '-filter_complex_threads', '1',
    '-threads', '1', // 1 hilo en codificador
    '-c:v', 'libx264',
    '-preset', 'fast',
    '-crf', '26',
    '-pix_fmt', 'yuv420p',
    '-x264-params', 'threads=1:rc-lookahead=20:sync-lookahead=0',
    '-vf', scaleFilter,
    '-c:a', 'aac',
    '-b:a', '128k',
    '-max_muxing_queue_size', '512',
    '-movflags', '+faststart',
    '-progress', 'pipe:1',
    '-nostats',
    tempPath
  ];

  // Prioridad minima de CPU en Linux para no interferir con streaming
  const isLinux = process.platform === 'linux';
  const cmd = isLinux ? 'nice' : 'ffmpeg';
  const args = isLinux ? ['-n', '19', 'ffmpeg', ...ffmpegArgs] : ffmpegArgs;

  const success = await new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderrTail = '';
    let stdoutBuf = '';

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString();
      const lines = stdoutBuf.split('\n');
      stdoutBuf = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || !activeJob) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx === -1) continue;
        const k = line.slice(0, eqIdx).trim();
        const v = line.slice(eqIdx + 1).trim();

        const nowMs = Date.now();
        activeJob.elapsedSeconds = Math.max(0, Math.floor((nowMs - startedAt) / 1000));

        if (k === 'out_time_us') {
          const us = parseInt(v, 10);
          if (!isNaN(us) && us >= 0 && probe.duration > 0) {
            lastProcessedSec = us / 1000000;
            const pct = Math.min(99, Math.max(0, (lastProcessedSec / probe.duration) * 100));
            activeJob.progressPct = Number(pct.toFixed(1));

            // Calcular ETA por tasa real acumulada mientras no haya speed valido
            if (lastProcessedSec > 1 && activeJob.elapsedSeconds > 1) {
              const remainingVideoSec = Math.max(0, probe.duration - lastProcessedSec);
              const rate = lastProcessedSec / activeJob.elapsedSeconds;
              if (rate > 0) {
                activeJob.etaSeconds = Math.round(remainingVideoSec / rate);
              }
            }
          }
        } else if (k === 'speed') {
          activeJob.speed = v;
          const speedNum = parseFloat(v.replace('x', ''));
          if (!isNaN(speedNum) && speedNum > 0 && probe.duration > 0 && lastProcessedSec > 0) {
            const remainingVideoSec = Math.max(0, probe.duration - lastProcessedSec);
            activeJob.etaSeconds = Math.round(remainingVideoSec / speedNum);
          }
        }
      }
    });

    child.stderr.on('data', (chunk) => {
      stderrTail += chunk.toString();
      if (stderrTail.length > 2000) stderrTail = stderrTail.slice(-2000);
    });

    child.on('error', (err) => {
      console.error(`[COMPRESSOR] Error ejecutando ffmpeg en ${filename}: ${err.message}`);
      resolve({ ok: false, error: err.message });
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve({ ok: true });
      } else {
        console.error(`[COMPRESSOR] ffmpeg salio con codigo ${code} en ${filename}: ${stderrTail.slice(-400)}`);
        resolve({ ok: false, error: `ffmpeg_exit_${code}` });
      }
    });
  });

  if (!success.ok || !fs.existsSync(tempPath)) {
    try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch (e) {}
    state[filename] = {
      status: 'failed',
      reason: success.error || 'ffmpeg_failed',
      originalSizeBytes: origStat.size,
      updatedAt: new Date().toISOString()
    };
    saveCompressionState(deviceId, state);
    return;
  }

  // Validacion de integridad con ffprobe antes de reemplazar
  const outProbe = await probeVideo(tempPath);
  let outStat;
  try {
    outStat = fs.statSync(tempPath);
  } catch (e) {
    outStat = null;
  }

  const durationDiff = outProbe.valid ? Math.abs(outProbe.duration - probe.duration) : Infinity;
  const maxAllowedDiff = Math.max(3, probe.duration * 0.03);
  const savingsRatio = outStat ? (1 - (outStat.size / origStat.size)) : 0;

  if (!outProbe.valid || !outStat || outStat.size === 0 || durationDiff > maxAllowedDiff) {
    try { fs.unlinkSync(tempPath); } catch (e) {}
    state[filename] = {
      status: 'failed',
      reason: 'validation_failed',
      originalSizeBytes: origStat.size,
      updatedAt: new Date().toISOString()
    };
    saveCompressionState(deviceId, state);
    console.warn(`[COMPRESSOR] Validacion fallida para ${filename}, conservando original.`);
    return;
  }

  if (savingsRatio < MIN_SAVINGS_RATIO) {
    try { fs.unlinkSync(tempPath); } catch (e) {}
    state[filename] = {
      status: 'skipped_no_savings',
      originalSizeBytes: origStat.size,
      candidateSizeBytes: outStat.size,
      updatedAt: new Date().toISOString()
    };
    saveCompressionState(deviceId, state);
    console.log(`[COMPRESSOR] Ahorro insuficiente (${(savingsRatio * 100).toFixed(1)}%) en ${filename}, conservando original.`);
    return;
  }

  // Preservar fecha original (atime/mtime) y reemplazar atomicamente
  try {
    fs.utimesSync(tempPath, origStat.atime, origStat.mtime);
    fs.renameSync(tempPath, filePath);

    const savedBytes = origStat.size - outStat.size;
    const savedPct = Number((savingsRatio * 100).toFixed(1));
    const elapsedTotalSec = Math.max(1, Math.floor((Date.now() - startedAt) / 1000));

    state[filename] = {
      status: 'compressed',
      originalSizeBytes: origStat.size,
      finalSizeBytes: outStat.size,
      savedBytes,
      savedPct,
      elapsedSeconds: elapsedTotalSec,
      completedAt: new Date().toISOString()
    };
    saveCompressionState(deviceId, state);

    recentCompleted.unshift({
      deviceId,
      filename,
      originalSizeBytes: origStat.size,
      finalSizeBytes: outStat.size,
      savedBytes,
      savedPct,
      elapsedSeconds: elapsedTotalSec,
      completedAt: state[filename].completedAt
    });
    if (recentCompleted.length > MAX_RECENT_HISTORY) {
      recentCompleted.pop();
    }

    console.log(`[COMPRESSOR] Completado: ${filename} | ${(origStat.size / (1024 * 1024)).toFixed(1)} MB -> ${(outStat.size / (1024 * 1024)).toFixed(1)} MB (-${savedPct}%, ${(savedBytes / (1024 * 1024)).toFixed(1)} MB liberados en ${elapsedTotalSec}s)`);
  } catch (replaceErr) {
    console.error(`[COMPRESSOR] Error en reemplazo atomico de ${filename}: ${replaceErr.message}`);
    try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch (e) {}
  }
}

/**
 * Calcula estadisticas globales leyendo compression_state.json de todos los dispositivos
 */
function getGlobalCompressionStats() {
  const devicesBase = path.join(getDatasetDir(), 'devices');
  let completedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  let totalSavedBytes = 0;

  if (fs.existsSync(devicesBase)) {
    try {
      const entries = fs.readdirSync(devicesBase, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const state = readCompressionState(entry.name);
        for (const rec of Object.values(state)) {
          if (!rec || !rec.status) continue;
          if (rec.status === 'compressed') {
            completedCount++;
            totalSavedBytes += Number(rec.savedBytes || 0);
          } else if (rec.status.startsWith('skipped')) {
            skippedCount++;
          } else if (rec.status === 'failed') {
            failedCount++;
          }
        }
      }
    } catch (e) {}
  }

  return {
    completedCount,
    skippedCount,
    failedCount,
    totalSavedBytes,
    freeDiskBytes: getFreeDiskBytes(getDatasetDir())
  };
}

/**
 * Retorna el estado completo de la cola para el modal de /expl
 */
function getCompressionQueueStatus() {
  const stats = getGlobalCompressionStats();
  let liveActive = null;

  if (activeJob) {
    liveActive = {
      ...activeJob,
      elapsedSeconds: Math.max(0, Math.floor((Date.now() - activeJob.startedAt) / 1000))
    };
  }

  return {
    activeJob: liveActive,
    pendingCount: pendingQueue.length,
    pendingQueue: pendingQueue.slice(0, 100).map(j => ({
      deviceId: j.deviceId,
      filename: j.filename,
      originalSizeBytes: j.originalSizeBytes,
      enqueuedAt: j.enqueuedAt
    })),
    recentCompleted: recentCompleted.slice(0, 10),
    stats
  };
}

module.exports = {
  isVideoFilename,
  probeVideo,
  cleanupOrphanTempFiles,
  enqueueVideoCompression,
  scanAndEnqueueExistingVideos,
  getCompressionQueueStatus
};
