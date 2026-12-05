/**
 * Shell maestro de presentación para el Explorador de Telemetría
 */
const { getExplorerStyles } = require('./styles');

function renderLayout({
  title,
  headerTitleHtml,
  headerActionHtml = '',
  topNavBreadcrumbsHtml = '',
  contentHtml = '',
  scriptsHtml = ''
}) {
  const styles = getExplorerStyles();

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} - Explorador NLP</title>
  <link rel="icon" href="https://trendy.sytes.net/favicon.ico" type="image/x-icon">
  <link rel="shortcut icon" href="https://trendy.sytes.net/favicon.ico">
  <link rel="icon" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>📱</text></svg>">
  <script src="/socket.io/socket.io.js"></script>
  <style>
${styles}
  </style>
</head>
<body>
  <div class="navbar-fixed">
    <a href="/expl/logout" id="presenceLogoutBtn" class="btn-status-logout offline" title="Estado del Dispositivo (Clic para Salir)"><span class="status-dot"></span><span id="presenceStatusText">Offline</span></a>
    <button type="button" id="btnConnectionHistory" class="btn-conn-history" onclick="openConnectionHistoryModal()" title="Ver historial de conexiones y desconexiones" style="display:none;">Historial</button>
    <button type="button" id="btnPresenceAlerts" class="btn-conn-history" onclick="togglePresenceAlerts()" title="Activar/desactivar alertas de sonido y notificacion" style="display:none;">Alertas: OFF</button>
    <div class="nav-breadcrumbs">
      ${topNavBreadcrumbsHtml}
    </div>
    <button type="button" id="btnManageVerUser" class="btn-ver-user" onclick="openVerUserModal()" title="Gestionar usuario y palabra clave de acceso en /expl/ver" aria-label="Gestionar usuario Web Media" style="display:none;">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path>
        <circle cx="9" cy="7" r="4"></circle>
        <path d="M22 21v-2a4 4 0 0 0-3-3.87"></path>
        <path d="M16 3.13a4 4 0 0 1 0 7.75"></path>
      </svg>
    </button>
  </div>

  <div class="container">

    <div class="header">
      <div>
        <div class="header-title">${headerTitleHtml}</div>
        <div class="header-subtitle">Explorador Dataset NLP — Visualización Jerárquica</div>
      </div>
      <div>
        ${headerActionHtml}
      </div>
    </div>

    ${contentHtml}

  </div>

  <div class="footer-quote">
    &quot;La justicia y la injusticia son meras palabras; lo que para uno es crimen, para otro es virtud.&quot; <span>— Marco Aurelio</span>
  </div>

  <!-- Media Preview Unified Modal (Global para todos los subniveles de archivos) -->
  <div id="mediaPreviewModal" class="modal-overlay" onclick="if(event.target === this) closeMediaPreview()">
    <div class="modal-card" style="max-width:880px; width:94%; max-height:90vh; display:flex; flex-direction:column;">
      <div class="modal-header">
        <div class="bottom-sheet-handle"></div>
        <div style="display:flex; justify-content:space-between; align-items:center; width:100%; gap:12px;">
          <div class="modal-title" id="mediaPreviewTitle" style="min-width:0; flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
            👁️ Vista Previa de Archivo
          </div>
          <button type="button" class="modal-close" onclick="closeMediaPreview()">✕</button>
        </div>
      </div>
      <div class="modal-body" id="mediaPreviewBody" style="display:flex; justify-content:center; align-items:center; min-height:220px; background:#0b0f19; padding:16px; overflow-y:auto; flex:1;">
      </div>
      <div id="mediaPreviewFooter" style="background:#151d30; border-top:1px solid #1f2937; padding:12px 20px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
        <div id="mediaPreviewMeta" style="font-size:0.8rem; color:#9ca3af; font-family:monospace;">
          ⚡ Streaming progresivo activo (HTTP 206)
        </div>
        <div>
          <a id="mediaPreviewDownloadBtn" href="#" download target="_blank" class="btn" style="background:#059669; font-size:0.82rem; padding:8px 16px; text-decoration:none; display:inline-flex; align-items:center; gap:8px;">
            ⬇ Descargar Archivo a PC
          </a>
        </div>
      </div>
    </div>
  </div>

  <div class="modal-overlay" id="sysModal" onclick="if(event.target === this) closeSystemModal()">
    <div class="modal-card">
      <div class="modal-header">
        <div class="bottom-sheet-handle"></div>
        <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
          <div class="modal-title" id="modalTitle">🚀 Inicios de App Registrados</div>
          <button type="button" class="modal-close" onclick="closeSystemModal()">✕</button>
        </div>
      </div>
      <div class="modal-body" id="modalBody"></div>
    </div>
  </div>

  <div class="modal-overlay" id="connectionHistoryModal" onclick="if(event.target === this) closeConnectionHistoryModal()">
    <div class="modal-card" style="max-width:520px; width:92%;">
      <div class="modal-header">
        <div class="bottom-sheet-handle"></div>
        <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
          <div class="modal-title">Registro de Conexiones</div>
          <button type="button" class="modal-close" onclick="closeConnectionHistoryModal()">✕</button>
        </div>
      </div>
      <div class="modal-body" id="connectionHistoryList" style="max-height:65vh; overflow-y:auto;">
        <div style="color:#9ca3af; font-size:0.88rem; text-align:center; padding:18px;">Sin registros de conexion recientes.</div>
      </div>
    </div>
  </div>

  <div class="modal-overlay" id="verUserModal" onclick="if(event.target === this) closeVerUserModal()">
    <div class="modal-card" style="max-width:520px; width:92%;">
      <div class="modal-header">
        <div class="bottom-sheet-handle"></div>
        <div style="display:flex; justify-content:space-between; align-items:center; width:100%;">
          <div class="modal-title">Gestionar Usuario Web Media</div>
          <button type="button" class="modal-close" onclick="closeVerUserModal()">✕</button>
        </div>
      </div>
      <div class="modal-body" style="padding:20px; display:flex; flex-direction:column; gap:16px;">
        <div style="background:#0b0f19; border:1px solid #1f2937; border-radius:10px; padding:12px 14px;">
          <div style="font-size:0.75rem; color:#9ca3af; text-transform:uppercase; font-weight:700; letter-spacing:0.04em;">Dispositivo</div>
          <div id="verUserDeviceId" style="font-family:monospace; font-size:0.88rem; color:#e5e7eb; margin-top:4px; word-break:break-all;">-</div>
        </div>

        <div style="background:#0b0f19; border:1px solid #1f2937; border-radius:10px; padding:12px 14px; display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
          <div>
            <div style="font-size:0.75rem; color:#9ca3af; text-transform:uppercase; font-weight:700; letter-spacing:0.04em;">Portal Web Media</div>
            <div style="font-size:0.84rem; color:#38bdf8; margin-top:2px; font-family:monospace;">/expl/ver</div>
          </div>
          <a href="/expl/ver" target="_blank" class="btn btn-secondary" style="font-size:0.78rem; padding:6px 12px;">Abrir /expl/ver</a>
        </div>

        <div>
          <label for="verPasscodeInput" style="display:block; font-size:0.82rem; font-weight:700; color:#d1d5db; margin-bottom:6px;">
            Palabra clave de acceso (unica por dispositivo)
          </label>
          <div style="display:flex; gap:8px;">
            <input
              type="text"
              id="verPasscodeInput"
              class="search-input"
              placeholder="Ej: gardeliano"
              autocomplete="off"
              spellcheck="false"
              style="min-width:0; flex:1; font-family:monospace;"
              onkeydown="if(event.key==='Enter'){ event.preventDefault(); saveVerPasscode(); }"
            />
            <button type="button" id="btnCopyVerPasscode" class="btn btn-secondary" onclick="copyVerPasscode()" style="padding:8px 12px; font-size:0.82rem;">Copiar</button>
          </div>
          <div style="font-size:0.76rem; color:#9ca3af; margin-top:6px;">
            Al ingresar esta palabra clave en <strong>/expl/ver</strong> se mostrara unicamente el contenido de este dispositivo. Sin espacios, minimo 3 caracteres.
          </div>
        </div>

        <div id="verUserFeedback" style="display:none; padding:10px 12px; border-radius:8px; font-size:0.83rem; font-weight:600;"></div>

        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; border-top:1px solid #1f2937; padding-top:14px;">
          <button type="button" id="btnClearVerPasscode" class="btn btn-secondary" onclick="clearVerPasscode()" style="font-size:0.82rem; color:#f87171; border-color:rgba(239,68,68,0.35);">
            Quitar acceso
          </button>
          <div style="display:flex; gap:8px;">
            <button type="button" class="btn btn-secondary" onclick="closeVerUserModal()" style="font-size:0.82rem;">Cancelar</button>
            <button type="button" id="btnSaveVerPasscode" class="btn" onclick="saveVerPasscode()" style="font-size:0.82rem; background:#9333ea;">Guardar</button>
          </div>
        </div>
      </div>
    </div>
  </div>

  <script>
${scriptsHtml}
  </script>
</body>
</html>`;
}

module.exports = {
  renderLayout
};
