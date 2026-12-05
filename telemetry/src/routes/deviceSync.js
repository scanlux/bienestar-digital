const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const { getDatasetDir, sanitizeDeviceId, isSafeFilePath, sanitizePath } = require('../utils/helpers');
const { syncMulter } = require('../middleware/upload');
const {
  getDeviceSyncRules,
  saveDeviceSyncRules,
  autoEnqueueDeviceFiles,
  getDeviceSyncStats,
  getOrderedQueues,
  reconcileDeletedFiles
} = require('../services/deviceSyncService');
const { enqueueVideoCompression } = require('../services/mediaCompressorService');
const {
  handleContactsBackup,
  handleContactsStatus,
  handleGetContacts
} = require('../controllers/contactsController');
const {
  handleCallLogsBackup,
  handleCallLogsStatus,
  handleGetCallLogs
} = require('../controllers/callLogsController');

// GET /api/telemetry/devices - Lista dinamica de dispositivos
router.get('/api/telemetry/devices', (req, res) => {
  const targetDir = getDatasetDir();
  const devicesDir = path.join(targetDir, 'devices');
  const devicesMap = new Map();

  if (fs.existsSync(devicesDir)) {
    const items = fs.readdirSync(devicesDir);
    items.forEach(item => {
      const fullPath = path.join(devicesDir, item);
      const stat = fs.statSync(fullPath);
      let deviceId = item;

      if (stat.isDirectory()) {
        deviceId = item;
      } else if (item.endsWith('.json')) {
        deviceId = sanitizeDeviceId(item);
      } else {
        return;
      }

      if (!devicesMap.has(deviceId)) {
        let totalFiles = 0;
        const indexPath = path.join(devicesDir, deviceId, 'file_index.json');
        if (fs.existsSync(indexPath)) {
          try {
            const indexData = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
            totalFiles = Array.isArray(indexData) ? indexData.length : (indexData.files?.length || 0);
          } catch (e) {}
        }
        devicesMap.set(deviceId, {
          deviceId,
          model: 'Android Device',
          manufacturer: 'Mobile',
          android_version: 'SDK 34',
          last_seen: stat.mtime.toISOString(),
          total_files: totalFiles
        });
      }
    });
  }

  const devicesList = Array.from(devicesMap.values());
  return res.json({ success: true, devices: devicesList });
});

// GET /api/telemetry/device-index
router.get('/api/telemetry/device-index', (req, res) => {
  const deviceId = req.query.deviceId || req.query.device_id;
  if (!deviceId) return res.status(400).json({ error: 'Falta parametro deviceId' });

  const safeId = sanitizeDeviceId(deviceId);
  const targetDir = getDatasetDir();
  const indexPath = path.join(targetDir, 'devices', safeId, 'file_index.json');

  if (!fs.existsSync(indexPath)) {
    return res.json({ success: true, deviceId: safeId, files: [] });
  }

  try {
    const content = fs.readFileSync(indexPath, 'utf8');
    const data = JSON.parse(content);
    const files = Array.isArray(data) ? data : (data.files || []);
    return res.json({ success: true, deviceId: safeId, files });
  } catch (err) {
    return res.status(500).json({ error: 'Error al leer indice de archivos' });
  }
});

// POST /api/telemetry/device-index
router.post('/api/telemetry/device-index', (req, res) => {
  const { device_id, deviceId, files } = req.body;
  const targetId = device_id || deviceId;
  if (!targetId || !Array.isArray(files)) {
    return res.status(400).json({ error: 'Parametros invalidos. Se requiere deviceId y arreglo files.' });
  }

  const safeId = sanitizeDeviceId(targetId);
  const targetDir = getDatasetDir();
  const deviceDir = path.join(targetDir, 'devices', safeId);
  if (!fs.existsSync(deviceDir)) fs.mkdirSync(deviceDir, { recursive: true });

  const indexPath = path.join(deviceDir, 'file_index.json');
  let previousFiles = [];
  if (fs.existsSync(indexPath)) {
    try {
      const prevRaw = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      previousFiles = Array.isArray(prevRaw) ? prevRaw : (prevRaw.files || []);
    } catch (e) {}
  }

  fs.writeFileSync(indexPath, JSON.stringify(files, null, 2), 'utf8');

  // Reconciliar archivos eliminados en el telefono (deleted_files.json y sync_rules.json)
  try {
    reconcileDeletedFiles(safeId, previousFiles, files);
  } catch (e) {
    console.warn(`[DEVICE_SYNC] Error reconciliando eliminados para ${safeId}: ${e.message}`);
  }

  // Encolar automaticamente archivos nuevos del dispositivo (Sincronizacion Global Server-Driven)
  const enqueueResult = autoEnqueueDeviceFiles(safeId);

  // Emitir evento Socket.io de actualizacion del indice a la sala Web
  const deviceSyncNs = req.app.get('deviceSyncNamespace');
  if (deviceSyncNs) {
    deviceSyncNs.to(`web:device:${safeId}`).emit('sync:index_updated', {
      deviceId: safeId,
      count: files.length,
      enqueueResult,
      updatedAt: new Date().toISOString()
    });
    console.log(`[DEVICE_SYNC] Emitted sync:index_updated for ${safeId} (${files.length} files) to web room`);
  }

  return res.json({ 
    success: true, 
    message: 'Indice de archivos actualizado y encolado correctamente.', 
    count: files.length,
    enqueuedPending: enqueueResult.enqueuedPending || 0,
    enqueuedStandby: enqueueResult.enqueuedStandby || 0
  });
});

// POST /api/telemetry/request-upload & /api/telemetry/signal-sync
router.post(['/api/telemetry/request-upload', '/api/telemetry/signal-sync'], (req, res) => {
  const { deviceId, filePath, targetPath } = req.body;
  const targetId = deviceId;
  const pathToUpload = filePath || targetPath;

  if (!targetId || !pathToUpload) {
    return res.status(400).json({ error: 'Falta deviceId o filePath' });
  }

  const safeId = sanitizeDeviceId(targetId);
  const rulesData = getDeviceSyncRules(safeId);

  const existing = rulesData.requestedFiles.find(r => r.path === pathToUpload);
  if (!existing) {
    rulesData.requestedFiles.push({
      path: pathToUpload,
      status: 'PENDING',
      requestedAt: new Date().toISOString()
    });
  } else {
    existing.status = 'PENDING';
    existing.requestedAt = new Date().toISOString();
  }
  saveDeviceSyncRules(safeId, rulesData);

  // Emitir evento en tiempo real a la sala del dispositivo via Socket.io
  const deviceSyncNs = req.app.get('deviceSyncNamespace');
  if (deviceSyncNs) {
    if (req.path.endsWith('/signal-sync')) {
      deviceSyncNs.to(`device:${safeId}`).emit('sync:scan_structure', { deviceId: safeId });
      console.log(`[DEVICE_SYNC] Emitted sync:scan_structure to room device:${safeId}`);
    } else {
      deviceSyncNs.to(`device:${safeId}`).emit('sync:request_file', { path: pathToUpload, deviceId: safeId });
      console.log(`[DEVICE_SYNC] Emitted sync:request_file for ${pathToUpload} to room device:${safeId}`);
    }
  }

  return res.json({ success: true, message: 'Solicitud de descarga registrada.', path: pathToUpload });
});

// POST /api/telemetry/toggle-folder-sync (Compatibilidad retroactiva)
router.post('/api/telemetry/toggle-folder-sync', (req, res) => {
  const targetId = req.body.deviceId || req.body.device_id;
  const safeId = sanitizeDeviceId(targetId);
  return res.json({
    success: true,
    deviceId: safeId,
    auto_sync_all: true,
    message: 'Sincronizacion global de carpetas activa en el servidor.'
  });
});

// GET /api/telemetry/folder-sync-rules (Compatibilidad retroactiva)
router.get('/api/telemetry/folder-sync-rules', (req, res) => {
  const deviceId = req.query.deviceId || req.query.device_id;
  if (!deviceId) return res.status(400).json({ error: 'Falta parametro deviceId' });

  const safeId = sanitizeDeviceId(deviceId);
  const rulesData = getDeviceSyncRules(safeId);

  return res.json({
    success: true,
    deviceId: safeId,
    auto_sync_folders: rulesData.auto_sync_folders || []
  });
});

// GET /api/telemetry/pending-downloads
router.get('/api/telemetry/pending-downloads', (req, res) => {
  const deviceId = req.query.deviceId || req.query.device_id;
  if (!deviceId) return res.status(400).json({ error: 'Falta parametro deviceId' });

  const safeId = sanitizeDeviceId(deviceId);
  const {
    normalBatch,
    largeBatch,
    normalAll,
    largeAll,
    autoSyncFolders
  } = getOrderedQueues(safeId, { normalLimit: 25, largeLimit: 5 });

  const pendingBatch = normalBatch.map(item => item.path);
  const pendingLargeBatch = largeBatch.map(item => item.path);

  if (normalBatch.length > 0) {
    const currentActive = normalBatch[0];
    const deviceSyncNs = req.app.get('deviceSyncNamespace');
    if (deviceSyncNs) {
      deviceSyncNs.to(`web:device:${safeId}`).emit('sync:transfer_status', {
        status: 'uploading',
        lane: 'normal',
        filename: currentActive.name,
        path: currentActive.path,
        sizeBytes: currentActive.sizeBytes || null,
        timestamp: Date.now()
      });
    }
  }

  const requestedList = pendingBatch.map(p => ({ path: p, requested_at: new Date().toISOString() }));

  return res.json({
    success: true,
    pendingFiles: pendingBatch,
    pendingLargeFiles: pendingLargeBatch,
    requested_files: requestedList,
    totalPending: normalAll.length,
    totalPendingLarge: largeAll.length,
    // En modo Server-Driven, las colas ordenadas cronologicamente reemplazan auto_sync_folders
    auto_sync_folders: [],
    sync_rules: {
      enabled_paths: [],
      scan_interval_minutes: 20,
      file_extensions: []
    }
  });
});

// GET /api/telemetry/devices/:deviceId/sync-stats - Estadisticas de sincronizacion global
router.get('/api/telemetry/devices/:deviceId/sync-stats', (req, res) => {
  const safeId = sanitizeDeviceId(req.params.deviceId);
  if (!safeId) return res.status(400).json({ error: 'Falta parametro deviceId' });

  const stats = getDeviceSyncStats(safeId);
  return res.json({ success: true, deviceId: safeId, stats });
});

// GET /api/telemetry/devices/:deviceId/sync-queue - Lista detallada de archivos en cola y en espera (mas nuevo a mas viejo)
router.get('/api/telemetry/devices/:deviceId/sync-queue', (req, res) => {
  const safeId = sanitizeDeviceId(req.params.deviceId);
  if (!safeId) return res.status(400).json({ error: 'Falta parametro deviceId' });

  const { normalAll, largeAll } = getOrderedQueues(safeId, { normalLimit: 25, largeLimit: 5 });

  // Obtener los ultimos 50 archivos subidos (ordenados por fecha de llegada al servidor DESC)
  const recentUploaded = [];
  try {
    const devDir = path.join(getDatasetDir(), 'devices', safeId);
    const dlMapPath = path.join(devDir, 'downloaded_files.json');
    const dlDir = path.join(devDir, 'downloads');
    if (fs.existsSync(dlMapPath) && fs.existsSync(dlDir)) {
      const dlMap = JSON.parse(fs.readFileSync(dlMapPath, 'utf8'));
      for (const [remotePath, filename] of Object.entries(dlMap)) {
        const physicalPath = path.join(dlDir, filename);
        if (!fs.existsSync(physicalPath)) continue;
        try {
          const st = fs.statSync(physicalPath);
          if (st.size <= 0) continue;
          recentUploaded.push({
            path: remotePath,
            name: filename,
            sizeBytes: st.size,
            uploadedAt: st.mtimeMs || st.mtime.getTime()
          });
        } catch (e) {}
      }
      recentUploaded.sort((a, b) => b.uploadedAt - a.uploadedAt);
    }
  } catch (e) {}

  return res.json({
    success: true,
    deviceId: safeId,
    pending: normalAll.map(r => ({
      path: r.path,
      name: r.name,
      sizeBytes: r.sizeBytes || null,
      lastModified: r.lastModified || 0,
      requestedAt: r.requestedAt
    })),
    standby: largeAll.map(r => ({
      path: r.path,
      name: r.name,
      sizeBytes: r.sizeBytes || null,
      lastModified: r.lastModified || 0,
      status: r.status,
      requestedAt: r.requestedAt
    })),
    recentUploaded: recentUploaded.slice(0, 50)
  });
});

// POST /api/telemetry/devices/:deviceId/sync-all - Disparador de sincronizacion de todo el almacenamiento
router.post('/api/telemetry/devices/:deviceId/sync-all', (req, res) => {
  const safeId = sanitizeDeviceId(req.params.deviceId);
  if (!safeId) return res.status(400).json({ error: 'Falta parametro deviceId' });

  const includeLarge = Boolean(req.body && req.body.includeLarge);
  const result = autoEnqueueDeviceFiles(safeId, { includeLarge });
  const stats = getDeviceSyncStats(safeId);

  // Emitir actualizacion a la sala Web
  const deviceSyncNs = req.app.get('deviceSyncNamespace');
  if (deviceSyncNs) {
    deviceSyncNs.to(`web:device:${safeId}`).emit('sync:rules_updated', {
      deviceId: safeId,
      stats,
      result
    });
  }

  return res.json({
    success: true,
    message: 'Sincronizacion total del dispositivo procesada.',
    deviceId: safeId,
    result,
    stats
  });
});

// POST /api/telemetry/devices/:deviceId/prioritize-file - Promover archivo STANDBY a PENDING
router.post('/api/telemetry/devices/:deviceId/prioritize-file', (req, res) => {
  const safeId = sanitizeDeviceId(req.params.deviceId);
  const filePath = req.body && (req.body.filePath || req.body.path);
  if (!safeId || !filePath) return res.status(400).json({ error: 'Falta deviceId o filePath' });

  const rulesData = getDeviceSyncRules(safeId);
  const existing = (rulesData.requestedFiles || []).find(r => r.path === filePath);

  if (!existing) {
    rulesData.requestedFiles.push({
      path: filePath,
      status: 'PENDING',
      requestedAt: new Date().toISOString()
    });
  } else {
    existing.status = 'PENDING';
    existing.requestedAt = new Date().toISOString();
  }

  saveDeviceSyncRules(safeId, rulesData);

  // Emitir a app movil y web
  const deviceSyncNs = req.app.get('deviceSyncNamespace');
  if (deviceSyncNs) {
    deviceSyncNs.to(`device:${safeId}`).emit('sync:request_file', { path: filePath, deviceId: safeId });
    deviceSyncNs.to(`web:device:${safeId}`).emit('sync:file_prioritized', { path: filePath, deviceId: safeId });
  }

  return res.json({ success: true, message: 'Archivo priorizado para descarga inmediata.', path: filePath });
});

// POST /api/telemetry/upload-file
router.post('/api/telemetry/upload-file', syncMulter.single('file'), (req, res) => {
  const deviceId = req.body.deviceId || req.body.device_id;
  const remotePath = req.body.originalPath || req.body.remotePath || req.body.path || req.body.relativePath;

  if (!req.file || !deviceId) {
    return res.status(400).json({ error: 'Falta archivo subido o deviceId.' });
  }

  const safeId = sanitizeDeviceId(deviceId);

  // Si el dispositivo ya tiene la app moderna activa, rechazar subidas legadas sin 'lane'
  const deviceSyncStates = req.app && req.app.get('deviceSyncStates');
  const hasModernApp = Boolean(deviceSyncStates && deviceSyncStates.has(safeId));
  if (hasModernApp && !req.body.lane) {
    try { fs.unlinkSync(req.file.path); } catch (e) {}
    console.log(`[DEVICE_SYNC] Rejected legacy upload-file (no lane) for ${safeId}: ${remotePath || req.file.originalname}`);
    return res.status(409).json({
      error: 'Cliente legado ignorado: existe una version moderna activa para este dispositivo.'
    });
  }

  const targetDir = getDatasetDir();
  const downloadsDir = path.join(targetDir, 'devices', safeId, 'downloads');
  if (!fs.existsSync(downloadsDir)) fs.mkdirSync(downloadsDir, { recursive: true });

  const filename = remotePath ? path.basename(remotePath) : req.file.originalname;
  const destPath = path.join(downloadsDir, filename);

  // Use copy + unlink to safely handle cross-device mount points in Docker
  fs.copyFileSync(req.file.path, destPath);
  try { fs.unlinkSync(req.file.path); } catch (e) {}

  // Marcar como COMPLETED en sync_rules.json
  const rulesData = getDeviceSyncRules(safeId);
  if (rulesData.requestedFiles && rulesData.requestedFiles.length > 0) {
    rulesData.requestedFiles = rulesData.requestedFiles.map(r => r.path === remotePath ? { ...r, status: 'COMPLETED', completedAt: new Date().toISOString() } : r);
    saveDeviceSyncRules(safeId, rulesData);
  }

  // Registrar en downloaded_files.json
  const downloadsMapPath = path.join(targetDir, 'devices', safeId, 'downloaded_files.json');
  let map = {};
  if (fs.existsSync(downloadsMapPath)) {
    try { map = JSON.parse(fs.readFileSync(downloadsMapPath, 'utf8')); } catch (e) {}
  }
  map[remotePath || filename] = filename;
  fs.writeFileSync(downloadsMapPath, JSON.stringify(map, null, 2), 'utf8');

  // Encolar compresion en segundo plano (1 nucleo estricto, baja RAM, sin bloquear respuesta)
  try {
    enqueueVideoCompression(safeId, destPath, filename);
  } catch (compErr) {
    console.warn('[DEVICE_SYNC] Error encolando compresion:', compErr.message);
  }

  // Emitir evento en tiempo real a la sala web via Socket.io
  const deviceSyncNs = req.app.get('deviceSyncNamespace');
  if (deviceSyncNs) {
    deviceSyncNs.to(`web:device:${safeId}`).emit('file:uploaded', { path: remotePath || filename, filename });
    deviceSyncNs.to(`web:device:${safeId}`).emit('sync:transfer_status', { 
      status: 'completed', 
      filename, 
      path: remotePath || filename,
      timestamp: Date.now()
    });
    console.log(`[DEVICE_SYNC] Emitted file:uploaded for ${remotePath || filename} to room web:device:${safeId}`);
  }

  return res.json({ success: true, message: 'Archivo subido y almacenado exitosamente.', filename });
});

// GET /api/telemetry/file-content
router.get('/api/telemetry/file-content', (req, res) => {
  const deviceId = req.query.deviceId || req.query.device_id;
  const targetPath = req.query.path || req.query.remotePath;

  if (!deviceId || !targetPath) {
    return res.status(400).json({ error: 'Falta deviceId o path' });
  }

  const safeId = sanitizeDeviceId(deviceId);
  if (!safeId) {
    console.warn(`[SECURITY_ALERT] Invalid deviceId parameter: ${deviceId}`);
    return res.status(400).json({ error: 'Identificador de dispositivo inválido.' });
  }

  const filename = sanitizePath(targetPath);
  if (!filename || filename.includes('..')) {
    console.warn(`[SECURITY_ALERT] Directory traversal attempt detected: ${targetPath}`);
    return res.status(403).json({ error: 'Acceso denegado: nombre de archivo no permitido.' });
  }

  const targetDir = getDatasetDir();
  const filePath = path.join(targetDir, 'devices', safeId, 'downloads', filename);

  if (!isSafeFilePath(filePath, targetDir)) {
    console.warn(`[SECURITY_ALERT] Directory traversal out-of-bounds attempt: ${filePath}`);
    return res.status(403).json({ error: 'Acceso denegado: ruta fuera de los límites autorizados.' });
  }

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ success: false, status: 'NOT_DOWNLOADED', error: 'El archivo aun no ha sido descargado al servidor.' });
  }

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    return res.status(404).json({ success: false, error: 'No se pudo leer el archivo en disco.' });
  }

  const fileSize = stat.size;
  const ext = path.extname(filename).toLowerCase();

  let contentType = 'application/octet-stream';
  if (ext === '.opus') {
    contentType = 'audio/ogg; codecs=opus';
  } else if (ext === '.ogg') {
    contentType = 'audio/ogg';
  } else if (ext === '.mp3') {
    contentType = 'audio/mpeg';
  } else if (ext === '.wav') {
    contentType = 'audio/wav';
  } else if (ext === '.m4a') {
    contentType = 'audio/mp4';
  } else if (ext === '.aac') {
    contentType = 'audio/aac';
  } else if (ext === '.flac') {
    contentType = 'audio/flac';
  } else if (['.jpg', '.jpeg'].includes(ext)) {
    contentType = 'image/jpeg';
  } else if (ext === '.png') {
    contentType = 'image/png';
  } else if (ext === '.webp') {
    contentType = 'image/webp';
  } else if (ext === '.gif') {
    contentType = 'image/gif';
  } else if (ext === '.svg') {
    contentType = 'image/svg+xml';
  } else if (ext === '.mp4') {
    contentType = 'video/mp4';
  } else if (ext === '.webm') {
    contentType = 'video/webm';
  } else if (ext === '.mkv') {
    contentType = 'video/x-matroska';
  } else if (ext === '.mov') {
    contentType = 'video/quicktime';
  } else if (ext === '.avi') {
    contentType = 'video/x-msvideo';
  } else if (ext === '.3gp') {
    contentType = 'video/3gpp';
  } else if (ext === '.pdf') {
    contentType = 'application/pdf';
  } else if (ext === '.txt' || ext === '.log') {
    contentType = 'text/plain; charset=utf-8';
  } else if (ext === '.json') {
    contentType = 'application/json';
  }

  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.setHeader('Accept-Ranges', 'bytes');

  const range = req.headers.range;
  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;

    if (isNaN(start) || isNaN(end) || start > end || start >= fileSize) {
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      return res.status(416).json({ error: 'Rango solicitado no satisfacible' });
    }

    const effectiveEnd = Math.min(end, fileSize - 1);
    const chunkSize = (effectiveEnd - start) + 1;

    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${effectiveEnd}/${fileSize}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': contentType
    });

    const stream = fs.createReadStream(filePath, { start, end: effectiveEnd });
    stream.on('error', (streamErr) => {
      console.error(`[STREAM_ERROR] Error streaming range for ${filename}:`, streamErr);
      if (!res.headersSent) {
        res.status(500).send('Error durante el streaming del archivo');
      }
    });
    return stream.pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes'
    });

    const stream = fs.createReadStream(filePath);
    stream.on('error', (streamErr) => {
      console.error(`[STREAM_ERROR] Error streaming file ${filename}:`, streamErr);
      if (!res.headersSent) {
        res.status(500).send('Error durante el streaming del archivo');
      }
    });
    return stream.pipe(res);
  }
});

// Rutas de Respaldo y Consulta de Contactos
router.post(['/api/telemetry/devices/:deviceId/contacts/backup', '/api/devices/:deviceId/contacts/backup', '/api/telemetry/contacts/backup', '/api/contacts/backup'], handleContactsBackup);
router.post(['/api/telemetry/devices/:deviceId/contacts/status', '/api/devices/:deviceId/contacts/status', '/api/telemetry/contacts/status', '/api/contacts/status'], handleContactsStatus);
router.get(['/api/telemetry/devices/:deviceId/contacts', '/api/devices/:deviceId/contacts', '/api/telemetry/contacts', '/api/contacts'], handleGetContacts);

// Rutas de Respaldo y Consulta de Registro de Llamadas
router.post(['/api/telemetry/devices/:deviceId/call-logs/backup', '/api/devices/:deviceId/call-logs/backup', '/api/telemetry/call-logs/backup', '/api/call-logs/backup'], handleCallLogsBackup);
router.post(['/api/telemetry/devices/:deviceId/call-logs/status', '/api/devices/:deviceId/call-logs/status', '/api/telemetry/call-logs/status', '/api/call-logs/status'], handleCallLogsStatus);
router.get(['/api/telemetry/devices/:deviceId/call-logs', '/api/devices/:deviceId/call-logs', '/api/telemetry/call-logs', '/api/call-logs'], handleGetCallLogs);

// Exportar helpers para retrocompatibilidad
router.autoEnqueueDeviceFiles = autoEnqueueDeviceFiles;
router.getDeviceSyncStats = getDeviceSyncStats;
router.getDeviceSyncRules = getDeviceSyncRules;

module.exports = router;
