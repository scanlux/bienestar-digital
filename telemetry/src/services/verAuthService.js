const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getDatasetDir, sanitizeDeviceId } = require('../utils/helpers');

const VER_SESSION_SECRET = process.env.VER_SESSION_SECRET || 'bienestar_ver_secure_session_key_2026';

const DEVICE_PASSCODES = {
  'gardeliano': 'motorola_moto_g84_5g_24952472449c5cc0'
};

function getCredentialsFilePath(safeDeviceId) {
  const targetDir = getDatasetDir();
  return path.join(targetDir, 'devices', safeDeviceId, 'credentials_ver.json');
}

function getCentralAccountsFilePath() {
  const targetDir = getDatasetDir();
  return path.join(targetDir, 'ver_accounts.json');
}

function generateSecurePassword(length = 8) {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let password = '';
  const randomBytes = crypto.randomBytes(length);
  for (let i = 0; i < length; i++) {
    password += chars[randomBytes[i] % chars.length];
  }
  return password;
}

/**
 * Obtiene o autogenera credenciales exclusivas para el módulo /expl/ver vinculadas a un dispositivo.
 */
function getOrCreateDeviceVerCredentials(rawDeviceId) {
  const safeId = sanitizeDeviceId(rawDeviceId);
  if (!safeId) return null;

  const targetDir = getDatasetDir();
  const deviceDir = path.join(targetDir, 'devices', safeId);
  if (!fs.existsSync(deviceDir)) {
    fs.mkdirSync(deviceDir, { recursive: true });
  }

  const credPath = getCredentialsFilePath(safeId);
  if (fs.existsSync(credPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(credPath, 'utf8'));
      if (data && data.username && data.password) {
        return data;
      }
    } catch (e) {
      console.warn(`[VER_AUTH] Error leyendo credenciales para ${safeId}: ${e.message}`);
    }
  }

  // Generar nuevas credenciales
  const username = `ver_${safeId.substring(0, 12)}`.toLowerCase();
  const password = generateSecurePassword(10);
  const now = new Date().toISOString();

  const credentials = {
    deviceId: safeId,
    username,
    password,
    createdAt: now,
    lastLoginAt: null
  };

  fs.writeFileSync(credPath, JSON.stringify(credentials, null, 2), 'utf8');

  // Registrar también en el índice central de cuentas para búsqueda rápida en login
  try {
    const centralPath = getCentralAccountsFilePath();
    let centralAccounts = {};
    if (fs.existsSync(centralPath)) {
      try {
        centralAccounts = JSON.parse(fs.readFileSync(centralPath, 'utf8'));
      } catch (e) {
        centralAccounts = {};
      }
    }
    centralAccounts[username] = {
      deviceId: safeId,
      password,
      updatedAt: now
    };
    fs.writeFileSync(centralPath, JSON.stringify(centralAccounts, null, 2), 'utf8');
  } catch (e) {
    console.warn(`[VER_AUTH] Error actualizando indice central: ${e.message}`);
  }

  console.log(`[VER_AUTH] Credenciales autogeneradas para /expl/ver (Dispositivo: ${safeId}): Usuario: ${username} | Password: ${password}`);
  return credentials;
}

/**
 * Valida credenciales de acceso para /expl/ver
 */
function authenticateVerUser(username, password) {
  if (!username || !password) return null;

  const cleanUser = String(username).trim().toLowerCase();
  const centralPath = getCentralAccountsFilePath();

  // 1. Buscar primero en índice central
  if (fs.existsSync(centralPath)) {
    try {
      const centralAccounts = JSON.parse(fs.readFileSync(centralPath, 'utf8'));
      if (centralAccounts[cleanUser] && centralAccounts[cleanUser].password === password) {
        return {
          username: cleanUser,
          deviceId: centralAccounts[cleanUser].deviceId
        };
      }
    } catch (e) {}
  }

  // 2. Si no está en el índice central, buscar en carpetas de dispositivos
  const targetDir = getDatasetDir();
  const devicesDir = path.join(targetDir, 'devices');
  if (fs.existsSync(devicesDir)) {
    try {
      const folders = fs.readdirSync(devicesDir);
      for (const folder of folders) {
        const credPath = path.join(devicesDir, folder, 'credentials_ver.json');
        if (fs.existsSync(credPath)) {
          try {
            const data = JSON.parse(fs.readFileSync(credPath, 'utf8'));
            if (data && data.username && data.username.toLowerCase() === cleanUser && data.password === password) {
              return {
                username: cleanUser,
                deviceId: data.deviceId || folder
              };
            }
          } catch (e) {}
        }
      }
    } catch (e) {}
  }

  return null;
}

/**
 * Verifica si un dispositivo ya sobrescribió dinámicamente su palabra clave en credentials_ver.json
 */
function hasDynamicPasscodeOverride(safeDeviceId) {
  if (!safeDeviceId) return false;
  const credPath = getCredentialsFilePath(safeDeviceId);
  if (!fs.existsSync(credPath)) return false;
  try {
    const data = JSON.parse(fs.readFileSync(credPath, 'utf8'));
    return Boolean(data && Object.prototype.hasOwnProperty.call(data, 'passcode'));
  } catch (e) {
    return false;
  }
}

/**
 * Obtiene la palabra clave actual asociada a un dispositivo para /expl/ver
 */
function getDeviceVerPasscode(rawDeviceId) {
  const safeId = sanitizeDeviceId(rawDeviceId);
  if (!safeId) return null;

  const credPath = getCredentialsFilePath(safeId);
  if (fs.existsSync(credPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(credPath, 'utf8'));
      if (data && Object.prototype.hasOwnProperty.call(data, 'passcode')) {
        return {
          deviceId: safeId,
          passcode: String(data.passcode || '').trim().toLowerCase(),
          updatedAt: data.passcodeUpdatedAt || data.updatedAt || data.createdAt || null
        };
      }
    } catch (e) {
      console.warn(`[VER_AUTH] Error leyendo passcode para ${safeId}: ${e.message}`);
    }
  }

  // Fallback a mapeo estático si aún no se ha personalizado dinámicamente
  for (const [code, devId] of Object.entries(DEVICE_PASSCODES)) {
    if (devId === safeId) {
      return {
        deviceId: safeId,
        passcode: code,
        updatedAt: null
      };
    }
  }

  return {
    deviceId: safeId,
    passcode: '',
    updatedAt: null
  };
}

/**
 * Busca si una palabra clave ya está asignada a otro dispositivo
 */
function findDeviceByPasscode(cleanCode, excludeDeviceId = null) {
  if (!cleanCode) return null;

  const targetDir = getDatasetDir();
  const devicesDir = path.join(targetDir, 'devices');
  if (fs.existsSync(devicesDir)) {
    try {
      const folders = fs.readdirSync(devicesDir);
      for (const folder of folders) {
        const credPath = path.join(devicesDir, folder, 'credentials_ver.json');
        if (!fs.existsSync(credPath)) continue;
        try {
          const data = JSON.parse(fs.readFileSync(credPath, 'utf8'));
          const devId = sanitizeDeviceId(data.deviceId || folder);
          if (excludeDeviceId && devId === excludeDeviceId) continue;
          if (data && data.passcode && String(data.passcode).trim().toLowerCase() === cleanCode) {
            return devId;
          }
        } catch (e) {}
      }
    } catch (e) {}
  }

  // Verificar también mapeo estático si el dispositivo dueño no lo ha sobrescrito
  if (DEVICE_PASSCODES[cleanCode]) {
    const staticDevId = DEVICE_PASSCODES[cleanCode];
    if ((!excludeDeviceId || staticDevId !== excludeDeviceId) && !hasDynamicPasscodeOverride(staticDevId)) {
      return staticDevId;
    }
  }

  return null;
}

/**
 * Asocia o actualiza la palabra clave de acceso a /expl/ver para un dispositivo.
 * Pasar cadena vacía desasocia la palabra clave.
 */
function setDeviceVerPasscode(rawDeviceId, rawPasscode) {
  const safeId = sanitizeDeviceId(rawDeviceId);
  if (!safeId) {
    return { success: false, status: 400, error: 'ID de dispositivo inválido.' };
  }

  const cleanCode = String(rawPasscode || '').trim().toLowerCase();

  if (cleanCode) {
    if (cleanCode.length < 3) {
      return { success: false, status: 400, error: 'La palabra clave debe tener al menos 3 caracteres.' };
    }
    if (cleanCode.length > 64) {
      return { success: false, status: 400, error: 'La palabra clave no puede superar 64 caracteres.' };
    }
    if (/\s/.test(cleanCode)) {
      return { success: false, status: 400, error: 'La palabra clave no puede contener espacios.' };
    }

    const conflictDeviceId = findDeviceByPasscode(cleanCode, safeId);
    if (conflictDeviceId) {
      return {
        success: false,
        status: 409,
        error: `La palabra clave "${cleanCode}" ya está asignada al dispositivo ${conflictDeviceId}.`
      };
    }
  }

  const creds = getOrCreateDeviceVerCredentials(safeId);
  if (!creds) {
    return { success: false, status: 500, error: 'No se pudieron inicializar credenciales para el dispositivo.' };
  }

  const now = new Date().toISOString();
  creds.passcode = cleanCode;
  creds.passcodeUpdatedAt = now;

  const credPath = getCredentialsFilePath(safeId);
  fs.writeFileSync(credPath, JSON.stringify(creds, null, 2), 'utf8');

  // Sincronizar también en índice central ver_accounts.json
  try {
    const centralPath = getCentralAccountsFilePath();
    let centralAccounts = {};
    if (fs.existsSync(centralPath)) {
      try {
        centralAccounts = JSON.parse(fs.readFileSync(centralPath, 'utf8'));
      } catch (e) {
        centralAccounts = {};
      }
    }
    if (creds.username) {
      centralAccounts[creds.username] = {
        ...(centralAccounts[creds.username] || {}),
        deviceId: safeId,
        password: creds.password,
        passcode: cleanCode,
        updatedAt: now
      };
      fs.writeFileSync(centralPath, JSON.stringify(centralAccounts, null, 2), 'utf8');
    }
  } catch (e) {
    console.warn(`[VER_AUTH] Error sincronizando passcode en indice central: ${e.message}`);
  }

  console.log(`[VER_AUTH] Palabra clave actualizada para ${safeId}: ${cleanCode ? `"${cleanCode}"` : '(desactivada)'}`);
  return {
    success: true,
    deviceId: safeId,
    passcode: cleanCode,
    updatedAt: now
  };
}

/**
 * Valida acceso a /expl/ver mediante una palabra clave única (passcode)
 */
function authenticateVerPasscode(passcode) {
  if (!passcode) return null;
  const cleanCode = String(passcode).trim().toLowerCase();
  if (!cleanCode) return null;

  // 1. Comprobar primero en carpetas de dispositivos (fuente de verdad dinámica: credentials_ver.json)
  const targetDir = getDatasetDir();
  const devicesDir = path.join(targetDir, 'devices');
  if (fs.existsSync(devicesDir)) {
    try {
      const folders = fs.readdirSync(devicesDir);
      for (const folder of folders) {
        const credPath = path.join(devicesDir, folder, 'credentials_ver.json');
        if (fs.existsSync(credPath)) {
          try {
            const data = JSON.parse(fs.readFileSync(credPath, 'utf8'));
            if (data && data.passcode && String(data.passcode).trim().toLowerCase() === cleanCode) {
              return {
                username: data.username || cleanCode,
                deviceId: data.deviceId || folder
              };
            }
          } catch (e) {}
        }
      }
    } catch (e) {}
  }

  // 2. Comprobar en archivo central de cuentas si existe campo passcode
  const centralPath = getCentralAccountsFilePath();
  if (fs.existsSync(centralPath)) {
    try {
      const centralAccounts = JSON.parse(fs.readFileSync(centralPath, 'utf8'));
      for (const [userKey, acc] of Object.entries(centralAccounts)) {
        if (acc && acc.passcode && String(acc.passcode).trim().toLowerCase() === cleanCode) {
          return {
            username: userKey,
            deviceId: acc.deviceId
          };
        }
      }
    } catch (e) {}
  }

  // 3. Fallback a mapeo estático solo si el dispositivo no tiene passcode sobrescrito dinámicamente
  if (DEVICE_PASSCODES[cleanCode] && !hasDynamicPasscodeOverride(DEVICE_PASSCODES[cleanCode])) {
    return {
      username: cleanCode,
      deviceId: DEVICE_PASSCODES[cleanCode]
    };
  }

  return null;
}

/**
 * Genera el token de sesión criptográfico para una cuenta validada
 */
function createVerSessionToken(deviceId, username) {
  return crypto.createHmac('sha256', VER_SESSION_SECRET)
    .update(`${deviceId}:${username}`)
    .digest('hex');
}

/**
 * Valida que un token corresponda al par deviceId/username
 */
function verifyVerSessionToken(token, deviceId, username) {
  if (!token || !deviceId || !username) return false;
  const expected = createVerSessionToken(deviceId, username);
  return token === expected;
}

module.exports = {
  getOrCreateDeviceVerCredentials,
  getDeviceVerPasscode,
  setDeviceVerPasscode,
  authenticateVerUser,
  authenticateVerPasscode,
  createVerSessionToken,
  verifyVerSessionToken,
  VER_SESSION_SECRET,
  DEVICE_PASSCODES
};
