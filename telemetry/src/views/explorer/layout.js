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
    <button type="button" id="btnCompressionQueue" class="btn-compression-queue" onclick="openCompressionModal()" title="Ver cola y progreso de compresion de videos" aria-label="Cola de compresion de videos">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <polygon points="23 7 16 12 23 17 23 7"></polygon>
        <rect x="1" y="5" width="15" height="14" rx="2" ry="2"></rect>
      </svg>
      <span id="compressionBadgeCount" class="compression-badge">0</span>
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

  <!-- Modal de Cola y Progreso de Compresion de Videos -->
  <div id="videoCompressionModal" class="modal-overlay" onclick="if(event.target === this) closeCompressionModal()">
    <div class="modal-card" style="max-width:680px; width:94%; max-height:88vh; display:flex; flex-direction:column;">
      <div class="modal-header">
        <div class="bottom-sheet-handle"></div>
        <div style="display:flex; justify-content:space-between; align-items:center; width:100%; gap:12px;">
          <div class="modal-title">Compresion de Videos (1080p H.264)</div>
          <button type="button" class="modal-close" onclick="closeCompressionModal()">&times;</button>
        </div>
      </div>
      <div id="videoCompressionModalBody" class="modal-body" style="padding:18px 20px; display:flex; flex-direction:column; gap:16px; overflow-y:auto; flex:1;">
        <div style="text-align:center; color:#9ca3af; padding:24px;">Cargando estado de compresion...</div>
      </div>
    </div>
  </div>

  <script>
    (function() {
      let compPollTimer = null;

      function formatCompBytes(bytes) {
        if (bytes === null || bytes === undefined || isNaN(bytes)) return 'N/A';
        if (bytes <= 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return (bytes / Math.pow(k, i)).toFixed(i >= 3 ? 2 : 1) + ' ' + sizes[i];
      }

      function formatCompDuration(sec) {
        if (sec === null || sec === undefined || isNaN(sec) || sec < 0) return 'Calculando...';
        const s = Math.floor(sec);
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const rem = s % 60;
        if (h > 0) return h + 'h ' + String(m).padStart(2, '0') + 'm ' + String(rem).padStart(2, '0') + 's';
        return m + 'm ' + String(rem).padStart(2, '0') + 's';
      }

      function escapeHtml(str) {
        return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      }

      function updateCompressionBadge(data) {
        const btn = document.getElementById('btnCompressionQueue');
        const badge = document.getElementById('compressionBadgeCount');
        if (!btn || !badge || !data) return;
        const total = (data.pendingCount || 0) + (data.activeJob ? 1 : 0);
        if (total > 0) {
          badge.textContent = total > 99 ? '99+' : String(total);
          badge.style.display = 'inline-flex';
        } else {
          badge.style.display = 'none';
        }
        if (data.activeJob) {
          btn.classList.add('is-active');
        } else {
          btn.classList.remove('is-active');
        }
      }

      function renderCompressionModal(data) {
        const body = document.getElementById('videoCompressionModalBody');
        if (!body) return;
        const stats = data.stats || {};
        const active = data.activeJob;
        const pending = Array.isArray(data.pendingQueue) ? data.pendingQueue : [];

        let html = '<div class="comp-kpi-grid">' +
          '<div class="comp-kpi-card"><div class="comp-kpi-label">En Cola</div><div class="comp-kpi-value" style="color:#38bdf8;">' + (data.pendingCount || 0) + '</div></div>' +
          '<div class="comp-kpi-card"><div class="comp-kpi-label">Convertidos</div><div class="comp-kpi-value" style="color:#34d399;">' + (stats.completedCount || 0) + '</div></div>' +
          '<div class="comp-kpi-card"><div class="comp-kpi-label">Ahorrado</div><div class="comp-kpi-value" style="color:#a78bfa;">' + formatCompBytes(stats.totalSavedBytes || 0) + '</div></div>' +
          '<div class="comp-kpi-card"><div class="comp-kpi-label">Disco Libre</div><div class="comp-kpi-value">' + formatCompBytes(stats.freeDiskBytes) + '</div></div>' +
        '</div>';

        html += '<div><div class="comp-section-title">Convirtiendo Ahora</div>';
        if (active) {
          const pct = Math.min(100, Math.max(0, Number(active.progressPct || 0)));
          html += '<div class="comp-active-card">' +
            '<div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px;">' +
              '<div style="min-width:0; flex:1;">' +
                '<div class="comp-queue-name">' + escapeHtml(active.filename) + '</div>' +
                '<div class="comp-queue-dev">' + escapeHtml(active.deviceId) + ' | ' + formatCompBytes(active.originalSizeBytes) + (active.speed ? ' | Vel: ' + escapeHtml(active.speed) : '') + '</div>' +
              '</div>' +
              '<div style="font-size:1rem; font-weight:800; color:#34d399; font-family:monospace;">' + pct.toFixed(1) + '%</div>' +
            '</div>' +
            '<div class="comp-progress-track"><div class="comp-progress-fill" style="width:' + pct + '%;"></div></div>' +
            '<div class="comp-time-row">' +
              '<span>Transcurrido: <strong>' + formatCompDuration(active.elapsedSeconds) + '</strong></span>' +
              '<span>Restante est.: <strong>' + formatCompDuration(active.etaSeconds) + '</strong></span>' +
            '</div>' +
          '</div>';
        } else {
          html += '<div style="background:#111827; border:1px solid #1f2937; border-radius:10px; padding:14px; color:#9ca3af; font-size:0.84rem;">No hay ningun video convirtiendose en este momento.</div>';
        }
        html += '</div>';

        html += '<div><div class="comp-section-title">Pendientes por Convertir (' + (data.pendingCount || 0) + ')</div>';
        if (pending.length > 0) {
          html += '<div class="comp-queue-list">';
          for (let i = 0; i < pending.length; i++) {
            const item = pending[i];
            html += '<div class="comp-queue-row">' +
              '<div style="min-width:0; flex:1;">' +
                '<div class="comp-queue-name">' + (i + 1) + '. ' + escapeHtml(item.filename) + '</div>' +
                '<div class="comp-queue-dev">' + escapeHtml(item.deviceId) + '</div>' +
              '</div>' +
              '<div class="comp-queue-size">' + formatCompBytes(item.originalSizeBytes) + '</div>' +
            '</div>';
          }
          if ((data.pendingCount || 0) > pending.length) {
            html += '<div style="padding:10px 12px; text-align:center; font-size:0.78rem; color:#9ca3af;">... y ' + ((data.pendingCount || 0) - pending.length) + ' video(s) mas en cola</div>';
          }
          html += '</div>';
        } else {
          html += '<div style="background:#111827; border:1px solid #1f2937; border-radius:10px; padding:14px; color:#9ca3af; font-size:0.84rem;">No hay videos pendientes en la cola.</div>';
        }
        html += '</div>';

        body.innerHTML = html;
      }

      function fetchCompressionQueue(renderModal) {
        fetch('/api/expl/compression-queue', { credentials: 'same-origin' })
          .then(r => r.ok ? r.json() : null)
          .then(data => {
            if (!data || !data.success) return;
            updateCompressionBadge(data);
            if (renderModal) renderCompressionModal(data);
          })
          .catch(() => {});
      }

      window.openCompressionModal = function() {
        const modal = document.getElementById('videoCompressionModal');
        if (!modal) return;
        modal.classList.add('active');
        fetchCompressionQueue(true);
        if (compPollTimer) clearInterval(compPollTimer);
        compPollTimer = setInterval(() => fetchCompressionQueue(true), 3000);
      };

      window.closeCompressionModal = function() {
        const modal = document.getElementById('videoCompressionModal');
        if (modal) modal.classList.remove('active');
        if (compPollTimer) {
          clearInterval(compPollTimer);
          compPollTimer = null;
        }
      };

      document.addEventListener('DOMContentLoaded', function() {
        fetchCompressionQueue(false);
        setInterval(() => {
          const modal = document.getElementById('videoCompressionModal');
          if (!modal || !modal.classList.contains('active')) {
            fetchCompressionQueue(false);
          }
        }, 30000);
      });
    })();
  </script>

  <script>
${scriptsHtml}
  </script>
</body>
</html>`;
}

module.exports = {
  renderLayout
};
