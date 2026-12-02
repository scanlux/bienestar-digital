const path = require('path');
const fs = require('fs');
const { getDatasetDir, sanitizeDeviceId } = require('../utils/helpers');
const { getOrCreateDeviceVerCredentials } = require('../services/verAuthService');

const deviceSyncStates = new Map();
const deviceLastSeen = new Map();
const MAX_CONNECTION_HISTORY = 25;

const getLastSeenFilePath = (deviceId) => {
  const safeId = sanitizeDeviceId(deviceId);
  return path.join(getDatasetDir(), 'devices', safeId, 'last_seen.json');
};

const getConnectionHistoryFilePath = (deviceId) => {
  const safeId = sanitizeDeviceId(deviceId);
  return path.join(getDatasetDir(), 'devices', safeId, 'connection_history.json');
};

const getConnectionHistory = (deviceId) => {
  if (!deviceId) return [];
  const safeId = sanitizeDeviceId(deviceId);
  try {
    const filePath = getConnectionHistoryFilePath(safeId);
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (Array.isArray(parsed)) {
        return parsed.slice(0, MAX_CONNECTION_HISTORY);
      }
    }
  } catch (e) {}
  return [];
};

const recordConnectionEvent = (deviceId, type, ts = Date.now()) => {
  if (!deviceId) return [];
  const safeId = sanitizeDeviceId(deviceId);
  const history = getConnectionHistory(safeId);
  history.unshift({ type, timestamp: ts });
  const trimmed = history.slice(0, MAX_CONNECTION_HISTORY);
  try {
    const filePath = getConnectionHistoryFilePath(safeId);
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(filePath, JSON.stringify(trimmed, null, 2), 'utf8');
  } catch (e) {}
  return trimmed;
};

const updateDeviceLastSeen = (deviceId, ts = Date.now()) => {
  if (!deviceId) return null;
  const safeId = sanitizeDeviceId(deviceId);
  deviceLastSeen.set(safeId, ts);
  try {
    const filePath = getLastSeenFilePath(safeId);
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(filePath, JSON.stringify({ deviceId: safeId, lastSeen: ts }), 'utf8');
  } catch (e) {}
  return ts;
};

const getDeviceLastSeen = (deviceId) => {
  if (!deviceId) return null;
  const safeId = sanitizeDeviceId(deviceId);
  if (deviceLastSeen.has(safeId)) {
    return deviceLastSeen.get(safeId);
  }
  try {
    const filePath = getLastSeenFilePath(safeId);
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && parsed.lastSeen) {
        deviceLastSeen.set(safeId, parsed.lastSeen);
        return parsed.lastSeen;
      }
    }
    // Fallback a ultima modificacion de dataset o file_index
    const candidates = [
      path.join(getDatasetDir(), 'devices', `dataset_${safeId}.json`),
      path.join(getDatasetDir(), 'devices', safeId, 'file_index.json')
    ];
    let latest = null;
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        const m = fs.statSync(c).mtimeMs;
        if (!latest || m > latest) latest = m;
      }
    }
    if (latest) {
      deviceLastSeen.set(safeId, latest);
      return latest;
    }
  } catch (e) {}
  return null;
};

const getDeviceSyncState = (deviceId) => {
  if (!deviceId) return null;
  return deviceSyncStates.get(sanitizeDeviceId(deviceId)) || null;
};

const LEGACY_SOCKET_GRACE_MS = 15000;

const pruneLegacyMobileSockets = (deviceSyncNamespace, deviceId) => {
  const roomName = `device:${deviceId}`;
  const room = deviceSyncNamespace.adapter.rooms.get(roomName);
  if (!room || room.size < 2) return;

  const socketsInRoom = [];
  let hasModernSocket = false;
  for (const sid of room) {
    const s = deviceSyncNamespace.sockets.get(sid);
    if (s && !s.isWeb) {
      socketsInRoom.push(s);
      if (s.isModern) hasModernSocket = true;
    }
  }
  if (!hasModernSocket || socketsInRoom.length < 2) return;

  const now = Date.now();
  for (const s of socketsInRoom) {
    if (!s.isModern && s.connectedAt && now - s.connectedAt >= LEGACY_SOCKET_GRACE_MS) {
      console.log(`[DEVICE_SYNC] Disconnecting legacy mobile socket ${s.id} for ${deviceId} (modern socket active)`);
      s.disconnect(true);
    }
  }
};

const setupDeviceSyncSocket = (io, app) => {
  const deviceSyncNamespace = io.of('/device-sync');
  if (app) {
    app.set('deviceSyncNamespace', deviceSyncNamespace);
    app.set('deviceSyncStates', deviceSyncStates);
  }

  deviceSyncNamespace.use((socket, next) => {
    const deviceId = socket.handshake.auth?.deviceId || socket.handshake.query?.deviceId;
    const isWeb = socket.handshake.auth?.isWeb || socket.handshake.query?.isWeb;

    if (deviceId) {
      socket.deviceId = sanitizeDeviceId(deviceId);
      socket.isWeb = isWeb === 'true' || isWeb === true;
      return next();
    }
    return next(new Error('Authentication error: deviceId is required for /device-sync'));
  });

  deviceSyncNamespace.on('connection', (socket) => {
    const deviceId = socket.deviceId;
    if (socket.isWeb) {
      const room = `web:device:${deviceId}`;
      socket.join(room);
      console.log(`[DEVICE_SYNC] Web client connected to room ${room} (Socket: ${socket.id})`);

      // Al conectar cliente web, notificarle el estado actual del dispositivo móvil
      const mobileRoom = deviceSyncNamespace.adapter.rooms.get(`device:${deviceId}`);
      const isMobileOnline = Boolean(mobileRoom && mobileRoom.size > 0);
      socket.emit('device:presence', {
        online: isMobileOnline,
        deviceId,
        lastSeen: getDeviceLastSeen(deviceId),
        history: getConnectionHistory(deviceId)
      });

      const cachedState = deviceSyncStates.get(deviceId);
      if (cachedState) {
        socket.emit('device:sync_state', cachedState);
      }
    } else {
      const room = `device:${deviceId}`;
      socket.connectedAt = Date.now();
      socket.isModern = false;
      socket.join(room);
      console.log(`[DEVICE_SYNC] Mobile device connected to room ${room} (Socket: ${socket.id})`);

      const roomAfterJoin = deviceSyncNamespace.adapter.rooms.get(room);
      if (roomAfterJoin && roomAfterJoin.size > 1) {
        setTimeout(() => {
          try {
            pruneLegacyMobileSockets(deviceSyncNamespace, deviceId);
          } catch (e) {}
        }, LEGACY_SOCKET_GRACE_MS + 500);
      }

      // Notificar presencia activa a la sala web
      const connectedAt = updateDeviceLastSeen(deviceId);
      const history = recordConnectionEvent(deviceId, 'connected', connectedAt);
      deviceSyncNamespace.to(`web:device:${deviceId}`).emit('device:presence', {
        online: true,
        deviceId,
        lastSeen: connectedAt,
        history
      });

      // Asegurar o autogenerar credenciales para el módulo /expl/ver vinculadas a este teléfono
      try {
        getOrCreateDeviceVerCredentials(deviceId);
      } catch (e) {
        console.warn(`[DEVICE_SYNC] Error asegurando credenciales ver para ${deviceId}: ${e.message}`);
      }

      // Verificar si el índice de archivos existe en el servidor al conectar el teléfono
      const targetDir = getDatasetDir();
      const indexPath = path.join(targetDir, 'devices', deviceId, 'file_index.json');
      if (!fs.existsSync(indexPath)) {
        console.log(`[DEVICE_SYNC] File index missing on server for ${deviceId}. Requesting scan structure...`);
        socket.emit('sync:scan_structure', { deviceId });
        deviceSyncNamespace.to(`web:device:${deviceId}`).emit('sync:status_scanning', {
          deviceId,
          message: 'Solicitando escaneo de estructura al teléfono...'
        });
      }

      socket.on('device:ping', () => {
        socket.emit('device:pong', { timestamp: Date.now() });
      });

      // Retransmitir eventos de estado del móvil hacia la sala Web
      socket.on('sync:status', (data) => {
        deviceSyncNamespace.to(`web:device:${deviceId}`).emit('sync:status', data);
        console.log(`[DEVICE_SYNC] Forwarded sync:status from mobile to web:device:${deviceId}`);
      });

      socket.on('sync:status_scanning', (data) => {
        deviceSyncNamespace.to(`web:device:${deviceId}`).emit('sync:status_scanning', data);
        console.log(`[DEVICE_SYNC] Forwarded sync:status_scanning from mobile to web:device:${deviceId}`);
      });

      socket.on('sync:error', (data) => {
        deviceSyncNamespace.to(`web:device:${deviceId}`).emit('sync:transfer_error', data);
        console.log(`[DEVICE_SYNC] Forwarded sync:error to web:device:${deviceId}`, data);
      });

      // Estado en tiempo real de red (WiFi/Datos), limite 40% y estado de Carril 1 / Carril 2
      socket.on('device:sync_state', (data) => {
        if (!data || typeof data !== 'object') return;
        socket.isModern = true;
        pruneLegacyMobileSockets(deviceSyncNamespace, deviceId);

        // Si un carril reporta un archivo que ya fue respaldado en downloaded_files.json, limpiarlo a idle
        let sanitizedData = { ...data };
        try {
          const dlMapPath = path.join(getDatasetDir(), 'devices', deviceId, 'downloaded_files.json');
          if (fs.existsSync(dlMapPath)) {
            const dlMap = JSON.parse(fs.readFileSync(dlMapPath, 'utf8'));
            ['lane1', 'lane2'].forEach((lk) => {
              const ld = sanitizedData[lk];
              if (ld && ld.status !== 'idle' && ld.status !== 'completed' && ld.path && dlMap[ld.path]) {
                sanitizedData[lk] = { status: 'idle', filename: '', path: '', sizeBytes: 0, chunkIndex: 0, totalChunks: 0, progressPct: 0 };
              }
            });
          }
        } catch (e) {}

        const prev = deviceSyncStates.get(deviceId) || {};
        const nextState = {
          ...prev,
          ...sanitizedData,
          deviceId,
          online: true,
          updatedAt: Date.now()
        };
        deviceSyncStates.set(deviceId, nextState);
        deviceSyncNamespace.to(`web:device:${deviceId}`).emit('device:sync_state', nextState);
      });
    }

    socket.on('disconnect', () => {
      console.log(`[DEVICE_SYNC] Client disconnected: ${socket.id} (DeviceId: ${deviceId})`);
      if (!socket.isWeb) {
        const remainingSockets = deviceSyncNamespace.adapter.rooms.get(`device:${deviceId}`);
        if (!remainingSockets || remainingSockets.size === 0) {
          const disconnectedAt = updateDeviceLastSeen(deviceId);
          const history = recordConnectionEvent(deviceId, 'disconnected', disconnectedAt);
          deviceSyncNamespace.to(`web:device:${deviceId}`).emit('device:presence', {
            online: false,
            deviceId,
            lastSeen: disconnectedAt,
            history
          });
          const prev = deviceSyncStates.get(deviceId);
          if (prev) {
            const offlineState = { ...prev, online: false, networkType: 'offline', updatedAt: disconnectedAt };
            deviceSyncStates.set(deviceId, offlineState);
            deviceSyncNamespace.to(`web:device:${deviceId}`).emit('device:sync_state', offlineState);
          }
        }
      }
    });
  });

  return deviceSyncNamespace;
};

module.exports = {
  setupDeviceSyncSocket,
  getDeviceSyncState
};
