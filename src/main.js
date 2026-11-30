// src/main.js
// Ponto de Entrada da Aplicação e Roteamento de Telas - Vando Motos Locadora LTDA

import { createLoginScreen, isAuthenticated, getCurrentOperator, openOperatorSwitch } from './js/components/loginScreen.js';
import { state } from './js/state.js';
window.state = state;
import { renderDashboard } from './js/components/dashboard.js';
import { renderLoans } from './js/components/loans.js';
import { renderInstallments } from './js/components/installments.js';
import { renderRenegotiation } from './js/components/renegotiation.js';
import { renderClients } from './js/components/clients.js';
import { renderReports } from './js/components/reports.js';
import { renderSettings } from './js/components/settings.js';
import { createPaymentModal } from './js/components/paymentModal.js';
import { createClientModal } from './js/components/clientModal.js';
import { createReceiptModal } from './js/components/receiptModal.js';
import { createPixModal } from './js/pix.js';
import { createCashRegisterModal } from './js/components/cashRegisterModal.js';
import { createSearchOverlay, openSearch, closeSearch } from './js/components/searchBar.js';
import { createClientStatementModal } from './js/components/clientStatementModal.js';
import { createLoanManageModals } from './js/components/loanManageModal.js';
import { formatDateForInput } from './js/utils.js';
import { generateMonthlyReportPDF, generateClientReportPDF, openMonthlyReportModal, openAdvancedReportPdfModal, generateExecutiveReportPDF } from './js/components/pdfExport.js';
import { decodePromissorySigningToken, renderPublicSigningPortal } from './js/components/publicSignPortal.js';

// Desativa restauração automática de rolagem do navegador para que a página sempre inicie no topo
if ('scrollRestoration' in history) {
  history.scrollRestoration = 'manual';
}
window.scrollTo(0, 0);
document.documentElement.scrollTop = 0;
document.body.scrollTop = 0;

window.addEventListener('pageshow', () => {
  window.scrollTo(0, 0);
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
});

// Callback exportado disparado após autenticação bem-sucedida pelo PIN
export function onAuthSuccess() {
  updateBrandDisplay();
  updateOperatorDisplay();
  navigateToTab('dashboard');
  window.scrollTo(0, 0);
}
export const onLoginSuccess = onAuthSuccess;

// Verificação de Acesso Público para Assinatura Digital de Nota Promissória pelo Cliente
const urlParams = new URLSearchParams(window.location.search);
const signToken = urlParams.get('sign') || urlParams.get('assinar');
const isPublicSigningMode = !!signToken;

if (isPublicSigningMode) {
  const decodedData = decodePromissorySigningToken(signToken);
  if (decodedData) {
    const appEl = document.getElementById('app');
    if (appEl) appEl.style.display = 'none';

    let portalEl = document.getElementById('public-portal-root');
    if (!portalEl) {
      portalEl = document.createElement('div');
      portalEl.id = 'public-portal-root';
      portalEl.className = 'public-portal-root';
      document.body.appendChild(portalEl);
    }
    renderPublicSigningPortal(portalEl, decodedData);
  } else {
    alert('O link de assinatura digital é inválido ou está expirado. Por favor, solicite um novo link à Vando Motos Locadora.');
  }
} else {
  // Inicializa a tela de login por PIN antes de qualquer outra inicialização
  createLoginScreen(onAuthSuccess);
}

let currentTab = 'dashboard';
let currentTabOptions = {};

// Inicializa os Modais Globais
createPaymentModal();
createClientModal();
createReceiptModal();
createPixModal();
createCashRegisterModal();
createSearchOverlay();
createClientStatementModal();
createLoanManageModals();

let navTransitionTimeout = null;
let navEnterTimeout = null;

// Roteamento de Abas
export function navigateToTab(tabName, options = {}) {
  currentTab = tabName;
  currentTabOptions = options;

  const contentView = document.getElementById('main-content-view');
  const titleEl = document.getElementById('top-page-title');
  const subtitleEl = document.getElementById('top-page-subtitle');

  // Atualiza botões ativos na Sidebar e no Mobile Nav
  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.bottom-nav-item[data-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  // Fecha a gaveta mobile se estiver aberta
  closeMobileDrawer();

  const renderContent = () => {
    // Limpa o conteúdo anterior e classes de transição
    contentView.innerHTML = '';
    contentView.classList.remove('page-transition-exit');

    // Força rolagem para o topo absoluto (0, 0) ao renderizar a aba
    window.scrollTo(0, 0);
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;

    // Renderiza a tela selecionada
    switch (tabName) {
      case 'dashboard':
        titleEl.textContent = 'Painel Geral';
        subtitleEl.textContent = 'Vando motos locadora LTDA • Acompanhamento em tempo real';
        contentView.appendChild(renderDashboard());
        break;

      case 'loans':
        titleEl.textContent = 'Simular & Empréstimos';
        subtitleEl.textContent = 'Simulador de parcelas e emissão de contratos & promissórias';
        contentView.appendChild(renderLoans(options));
        break;

      case 'installments':
        titleEl.textContent = 'Parcelas & Cobrança';
        subtitleEl.textContent = 'Recebimentos, baixas, PIX Copia e Cola e WhatsApp';
        contentView.appendChild(renderInstallments(options));
        break;

      case 'renegotiation':
        titleEl.textContent = 'Renegociação de Dívidas';
        subtitleEl.textContent = 'Agrupar parcelas em atraso em um novo contrato formal';
        contentView.appendChild(renderRenegotiation(options.clientId));
        break;

      case 'clients':
        titleEl.textContent = 'Gestão de Clientes';
        subtitleEl.textContent = 'Cadastro de clientes, limites e histórico financeiro';
        contentView.appendChild(renderClients(options));
        break;

      case 'reports':
        titleEl.textContent = 'Relatórios Financeiros';
        subtitleEl.textContent = 'Indicadores de receita, inadimplência e evolução do capital';
        contentView.appendChild(renderReports());
        break;

      case 'settings':
        titleEl.textContent = 'Configurações do Sistema';
        subtitleEl.textContent = 'Vando motos locadora LTDA • CNPJ 28.623.431-0001-23 • Chave PIX e backups';
        contentView.appendChild(renderSettings());
        break;

      default:
        titleEl.textContent = 'Painel Geral';
        subtitleEl.textContent = 'Acompanhamento financeiro';
        contentView.appendChild(renderDashboard());
        break;
    }

    updateOverdueBadge();

    // Animação de entrada
    contentView.classList.add('page-transition-enter');
    void contentView.offsetHeight;
    requestAnimationFrame(() => {
      contentView.classList.add('page-transition-active');
      contentView.classList.remove('page-transition-enter');

      if (navEnterTimeout) clearTimeout(navEnterTimeout);
      navEnterTimeout = setTimeout(() => {
        contentView.classList.remove('page-transition-active');
      }, 300);
    });
  };

  if (navTransitionTimeout) {
    clearTimeout(navTransitionTimeout);
    navTransitionTimeout = null;
  }

  // Executa animação de saída se houver conteúdo atual
  if (contentView && contentView.children.length > 0) {
    contentView.classList.remove('page-transition-enter', 'page-transition-active');
    contentView.classList.add('page-transition-exit');
    navTransitionTimeout = setTimeout(() => {
      renderContent();
    }, 150);
  } else if (contentView) {
    renderContent();
  }
}

export function refreshCurrentTab() {
  navigateToTab(currentTab, currentTabOptions);
}

export function updateBrandDisplay() {
  const settings = state.getSettings();
  const brandTitle = document.getElementById('display-brand-title');
  const footerBusiness = document.getElementById('footer-business-name');

  if (brandTitle) {
    brandTitle.textContent = 'Vando Motos';
  }
  if (footerBusiness && settings.businessName) {
    footerBusiness.textContent = settings.businessName;
  }
}

export function updateOperatorDisplay() {
  const op = getCurrentOperator();
  const sopName = document.getElementById('sidebar-operator-name');
  if (sopName && op) {
    const roleTag = op.role === 'collector' ? 'Cobrador' : 'Admin';
    sopName.textContent = `${op.name} (${roleTag})`;
  }
}

document.getElementById('btn-switch-operator-sidebar')?.addEventListener('click', () => {
  closeMobileDrawer();
  openOperatorSwitch();
});

function updateOverdueBadge() {
  const todayStr = formatDateForInput(new Date());
  const insts = state.getInstallments();
  const overdueCount = insts.filter(i => i.status !== 'paid' && i.status !== 'renegotiated' && i.dueDate < todayStr).length;

  const badge = document.getElementById('badge-overdue-count');
  const bottomBadge = document.getElementById('bottom-badge-overdue');

  if (badge) {
    if (overdueCount > 0) {
      badge.textContent = overdueCount;
      badge.style.display = 'inline-block';
    } else {
      badge.style.display = 'none';
    }
  }

  if (bottomBadge) {
    if (overdueCount > 0) {
      bottomBadge.textContent = overdueCount;
      bottomBadge.style.display = 'inline-block';
    } else {
      bottomBadge.style.display = 'none';
    }
  }
}

// ============================================================
// Controle de Scroll Lock e Efeito Blur no Fundo (Robusto & Leve)
// ============================================================
const sidebar = document.getElementById('app-sidebar');
const backdrop = document.getElementById('sidebar-backdrop');
const mobileToggleBtn = document.getElementById('mobile-toggle-btn');
const closeSidebarBtn = document.getElementById('btn-close-sidebar');

export function updateScrollLockState() {
  const isDrawerOpen = sidebar && sidebar.classList.contains('open');
  const hasActiveModal = !!document.querySelector('.modal-overlay.active, .global-search-overlay.active, .scanner-modal-overlay.active, .sig-modal-overlay.active');

  // Adiciona / remove classes de efeito visual
  if (isDrawerOpen) {
    document.body.classList.add('drawer-open');
  } else {
    document.body.classList.remove('drawer-open');
  }

  if (hasActiveModal) {
    document.body.classList.add('modal-open');
  } else {
    document.body.classList.remove('modal-open');
  }

  // Trava a rolagem do documento apenas quando houver drawer ou modal aberto
  if (isDrawerOpen || hasActiveModal) {
    document.documentElement.classList.add('scroll-locked');
    document.body.classList.add('scroll-locked');
  } else {
    document.documentElement.classList.remove('scroll-locked');
    document.body.classList.remove('scroll-locked');
  }
}

export function openMobileDrawer() {
  if (!sidebar || !backdrop) return;
  sidebar.classList.add('open');
  backdrop.classList.add('open');
  updateScrollLockState();
}

export function closeMobileDrawer() {
  if (!sidebar || !backdrop) return;
  sidebar.classList.remove('open');
  backdrop.classList.remove('open');
  updateScrollLockState();
}

// Aliases para compatibilidade
export const lockBodyScroll = () => updateScrollLockState();
export const unlockBodyScroll = () => updateScrollLockState();
window.lockBodyScroll = lockBodyScroll;
window.unlockBodyScroll = unlockBodyScroll;
window.openMobileDrawer = openMobileDrawer;
window.closeMobileDrawer = closeMobileDrawer;
window.updateScrollLockState = updateScrollLockState;

// Event listeners do menu mobile
if (mobileToggleBtn) {
  mobileToggleBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openMobileDrawer();
  });
}

if (closeSidebarBtn) {
  closeSidebarBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeMobileDrawer();
  });
}

if (backdrop) {
  backdrop.addEventListener('click', (e) => {
    e.preventDefault();
    closeMobileDrawer();
  });

  // Previne arrastar a tela através do backdrop vazio
  backdrop.addEventListener('touchmove', (e) => {
    e.preventDefault();
  }, { passive: false });
}

// Fecha ao pressionar ESC
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (sidebar && sidebar.classList.contains('open')) {
      closeMobileDrawer();
    }
  }
});

// Observador para modais: monitora APENAS elementos modais (NUNCA observa atributos do body para evitar loop)
const modalObserver = new MutationObserver(() => {
  updateScrollLockState();
});

// Registra modais já existentes
document.querySelectorAll('.modal-overlay, .global-search-overlay, .scanner-modal-overlay, .sig-modal-overlay').forEach(modal => {
  modalObserver.observe(modal, { attributes: true, attributeFilter: ['class'] });
});

// Se novos modais forem anexados ao body dinamicamente, registra-os no observer
const bodyChildObserver = new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    for (const node of mutation.addedNodes) {
      if (node.nodeType === 1 && (
        node.classList.contains('modal-overlay') || 
        node.classList.contains('global-search-overlay') ||
        node.classList.contains('scanner-modal-overlay') ||
        node.classList.contains('sig-modal-overlay')
      )) {
        modalObserver.observe(node, { attributes: true, attributeFilter: ['class'] });
        updateScrollLockState();
      }
    }
  }
});
bodyChildObserver.observe(document.body, { childList: true });

// Previne arrastar o fundo fora do card do modal (sem interferir na rolagem interna)
document.addEventListener('touchmove', (e) => {
  if (e.target && (
    e.target.classList.contains('modal-overlay') || 
    e.target.classList.contains('global-search-overlay') ||
    e.target.classList.contains('scanner-modal-overlay') ||
    e.target.classList.contains('sig-modal-overlay')
  )) {
    if (!e.target.closest('.modal-card, .scanner-modal-card, .sig-modal-card, .global-search-card')) {
      e.preventDefault();
    }
  }
}, { passive: false });

// Listeners de Navegação (Sidebar)
document.querySelectorAll('.nav-item').forEach(btn => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    closeMobileDrawer();
    navigateToTab(tab);
  });
});

// Listeners de Navegação (Barra Inferior Mobile)
document.querySelectorAll('.bottom-nav-item[data-tab]').forEach(btn => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    navigateToTab(tab);
  });
});

document.getElementById('btn-bottom-more')?.addEventListener('click', () => {
  openMobileDrawer();
});

// Atalhos do Cabeçalho Superior
document.getElementById('btn-header-search')?.addEventListener('click', () => {
  openSearch();
});

document.getElementById('btn-header-caixa')?.addEventListener('click', () => {
  if (window.openCashRegisterModal) {
    window.openCashRegisterModal();
  }
});

document.getElementById('btn-header-quick-sim')?.addEventListener('click', () => {
  navigateToTab('loans');
});

document.getElementById('btn-header-quick-client')?.addEventListener('click', () => {
  window.openClientModal();
});

// Registra funções globais de janela
window.navigateToTab = navigateToTab;
window.refreshCurrentTab = refreshCurrentTab;
window.updateBrandDisplay = updateBrandDisplay;
window.updateOperatorDisplay = updateOperatorDisplay;
window.onAuthSuccess = onAuthSuccess;
window.onLoginSuccess = onAuthSuccess;
window.openSearch = openSearch;
window.closeSearch = closeSearch;
window.generateMonthlyReportPDF = generateMonthlyReportPDF;
window.generateClientReportPDF = generateClientReportPDF;
window.openMonthlyReportModal = openMonthlyReportModal;
window.openAdvancedReportPdfModal = openAdvancedReportPdfModal;
window.generateExecutiveReportPDF = generateExecutiveReportPDF;

// Observa mudanças de estado para atualizar badges
state.subscribe(() => {
  updateOverdueBadge();
});

// Atualiza a tela automaticamente quando a nuvem entrega alterações novas (sem interromper modais/digitação)
state.onCloudSync(() => {
  const hasOpenModal = !!document.querySelector('.modal-overlay.active');
  const activeTag = document.activeElement?.tagName?.toLowerCase();
  const isTyping = activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select';
  if (!hasOpenModal && !isTyping && !isPublicSigningMode && isAuthenticated()) {
    const prevScroll = window.scrollY;
    refreshCurrentTab();
    if (prevScroll > 0) {
      setTimeout(() => window.scrollTo(0, prevScroll), 180);
    }
  }
});

// Versão da Aplicação e Gestão de Cache PWA
const CURRENT_APP_VERSION = '3.2.7';
try {
  const lastVersion = localStorage.getItem('vando_app_version');
  if (lastVersion !== CURRENT_APP_VERSION) {
    if ('caches' in window) {
      caches.keys().then((keys) => {
        keys.forEach((k) => {
          if (!k.includes('vando-gemini-v8')) {
            caches.delete(k);
          }
        });
      });
    }
    localStorage.setItem('vando_app_version', CURRENT_APP_VERSION);
  }
} catch (e) {
  console.warn('Verificação de versão:', e);
}

// Utilitário global para forçar limpeza completa do cache e recarga limpa
window.forceCleanAppUpdate = async () => {
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const r of regs) await r.unregister();
    }
  } catch (e) {
    console.error('Erro ao limpar cache:', e);
  }
  window.location.href = window.location.origin + window.location.pathname + '?fresh=' + Date.now();
};

// Registra Service Worker (PWA para Celular e Computador) com Auto-Update
if ('serviceWorker' in navigator) {
  let swReg = null;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).then((reg) => {
      swReg = reg;
      // Ativa imediatamente caso já exista um SW aguardando
      if (reg.waiting && navigator.serviceWorker.controller) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
      // Força verificação imediata de nova versão no servidor
      reg.update().catch(() => {});

      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (newWorker) {
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              // Notifica o novo SW para assumir o controle imediatamente
              newWorker.postMessage({ type: 'SKIP_WAITING' });
            }
          });
        }
      });
    }).catch(err => {
      console.log('SW registration error:', err);
    });
  });

  // Quando o PWA volta para o primeiro plano, verifica atualização e sincroniza da nuvem
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      if (swReg) swReg.update().catch(() => {});
      if (!isPublicSigningMode && isAuthenticated()) {
        state.syncFromSupabase().catch(() => {});
      }
    }
  });

  // Verificação periódica em abas que permanecem abertas por muito tempo
  setInterval(() => {
    if (swReg && document.visibilityState === 'visible') {
      swReg.update().catch(() => {});
    }
  }, 60000);

  // Quando um Service Worker existente é substituído por uma nova versão, recarrega automaticamente
  const hadController = !!navigator.serviceWorker.controller;
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !refreshing && !isPublicSigningMode) {
      refreshing = true;
      window.location.reload();
    }
  });
}

// Inicialização: Só entra no dashboard se já estiver autenticado na sessão atual.
// Caso contrário, o dashboard só será aberto quando o PIN correto for inserido.
if (!isPublicSigningMode && isAuthenticated()) {
  onAuthSuccess();
}
