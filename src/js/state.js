// src/js/state.js
// Gerenciamento de Estado, Persistência Local (LocalStorage) e Nuvem (Supabase / PostgreSQL)

import { generateId, formatDateForInput, addDays, addMonths, formatDate, formatBRL, toLocalDateObj, DEFAULT_WHATSAPP_STAGE_TEMPLATES } from './utils.js';
import { calculateAmortizationSchedule, calculateLateCharges, extractPaymentBreakdown, getLoanLateOptions } from './finance.js';
import { isSupabaseConfigured, pullAllFromSupabase, pushAllToSupabase, setupRealtimeSync, deleteClientFromSupabase, deleteLoanFromSupabase, wipeAllFromSupabase } from './supabaseClient.js';

const STORAGE_KEY = 'vandomotos_data_v1';

// Estrutura inicial padrão - Vando Motos Locadora LTDA
const DEFAULT_SETTINGS = {
  businessName: 'Vando motos locadora LTDA',
  creditorCpfCnpj: '28.623.431-0001-23',
  creditorCity: 'PORTO VELHO RONDONIA',
  pixKey: '28.623.431-0001-23',
  pixType: 'CPF/CNPJ',
  pixHolder: 'Vando motos locadora LTDA',
  defaultPenaltyRate: 2.0, // 2% multa
  defaultDailyRate: 0.1,   // 0.1% mora ao dia
  defaultLateFeeMode: 'standard', // 'standard' | 'daily_compound'
  defaultLateDailyDivisor: 30,    // Divisor diário s/ total (Total ÷ 30 ao dia)
  defaultInterestRate: 20.0, // 20% juros padrão Seu Vando
  defaultInterestType: 'interest_only', // Modalidade Padrão Seu Vando (Só Juros com Rolagem Mensal)
  whatsappTemplate: DEFAULT_WHATSAPP_STAGE_TEMPLATES.dueToday,
  whatsappTemplates: { ...DEFAULT_WHATSAPP_STAGE_TEMPLATES },
  operators: [],
  geminiApiKey: ''
};

class StateManager {
  constructor() {
    this.data = {
      clients: [],
      loans: [],
      installments: [],
      cashFlows: [],
      auditLogs: [],
      deletedEntities: { clients: {}, loans: {}, installments: {}, cashFlows: {} },
      lastSyncedAt: null,
      settings: { ...DEFAULT_SETTINGS }
    };
    this.listeners = [];
    this.syncListeners = [];
    this.isSyncing = false;
    this._pendingPush = false;
    this._needsRetryPush = false;
    this._pushPromise = null;
    this._syncPromise = null;
    this.load();
    this.initSupabaseSync();
  }

  _ensureDeletedStructure() {
    if (!this.data.deletedEntities || typeof this.data.deletedEntities !== 'object') {
      this.data.deletedEntities = { clients: {}, loans: {}, installments: {}, cashFlows: {} };
    }
    for (const kind of ['clients', 'loans', 'installments', 'cashFlows']) {
      if (!this.data.deletedEntities[kind] || typeof this.data.deletedEntities[kind] !== 'object') {
        this.data.deletedEntities[kind] = {};
      }
    }
    return this.data.deletedEntities;
  }

  _markDeleted(kind, id, deletedAt = new Date().toISOString()) {
    if (!id) return;
    const del = this._ensureDeletedStructure();
    del[kind][id] = deletedAt;
    const entries = Object.entries(del[kind]);
    if (entries.length > 500) {
      entries.sort((a, b) => (a[1] > b[1] ? 1 : -1));
      del[kind] = Object.fromEntries(entries.slice(-500));
    }
  }

  _mergeDeletedEntities(localDel = {}, remoteDel = {}) {
    const merged = { clients: {}, loans: {}, installments: {}, cashFlows: {} };
    for (const kind of ['clients', 'loans', 'installments', 'cashFlows']) {
      const map = { ...(remoteDel[kind] || {}) };
      for (const [id, ts] of Object.entries(localDel[kind] || {})) {
        if (!map[id] || ts > map[id]) map[id] = ts;
      }
      const entries = Object.entries(map);
      if (entries.length > 500) {
        entries.sort((a, b) => (a[1] > b[1] ? 1 : -1));
        merged[kind] = Object.fromEntries(entries.slice(-500));
      } else {
        merged[kind] = map;
      }
    }
    return merged;
  }

  getActiveOperatorInfo() {
    try {
      const raw = sessionStorage.getItem('vandomotos_current_operator');
      if (raw) return JSON.parse(raw);
    } catch (e) {}
    return { id: 'admin', name: 'Administrador', role: 'admin' };
  }

  logAudit(action, details, entityType = 'system', entityId = null) {
    const op = this.getActiveOperatorInfo();
    this.data.auditLogs = this.data.auditLogs || [];
    this.data.auditLogs.unshift({
      id: generateId('aud'),
      timestamp: new Date().toISOString(),
      operatorId: op.id || 'admin',
      operatorName: op.name || 'Administrador',
      operatorRole: op.role || 'admin',
      action,
      entityType,
      entityId,
      details
    });
    if (this.data.auditLogs.length > 500) {
      this.data.auditLogs = this.data.auditLogs.slice(0, 500);
    }
  }

  initSupabaseSync() {
    // Em modo de visualização pública (?sign=...), não sincroniza a carteira privada da empresa
    if (typeof window !== 'undefined' && window.location && window.location.search) {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('sign') || sp.get('assinar')) return;
    }
    if (isSupabaseConfigured()) {
      this._lastLocalSave = Date.now();
      setTimeout(() => {
        this.syncFromSupabase().catch(err => {
          console.warn('Sincronização inicial com Supabase:', err.message || err);
        });
      }, 800);

      setupRealtimeSync(() => {
        // Ignora ecos do próprio push local ou quando há alterações locais aguardando envio
        const timeSinceLastSave = Date.now() - (this._lastLocalSave || 0);
        if (this._pushPromise || this._pendingPush || timeSinceLastSave < 5000) {
          console.log('Realtime sync ignorado (edição/envio local recente)');
          return;
        }
        console.log('Atualização em tempo real recebida do Supabase, sincronizando...');
        this.syncFromSupabase().catch(console.error);
      });
    }
  }

  onCloudSync(listener) {
    this.syncListeners.push(listener);
    return () => {
      this.syncListeners = this.syncListeners.filter(l => l !== listener);
    };
  }

  _notifySyncListeners() {
    for (const listener of this.syncListeners) {
      try {
        listener(this.data);
      } catch (e) {}
    }
  }

  _flushPushQueue() {
    if (!isSupabaseConfigured()) return Promise.resolve();
    if (this._pushPromise) return this._pushPromise;

    this._pushPromise = (async () => {
      try {
        while (this._pendingPush || this._needsRetryPush) {
          if (this._syncPromise) {
            await this._syncPromise.catch(() => {});
          }
          this._pendingPush = false;
          this._needsRetryPush = false;
          this._lastLocalSave = Date.now();
          try {
            await pushAllToSupabase(this.data);
            this._lastLocalSave = Date.now();
          } catch (err) {
            this._needsRetryPush = true;
            console.warn('Erro ao enviar alteração para o Supabase:', err.message || err);
            break;
          }
        }
      } finally {
        this._pushPromise = null;
      }
    })();

    return this._pushPromise;
  }

  async syncFromSupabase() {
    if (typeof window !== 'undefined' && window.location && window.location.search) {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get('sign') || sp.get('assinar')) return;
    }
    if (!isSupabaseConfigured()) return;
    if (this._syncPromise) return this._syncPromise;

    this._syncPromise = (async () => {
      // Se há alterações locais pendentes de envio, garante o envio antes de puxar
      if (this._pushPromise) {
        await this._pushPromise.catch(() => {});
      }
      if (this._pendingPush || this._needsRetryPush) {
        await this._flushPushQueue();
      }

      this.isSyncing = true;
      try {
        const remote = await pullAllFromSupabase();

        const demoNames = ['BRUNO VASQUEZ CASTRO', 'Carlos Silva Santos', 'Mariana Souza Oliveira', 'Roberto Ferreira Dias'];
        const mergedDeleted = this._mergeDeletedEntities(this.data.deletedEntities, remote.deletedEntities);
        this.data.deletedEntities = mergedDeleted;

        const delClients = mergedDeleted.clients || {};
        const delLoans = mergedDeleted.loans || {};
        const delInsts = mergedDeleted.installments || {};
        const delCashFlows = mergedDeleted.cashFlows || {};

        // Filtra registros fictícios e excluídos (tombstones) dos dados remotos
        remote.clients = (remote.clients || []).filter(c => !demoNames.includes(c.name) && !delClients[c.id]);
        const remoteClientIds = new Set(remote.clients.map(c => c.id));
        remote.loans = (remote.loans || []).filter(l => !delLoans[l.id] && !delClients[l.clientId] && remoteClientIds.has(l.clientId));
        const remoteLoanIds = new Set(remote.loans.map(l => l.id));
        remote.installments = (remote.installments || []).filter(i => !delInsts[i.id] && !delLoans[i.loanId] && !delClients[i.clientId] && remoteLoanIds.has(i.loanId));

        // Filtra registros fictícios e excluídos dos dados locais
        this.data.clients = (this.data.clients || []).filter(c => !demoNames.includes(c.name) && !delClients[c.id]);
        const localClientIds = new Set(this.data.clients.map(c => c.id));
        this.data.loans = (this.data.loans || []).filter(l => !delLoans[l.id] && !delClients[l.clientId] && localClientIds.has(l.clientId));
        const localLoanIds = new Set(this.data.loans.map(l => l.id));
        this.data.installments = (this.data.installments || []).filter(i => !delInsts[i.id] && !delLoans[i.loanId] && !delClients[i.clientId] && localLoanIds.has(i.loanId));

        const isRemoteEmpty = remote.clients.length === 0;

        const mergeAuxiliaryData = () => {
          const cfMap = new Map();
          (this.data.cashFlows || []).forEach(cf => {
            if (!delCashFlows[cf.id]) cfMap.set(cf.id, cf);
          });
          (remote.cashFlows || []).forEach(cf => {
            if (!delCashFlows[cf.id]) cfMap.set(cf.id, cf);
          });
          this.data.cashFlows = Array.from(cfMap.values()).sort((a, b) => String(b.createdAt || b.date || '').localeCompare(String(a.createdAt || a.date || '')));

          const audMap = new Map();
          [...(remote.auditLogs || []), ...(this.data.auditLogs || [])].forEach(a => {
            if (a && a.id && !audMap.has(a.id)) audMap.set(a.id, a);
          });
          this.data.auditLogs = Array.from(audMap.values())
            .sort((a, b) => String(b.timestamp || '').localeCompare(String(a.timestamp || '')))
            .slice(0, 500);

          if (remote.settings) {
            this.data.settings = {
              ...DEFAULT_SETTINGS,
              ...this.data.settings,
              ...remote.settings,
              whatsappTemplates: {
                ...DEFAULT_WHATSAPP_STAGE_TEMPLATES,
                ...(remote.settings.whatsappTemplates || {})
              }
            };
          }
        };

        // Se a nuvem estiver vazia e os dados locais estiverem vazios:
        if (isRemoteEmpty && this.data.clients.length === 0) {
          this.data.clients = [];
          this.data.loans = [];
          this.data.installments = [];
          mergeAuxiliaryData();
          this.data.lastSyncedAt = new Date().toISOString();
          localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
          this.notify();
          this._notifySyncListeners();
          return;
        }

        // Se a nuvem estiver vazia, mas tivermos dados locais REAIS criados pelo usuário, envia para a nuvem
        if (isRemoteEmpty && this.data.clients.length > 0) {
          console.log('Enviando dados reais do usuário para a nuvem...');
          this._lastLocalSave = Date.now();
          await pushAllToSupabase(this.data);
          this._lastLocalSave = Date.now();
          this.data.lastSyncedAt = new Date().toISOString();
          localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
          return;
        }

        // Merge inteligente: para cada registro, mantém o mais recente (local vs remoto) por updatedAt
        const newerRecord = (local, remoteRec) => {
          if (!local) return remoteRec;
          if (!remoteRec) return local;
          const tLocal = new Date(local.updatedAt || local.createdAt || 0).getTime();
          const tRemote = new Date(remoteRec.updatedAt || remoteRec.createdAt || 0).getTime();
          return tRemote > tLocal ? remoteRec : local;
        };

        const prevSyncMs = this.data.lastSyncedAt ? new Date(this.data.lastSyncedAt).getTime() : 0;
        const shouldKeepLocalOnly = (rec) => {
          if (!prevSyncMs) return true; // Primeira sincronização após atualização: preserva offline local não tombstonado
          const tRec = new Date(rec.updatedAt || rec.createdAt || 0).getTime();
          return tRec > prevSyncMs;
        };

        let hasUnsyncedLocal = false;

        // Clientes: merge por updatedAt
        const localClientMap = Object.fromEntries((this.data.clients || []).map(c => [c.id, c]));
        const remoteClientMap = Object.fromEntries(remote.clients.map(c => [c.id, c]));
        const localOnlyClients = (this.data.clients || []).filter(lc => !remoteClientMap[lc.id] && shouldKeepLocalOnly(lc));
        if (localOnlyClients.length > 0) hasUnsyncedLocal = true;
        this.data.clients = [
          ...remote.clients.map(rc => newerRecord(localClientMap[rc.id], rc)),
          ...localOnlyClients
        ];

        // Empréstimos: merge por updatedAt
        const mergedClientIds = new Set(this.data.clients.map(c => c.id));
        const localLoanMap = Object.fromEntries((this.data.loans || []).map(l => [l.id, l]));
        const remoteLoanMap = Object.fromEntries(remote.loans.map(l => [l.id, l]));
        const localOnlyLoans = (this.data.loans || []).filter(
          ll => !remoteLoanMap[ll.id] && mergedClientIds.has(ll.clientId) && shouldKeepLocalOnly(ll)
        );
        if (localOnlyLoans.length > 0) hasUnsyncedLocal = true;
        this.data.loans = [
          ...remote.loans.map(rl => {
            const merged = newerRecord(localLoanMap[rl.id], rl);
            if (!merged.signature) {
              try {
                const savedSig = localStorage.getItem(`vando_signed_${merged.id}`);
                if (savedSig) {
                  const parsedSig = JSON.parse(savedSig);
                  merged.signature = parsedSig;
                  merged.signedAt = parsedSig.timestamp;
                  merged.signProtocol = parsedSig.protocol;
                }
              } catch (e) {}
            }
            return merged;
          }),
          ...localOnlyLoans
        ];

        // Parcelas: merge por updatedAt — crítico para não perder baixas ou edições locais
        const mergedLoanIds = new Set(this.data.loans.map(l => l.id));
        const localInstMap = Object.fromEntries((this.data.installments || []).map(i => [i.id, i]));
        const remoteInstMap = Object.fromEntries(remote.installments.map(i => [i.id, i]));
        const localOnlyInsts = (this.data.installments || []).filter(
          li => !remoteInstMap[li.id] && mergedLoanIds.has(li.loanId) && shouldKeepLocalOnly(li)
        );
        if (localOnlyInsts.length > 0) hasUnsyncedLocal = true;
        this.data.installments = [
          ...remote.installments.map(ri => newerRecord(localInstMap[ri.id], ri)),
          ...localOnlyInsts
        ];

        mergeAuxiliaryData();

        // Verifica se alguma edição local venceu a versão remota (precisa ser re-enviada)
        for (const rc of remote.clients) {
          const lc = localClientMap[rc.id];
          if (lc && new Date(lc.updatedAt || lc.createdAt || 0).getTime() > new Date(rc.updatedAt || rc.createdAt || 0).getTime()) {
            hasUnsyncedLocal = true;
            break;
          }
        }
        if (!hasUnsyncedLocal) {
          for (const rl of remote.loans) {
            const ll = localLoanMap[rl.id];
            if (ll && new Date(ll.updatedAt || ll.createdAt || 0).getTime() > new Date(rl.updatedAt || rl.createdAt || 0).getTime()) {
              hasUnsyncedLocal = true;
              break;
            }
          }
        }
        if (!hasUnsyncedLocal) {
          for (const ri of remote.installments) {
            const li = localInstMap[ri.id];
            if (li && new Date(li.updatedAt || li.createdAt || 0).getTime() > new Date(ri.updatedAt || ri.createdAt || 0).getTime()) {
              hasUnsyncedLocal = true;
              break;
            }
          }
        }

        this.data.lastSyncedAt = new Date().toISOString();
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
        this.notify();
        this._notifySyncListeners();

        if (hasUnsyncedLocal) {
          this._pendingPush = true;
          this._flushPushQueue();
        }
      } catch (err) {
        console.warn('Erro ao sincronizar com Supabase:', err);
      } finally {
        this.isSyncing = false;
        this._syncPromise = null;
      }
    })();

    return this._syncPromise;
  }

  async syncToSupabase() {
    if (!isSupabaseConfigured()) throw new Error('Supabase não está configurado.');
    this._lastLocalSave = Date.now();
    const res = await pushAllToSupabase(this.data);
    this._lastLocalSave = Date.now();
    return res;
  }

  persistLocalOnly() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
      this.notify();
    } catch (err) {
      console.error('Erro ao salvar dados localmente:', err);
    }
  }

  load() {
    try {
      let stored = localStorage.getItem(STORAGE_KEY);
      if (!stored) {
        stored = localStorage.getItem('credisys_data_v3');
      }

      const isWiped = localStorage.getItem('vandomotos_wiped') === 'true';

      if (stored) {
        this.data = JSON.parse(stored);
        this.data.settings = {
          ...DEFAULT_SETTINGS,
          ...(this.data.settings || {}),
          whatsappTemplates: {
            ...DEFAULT_WHATSAPP_STAGE_TEMPLATES,
            ...((this.data.settings && this.data.settings.whatsappTemplates) || {})
          }
        };
        if (!this.data.settings.businessName || this.data.settings.businessName.includes('CrediSys') || !this.data.settings.creditorCpfCnpj || this.data.settings.creditorCpfCnpj !== '28.623.431-0001-23') {
          this.data.settings.businessName = 'Vando motos locadora LTDA';
          this.data.settings.creditorCpfCnpj = '28.623.431-0001-23';
          this.data.settings.pixKey = '28.623.431-0001-23';
          this.data.settings.pixHolder = 'Vando motos locadora LTDA';
          this.data.settings.creditorCity = 'PORTO VELHO RONDONIA';
        }

        // Garante que arrays existam e elimina permanentemente resquícios de dados demo
        this.data.clients = this.data.clients || [];
        this.data.loans = this.data.loans || [];
        this.data.installments = this.data.installments || [];
        this.data.cashFlows = this.data.cashFlows || [];
        this.data.auditLogs = this.data.auditLogs || [];
        this._ensureDeletedStructure();

        const demoNames = ['BRUNO VASQUEZ CASTRO', 'Carlos Silva Santos', 'Mariana Souza Oliveira', 'Roberto Ferreira Dias'];
        if (this.data.clients.some(c => demoNames.includes(c.name))) {
          this.data.clients = this.data.clients.filter(c => !demoNames.includes(c.name));
          this.data.loans = this.data.loans.filter(l => this.data.clients.some(c => c.id === l.clientId));
          this.data.installments = this.data.installments.filter(i => this.data.clients.some(c => c.id === i.clientId));
        }

        if (isWiped) {
          this.data.clients = [];
          this.data.loans = [];
          this.data.installments = [];
          this.data.cashFlows = [];
        }

        // Reconcilia assinaturas digitais salvas no navegador
        if (this.data.loans && this.data.loans.length > 0) {
          this.data.loans.forEach(loan => {
            if (!loan.signature) {
              try {
                const savedSig = localStorage.getItem(`vando_signed_${loan.id}`);
                if (savedSig) {
                  loan.signature = JSON.parse(savedSig);
                  loan.signedAt = loan.signature.timestamp;
                  loan.signProtocol = loan.signature.protocol;
                }
              } catch (e) {}
            }
          });
        }

        // IMPORTANTE: Nunca empurra dados do LocalStorage para a nuvem no load() antes de sincronizar!
        this.persistLocalOnly();
      } else {
        // NUNCA carrega dados fictícios automaticamente. O sistema inicia sempre limpo.
        this.data = {
          clients: [],
          loans: [],
          installments: [],
          cashFlows: [],
          auditLogs: [],
          deletedEntities: { clients: {}, loans: {}, installments: {}, cashFlows: {} },
          lastSyncedAt: null,
          settings: { ...DEFAULT_SETTINGS }
        };
        this.persistLocalOnly();
      }
    } catch (err) {
      console.error('Erro ao carregar dados do LocalStorage:', err);
      this.data = {
        clients: [],
        loans: [],
        installments: [],
        cashFlows: [],
        auditLogs: [],
        deletedEntities: { clients: {}, loans: {}, installments: {}, cashFlows: {} },
        lastSyncedAt: null,
        settings: { ...DEFAULT_SETTINGS }
      };
    }
  }

  save() {
    try {
      this._lastLocalSave = Date.now(); // Marca timestamp do último save local para debounce do realtime
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
      this.notify();

      // Enfileira envio em segundo plano (nunca perde alterações mesmo durante syncFromSupabase)
      if (isSupabaseConfigured()) {
        this._pendingPush = true;
        this._flushPushQueue();
      }
    } catch (err) {
      console.error('Erro ao salvar dados no LocalStorage:', err);
    }
  }

  subscribe(listener) {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  notify() {
    for (const listener of this.listeners) {
      listener(this.data);
    }
  }

  // --- CLIENTES ---
  getClients() {
    return this.data.clients || [];
  }

  getClientById(id) {
    return this.data.clients.find(c => c.id === id);
  }

  saveClient(client) {
    localStorage.removeItem('vandomotos_wiped');
    const wasNew = !client.id;
    const nowIso = new Date().toISOString();
    let prevBlocked = false;
    if (wasNew) {
      client.id = generateId('cli');
      client.createdAt = nowIso;
      client.updatedAt = nowIso;
      this.data.clients.unshift(client);
      this.logAudit('CREATE_CLIENT', `Cliente cadastrado: ${client.name}`, 'client', client.id);
    } else {
      const idx = this.data.clients.findIndex(c => c.id === client.id);
      if (idx !== -1) {
        prevBlocked = !!this.data.clients[idx].blocked;
        this.data.clients[idx] = { ...this.data.clients[idx], ...client, updatedAt: nowIso };
        if (client.blocked !== undefined && client.blocked !== prevBlocked) {
          this.logAudit(
            client.blocked ? 'BLOCK_CLIENT' : 'UNBLOCK_CLIENT',
            `${client.name}: ${client.blocked ? (client.blockedReason || 'Bloqueado na lista de restrição') : 'Desbloqueado'}`,
            'client',
            client.id
          );
        } else {
          this.logAudit('UPDATE_CLIENT', `Cadastro atualizado: ${client.name}`, 'client', client.id);
        }
      }
    }
    this.save();
    return client;
  }

  getClientActiveExposure(clientId) {
    const client = this.getClientById(clientId) || {};
    const activeLoans = this.getLoans().filter(l => l.clientId === clientId && l.status === 'active');
    const openInstallments = this.getInstallments({ clientId }).filter(
      i => i.status !== 'paid' && i.status !== 'renegotiated'
    );
    const openPrincipal = openInstallments.reduce((acc, i) => acc + Number(i.amortizationAmount || i.installmentAmount || 0), 0);
    const openTotal = openInstallments.reduce((acc, i) => acc + Math.max(0, Number(i.installmentAmount || 0) - Number(i.paidAmount || 0)), 0);
    const creditLimit = Number(client.creditLimit || 0);
    const remainingLimit = Math.max(0, creditLimit - openTotal);
    return {
      activeLoansCount: activeLoans.length,
      openPrincipal: Math.round(openPrincipal * 100) / 100,
      openTotal: Math.round(openTotal * 100) / 100,
      creditLimit,
      remainingLimit: Math.round(remainingLimit * 100) / 100
    };
  }

  getClientScore(clientId) {
    const client = this.getClientById(clientId);
    const loans = this.getLoans().filter(l => l.clientId === clientId);
    const insts = this.getInstallments({ clientId });
    const todayStr = formatDateForInput();

    if (client && client.blocked) {
      return {
        score: 100,
        grade: 'D',
        label: 'Restrito / Bloqueado',
        color: '#f43f5e',
        stats: { paidOnTime: 0, paidLate: 0, overdueCount: 0, maxDaysOverdue: 0, completedLoans: 0, rolloverCount: 0, totalInsts: insts.length }
      };
    }

    if (loans.length === 0 && insts.length === 0) {
      return {
        score: null,
        grade: 'Novo',
        label: 'Sem Histórico',
        color: '#94a3b8',
        stats: { paidOnTime: 0, paidLate: 0, overdueCount: 0, maxDaysOverdue: 0, completedLoans: 0, rolloverCount: 0, totalInsts: 0 }
      };
    }

    let paidOnTime = 0;
    let paidLate = 0;
    let overdueCount = 0;
    let maxDaysOverdue = 0;
    let rolloverCount = 0;

    insts.forEach(i => {
      rolloverCount += Number(i.rolloverCount || 0);
      if (i.status === 'paid') {
        const paidDay = String(i.paidDate || '').split('T')[0];
        if (paidDay && i.dueDate && paidDay > i.dueDate) {
          paidLate++;
        } else {
          paidOnTime++;
        }
      } else if (i.status !== 'renegotiated' && i.dueDate && i.dueDate < todayStr) {
        overdueCount++;
        const parentLoan = this.getLoanById(i.loanId) || {};
        const lateOpts = getLoanLateOptions(parentLoan, this.data.settings);
        const charges = calculateLateCharges(
          i,
          new Date(),
          lateOpts.penaltyRate,
          lateOpts.dailyInterestRate,
          lateOpts
        );
        if (charges.daysOverdue > maxDaysOverdue) maxDaysOverdue = charges.daysOverdue;
      }
    });

    const completedLoans = loans.filter(l => l.status === 'paid').length;

    let score = 700;
    score += Math.min(200, paidOnTime * 25);
    score += Math.min(120, completedLoans * 40);
    score -= paidLate * 30;
    score -= rolloverCount * 12;
    score -= overdueCount * 120;
    score -= Math.min(250, maxDaysOverdue * 3);
    score = Math.max(50, Math.min(1000, Math.round(score)));

    let grade = 'B';
    let label = 'Bom Pagador';
    let color = '#10b981';

    if (score >= 820) {
      grade = 'A';
      label = 'Excelente';
      color = '#34d399';
    } else if (score >= 650) {
      grade = 'B';
      label = 'Bom Pagador';
      color = '#f5c518';
    } else if (score >= 450) {
      grade = 'C';
      label = 'Atenção';
      color = '#f59e0b';
    } else {
      grade = 'D';
      label = 'Alto Risco';
      color = '#f43f5e';
    }

    return {
      score,
      grade,
      label,
      color,
      stats: { paidOnTime, paidLate, overdueCount, maxDaysOverdue, completedLoans, rolloverCount, totalInsts: insts.length }
    };
  }

  async deleteClient(id, cascade = true) {
    const client = this.getClientById(id);
    const hasActiveLoans = this.data.loans.some(l => l.clientId === id && l.status === 'active');
    if (hasActiveLoans && !cascade) {
      throw new Error('Não é possível excluir um cliente com empréstimos ativos.');
    }

    const nowIso = new Date().toISOString();
    this._markDeleted('clients', id, nowIso);

    if (cascade) {
      const loanIds = this.data.loans.filter(l => l.clientId === id).map(l => l.id);
      loanIds.forEach(lid => this._markDeleted('loans', lid, nowIso));
      this.data.installments
        .filter(i => i.clientId === id || loanIds.includes(i.loanId))
        .forEach(i => this._markDeleted('installments', i.id, nowIso));

      this.data.loans = this.data.loans.filter(l => l.clientId !== id);
      this.data.installments = this.data.installments.filter(i => i.clientId !== id && !loanIds.includes(i.loanId));
    }

    this.data.clients = this.data.clients.filter(c => c.id !== id);
    this.logAudit('DELETE_CLIENT', `Cliente excluído: ${client ? client.name : id}`, 'client', id);

    this._lastLocalSave = Date.now();
    this.persistLocalOnly();

    if (isSupabaseConfigured()) {
      if (this._pushPromise) await this._pushPromise.catch(() => {});
      await deleteClientFromSupabase(id).catch(err => {
        console.warn('Erro ao excluir cliente no Supabase:', err);
      });
      this._pendingPush = true;
      await this._flushPushQueue();
    }
  }

  // --- EMPRÉSTIMOS ---
  getLoans() {
    return this.data.loans || [];
  }

  getLoanById(id) {
    return this.data.loans.find(l => l.id === id);
  }

  createLoan(loanData) {
    localStorage.removeItem('vandomotos_wiped');
    const client = this.getClientById(loanData.clientId);
    if (!client) throw new Error('Cliente não encontrado.');
    if (client.blocked) {
      throw new Error(`Cliente bloqueado para novos empréstimos: ${client.blockedReason || 'Lista de restrição.'}`);
    }

    const loanId = generateId('loan');
    const nowIso = new Date().toISOString();
    const scheduleResult = calculateAmortizationSchedule({
      principal: loanData.principal,
      interestRate: loanData.interestRate,
      interestType: loanData.interestType,
      periodicity: loanData.periodicity,
      installmentsCount: loanData.installmentsCount,
      startDate: loanData.startDate,
      firstPaymentDays: loanData.firstPaymentDays
    });

    const op = this.getActiveOperatorInfo();
    const newLoan = {
      id: loanId,
      clientId: loanData.clientId,
      principal: Number(loanData.principal),
      interestRate: Number(loanData.interestRate),
      interestType: loanData.interestType,
      periodicity: loanData.periodicity,
      installmentsCount: Number(loanData.installmentsCount),
      startDate: loanData.startDate,
      penaltyRate: Number(loanData.penaltyRate ?? this.data.settings.defaultPenaltyRate ?? 2.0),
      dailyInterestRate: Number(loanData.dailyInterestRate ?? this.data.settings.defaultDailyRate ?? 0.1),
      lateFeeMode: loanData.lateFeeMode || this.data.settings.defaultLateFeeMode || 'standard',
      lateDailyDivisor: Math.max(1, Number(loanData.lateDailyDivisor ?? this.data.settings.defaultLateDailyDivisor ?? 30)),
      totalPayable: scheduleResult.totalPayable,
      totalInterest: scheduleResult.totalInterest,
      status: 'active',
      notes: loanData.notes || '',
      disbursementMethod: loanData.disbursementMethod || 'PIX',
      guarantee: loanData.guarantee || null,
      guarantor: loanData.guarantor || null,
      attachments: [],
      operatorId: op.id,
      operatorName: op.name,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    // Cria as parcelas
    const newInstallments = scheduleResult.schedule.map(item => ({
      id: generateId('inst'),
      loanId: loanId,
      clientId: loanData.clientId,
      number: item.number,
      dueDate: item.dueDate,
      installmentAmount: item.installmentAmount,
      amortizationAmount: item.amortizationAmount,
      interestAmount: item.interestAmount,
      paidAmount: 0,
      paidDate: null,
      status: 'pending', // 'pending', 'paid', 'partial'
      paymentHistory: [],
      createdAt: nowIso,
      updatedAt: nowIso
    }));

    this.data.loans.unshift(newLoan);
    this.data.installments.push(...newInstallments);
    this.logAudit(
      'CREATE_LOAN',
      `Empréstimo de ${formatBRL(newLoan.principal)} (${newLoan.installmentsCount}x) p/ ${client.name} via ${newLoan.disbursementMethod}`,
      'loan',
      loanId
    );
    this.save();
    return newLoan;
  }

  updateLoan(id, updates = {}) {
    const loan = this.getLoanById(id);
    if (!loan) return null;

    Object.assign(loan, updates, { updatedAt: new Date().toISOString() });
    this.save();
    return loan;
  }

  updateLoanDetails(loanId, { principal, interestRate, interestType, lateFeeMode, lateDailyDivisor, notes, penaltyRate, dailyInterestRate, disbursementMethod, guarantee, guarantor, installmentDates = {} }) {
    const loan = this.getLoanById(loanId);
    if (!loan) throw new Error('Contrato não encontrado.');
    const nowIso = new Date().toISOString();

    const financialChanged =
      (principal !== undefined && Number(principal) !== Number(loan.principal)) ||
      (interestRate !== undefined && Number(interestRate) !== Number(loan.interestRate)) ||
      (interestType !== undefined && interestType !== loan.interestType);

    if (principal !== undefined) loan.principal = Math.max(0, Number(principal));
    if (interestRate !== undefined) loan.interestRate = Math.max(0, Number(interestRate));
    if (interestType !== undefined) loan.interestType = interestType;
    if (lateFeeMode !== undefined) loan.lateFeeMode = lateFeeMode;
    if (lateDailyDivisor !== undefined) loan.lateDailyDivisor = Math.max(1, Number(lateDailyDivisor || 30));
    if (notes !== undefined) loan.notes = notes;
    if (penaltyRate !== undefined) loan.penaltyRate = Math.max(0, Number(penaltyRate));
    if (dailyInterestRate !== undefined) loan.dailyInterestRate = Math.max(0, Number(dailyInterestRate));
    if (disbursementMethod !== undefined) loan.disbursementMethod = disbursementMethod;
    if (guarantee !== undefined) loan.guarantee = guarantee;
    if (guarantor !== undefined) loan.guarantor = guarantor;
    loan.updatedAt = nowIso;

    if (financialChanged) {
      const loanInsts = this.data.installments
        .filter(i => i.loanId === loanId && i.status !== 'renegotiated')
        .sort((a, b) => a.number - b.number);
      const openInsts = loanInsts.filter(i => i.status !== 'paid');
      const paidPrincipal = loanInsts
        .filter(i => i.status === 'paid')
        .reduce((s, i) => s + Number(i.amortizationAmount || 0), 0);
      const remainingPrincipal = Math.max(0, Number(loan.principal) - paidPrincipal);

      if (openInsts.length > 0) {
        const recalc = calculateAmortizationSchedule({
          principal: remainingPrincipal,
          interestRate: loan.interestRate,
          interestType: loan.interestType || 'interest_only',
          periodicity: loan.periodicity || 'monthly',
          installmentsCount: openInsts.length,
          startDate: loan.startDate
        });
        openInsts.forEach((inst, idx) => {
          const item = recalc.schedule[idx];
          if (item) {
            inst.amortizationAmount = item.amortizationAmount;
            inst.interestAmount = item.interestAmount;
            inst.installmentAmount = item.installmentAmount;
            inst.updatedAt = nowIso;
          }
        });
      }

      loan.totalInterest = Math.round(loanInsts.reduce((s, i) => s + Number(i.interestAmount || 0), 0) * 100) / 100;
      loan.totalPayable = Math.round(loanInsts.reduce((s, i) => s + Number(i.installmentAmount || 0), 0) * 100) / 100;
    }

    let updatedDatesCount = 0;
    Object.entries(installmentDates).forEach(([instId, newDue]) => {
      const inst = this.getInstallmentById(instId);
      if (inst && inst.loanId === loanId && inst.status !== 'paid' && newDue && inst.dueDate !== newDue) {
        inst.previousDueDate = inst.dueDate;
        inst.dueDate = newDue;
        inst.updatedAt = nowIso;
        updatedDatesCount++;
      }
    });

    const client = this.getClientById(loan.clientId);
    this.logAudit(
      'UPDATE_LOAN',
      `Contrato editado (${client ? client.name : loanId})${financialChanged ? ` • ${formatBRL(loan.principal)} (${loan.interestRate}%)` : ''}${updatedDatesCount ? ` • ${updatedDatesCount} vencimento(s) ajustado(s)` : ''}`,
      'loan',
      loanId
    );
    this.save();
    return loan;
  }

  settleLoanEarly(loanId, { discount = 0, paymentDate = formatDateForInput(), paymentMethod = 'PIX', notes = '' }) {
    const loan = this.getLoanById(loanId);
    if (!loan) throw new Error('Contrato não encontrado.');

    const openInsts = this.data.installments
      .filter(i => i.loanId === loanId && i.status !== 'paid' && i.status !== 'renegotiated')
      .sort((a, b) => a.number - b.number);

    if (openInsts.length === 0) throw new Error('Este contrato já não possui parcelas pendentes.');

    const nowIso = new Date().toISOString();
    const totalRemaining = openInsts.reduce((acc, i) => acc + Math.max(0, Number(i.installmentAmount) - Number(i.paidAmount || 0)), 0);
    const appliedDiscount = Math.min(Math.max(0, Number(discount || 0)), totalRemaining);
    let remainingDiscount = appliedDiscount;

    // Aplica o desconto das últimas parcelas para trás, mantendo os recebimentos exatamente iguais ao valor líquido recebido
    const perInstDiscount = {};
    for (let idx = openInsts.length - 1; idx >= 0; idx--) {
      const inst = openInsts[idx];
      const rem = Math.max(0, Number(inst.installmentAmount) - Number(inst.paidAmount || 0));
      const discHere = Math.min(rem, remainingDiscount);
      perInstDiscount[inst.id] = Math.round(discHere * 100) / 100;
      remainingDiscount = Math.max(0, remainingDiscount - discHere);
    }

    let totalCashReceived = 0;
    const op = this.getActiveOperatorInfo();

    openInsts.forEach(inst => {
      const rem = Math.max(0, Number(inst.installmentAmount) - Number(inst.paidAmount || 0));
      const discHere = perInstDiscount[inst.id] || 0;
      const cashHere = Math.max(0, Math.round((rem - discHere) * 100) / 100);
      totalCashReceived += cashHere;

      const receipt = {
        id: generateId('rec_settle'),
        date: paymentDate,
        amount: cashHere,
        discount: discHere,
        lateChargesPaid: 0,
        method: paymentMethod,
        operatorName: op.name,
        notes: notes || `Quitação antecipada integral do contrato${appliedDiscount > 0 ? ` (Desc. global: ${formatBRL(appliedDiscount)})` : ''}`
      };

      inst.paidAmount = Number(inst.paidAmount || 0) + cashHere;
      inst.paymentHistory = inst.paymentHistory || [];
      inst.paymentHistory.push(receipt);
      inst.status = 'paid';
      inst.paidDate = paymentDate;
      inst.paidMethod = paymentMethod;
      inst.paymentMethod = paymentMethod;
      inst.promisedDate = null;
      inst.promiseNote = '';
      inst.updatedAt = nowIso;
    });

    loan.status = 'paid';
    loan.settledEarlyDiscount = (Number(loan.settledEarlyDiscount || 0)) + appliedDiscount;
    loan.updatedAt = nowIso;

    const client = this.getClientById(loan.clientId);
    this.logAudit(
      'SETTLE_LOAN',
      `Quitação antecipada de ${openInsts.length} parcela(s) (${client ? client.name : loanId}) • Recebido ${formatBRL(totalCashReceived)}${appliedDiscount > 0 ? ` (Desc. ${formatBRL(appliedDiscount)})` : ''}`,
      'loan',
      loanId
    );
    this.save();
    return { loan, totalCashReceived, appliedDiscount, settledCount: openInsts.length };
  }

  addLoanAttachment(loanId, attachment) {
    const loan = this.getLoanById(loanId);
    if (!loan) throw new Error('Contrato não encontrado.');
    loan.attachments = loan.attachments || [];
    if (loan.attachments.length >= 8) {
      throw new Error('Limite máximo de 8 anexos por contrato atingido.');
    }
    const nowIso = new Date().toISOString();
    const item = {
      id: generateId('att'),
      category: attachment.category || 'Comprovante PIX',
      caption: attachment.caption || '',
      dataUrl: attachment.dataUrl,
      sizeKB: attachment.sizeKB || 0,
      createdAt: nowIso
    };
    loan.attachments.unshift(item);
    loan.updatedAt = nowIso;
    this.logAudit('ADD_ATTACHMENT', `Anexo (${item.category}) adicionado ao contrato ${loanId}`, 'loan', loanId);
    this.save();
    return item;
  }

  removeLoanAttachment(loanId, attachmentId) {
    const loan = this.getLoanById(loanId);
    if (!loan) return;
    loan.attachments = (loan.attachments || []).filter(a => a.id !== attachmentId);
    loan.updatedAt = new Date().toISOString();
    this.logAudit('REMOVE_ATTACHMENT', `Anexo removido do contrato ${loanId}`, 'loan', loanId);
    this.save();
  }

  markLoanSigned(loanId, signatureInfo = {}) {
    const loan = this.getLoanById(loanId);
    if (!loan) throw new Error('Contrato não encontrado.');
    const nowIso = new Date().toISOString();
    const dateFormatted = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'medium' }).format(new Date());
    const protocol = signatureInfo.protocol || `${signatureInfo.method === 'GOV.BR' ? 'GOVBR' : 'SIG'}-${Date.now().toString(36).toUpperCase()}`;

    const sigObj = {
      method: signatureInfo.method || 'GOV.BR',
      dataUrl: signatureInfo.dataUrl || '',
      protocol,
      timestamp: signatureInfo.timestamp || nowIso,
      dateFormatted: signatureInfo.dateFormatted || dateFormatted,
      notes: signatureInfo.notes || ''
    };

    loan.signature = sigObj;
    loan.signedAt = sigObj.timestamp;
    loan.signProtocol = protocol;
    loan.updatedAt = nowIso;

    try {
      localStorage.setItem(`vando_signed_${loan.id}`, JSON.stringify(sigObj));
    } catch (e) {}

    const client = this.getClientById(loan.clientId);
    this.logAudit(
      'SIGN_LOAN',
      `Contrato assinado (${sigObj.method}) • ${client ? client.name : loanId} • Prot: ${protocol}`,
      'loan',
      loanId
    );
    this.save();
    return loan;
  }

  updateInstallment(id, updates = {}) {
    const inst = this.getInstallmentById(id);
    if (!inst) return null;

    const nowIso = new Date().toISOString();
    const normalizedUpdates = { ...updates };
    if (normalizedUpdates.paidMethod !== undefined && normalizedUpdates.paymentMethod === undefined) {
      normalizedUpdates.paymentMethod = normalizedUpdates.paidMethod;
    } else if (normalizedUpdates.paymentMethod !== undefined && normalizedUpdates.paidMethod === undefined) {
      normalizedUpdates.paidMethod = normalizedUpdates.paymentMethod;
    }

    Object.assign(inst, normalizedUpdates, { updatedAt: nowIso });

    // Garante coerência entre Principal (amortização), Juros e Valor Total da Parcela
    const loan = this.getLoanById(inst.loanId);
    if (
      normalizedUpdates.amortizationAmount !== undefined ||
      normalizedUpdates.interestAmount !== undefined ||
      normalizedUpdates.installmentAmount !== undefined
    ) {
      if (
        normalizedUpdates.amortizationAmount !== undefined &&
        normalizedUpdates.interestAmount !== undefined &&
        normalizedUpdates.installmentAmount === undefined
      ) {
        inst.installmentAmount = Math.round((Number(inst.amortizationAmount) + Number(inst.interestAmount)) * 100) / 100;
      } else if (
        normalizedUpdates.installmentAmount !== undefined &&
        normalizedUpdates.amortizationAmount === undefined &&
        normalizedUpdates.interestAmount === undefined
      ) {
        const ratePct = Number(loan?.interestRate || 0);
        const totalAmt = Number(inst.installmentAmount || 0);
        if (ratePct > 0 && Number(loan?.installmentsCount || 1) === 1) {
          const calcPrincipal = Math.round((totalAmt / (1 + ratePct / 100)) * 100) / 100;
          inst.amortizationAmount = calcPrincipal;
          inst.interestAmount = Math.round((totalAmt - calcPrincipal) * 100) / 100;
        } else {
          const curInterest = Math.min(totalAmt, Number(inst.interestAmount || 0));
          inst.interestAmount = curInterest;
          inst.amortizationAmount = Math.round((totalAmt - curInterest) * 100) / 100;
        }
      }
    }

    // Atualiza status e totais do contrato pai a partir das parcelas
    if (loan) {
      const loanInstallments = this.data.installments.filter(i => i.loanId === inst.loanId && i.status !== 'renegotiated');
      if (
        normalizedUpdates.amortizationAmount !== undefined ||
        normalizedUpdates.interestAmount !== undefined ||
        normalizedUpdates.installmentAmount !== undefined
      ) {
        const sumPrincipal = Math.round(loanInstallments.reduce((s, i) => s + Number(i.amortizationAmount || 0), 0) * 100) / 100;
        const sumInterest = Math.round(loanInstallments.reduce((s, i) => s + Number(i.interestAmount || 0), 0) * 100) / 100;
        const sumTotal = Math.round(loanInstallments.reduce((s, i) => s + Number(i.installmentAmount || 0), 0) * 100) / 100;
        loan.principal = sumPrincipal;
        loan.totalInterest = sumInterest;
        loan.totalPayable = sumTotal;
        loan.updatedAt = nowIso;
      }

      const allPaid = loanInstallments.length > 0 && loanInstallments.every(i => i.status === 'paid');
      if (allPaid && loan.status !== 'paid') {
        loan.status = 'paid';
        loan.updatedAt = nowIso;
      } else if (!allPaid && loan.status === 'paid') {
        loan.status = 'active';
        loan.updatedAt = nowIso;
      }
    }

    this.save();
    return inst;
  }

  async deleteLoan(id) {
    const loan = this.getLoanById(id);
    const client = loan ? this.getClientById(loan.clientId) : null;
    const nowIso = new Date().toISOString();

    this._markDeleted('loans', id, nowIso);
    this.data.installments
      .filter(i => i.loanId === id)
      .forEach(i => this._markDeleted('installments', i.id, nowIso));

    this.data.loans = this.data.loans.filter(l => l.id !== id);
    this.data.installments = this.data.installments.filter(i => i.loanId !== id);
    this.logAudit('DELETE_LOAN', `Contrato excluído (${client ? client.name : id} • ${loan ? formatBRL(loan.principal) : ''})`, 'loan', id);

    this._lastLocalSave = Date.now();
    this.persistLocalOnly();

    if (isSupabaseConfigured()) {
      if (this._pushPromise) await this._pushPromise.catch(() => {});
      await deleteLoanFromSupabase(id).catch(err => {
        console.warn('Erro ao excluir empréstimo no Supabase:', err);
      });
      this._pendingPush = true;
      await this._flushPushQueue();
    }
  }

  async wipeAllData() {
    this.data.clients = [];
    this.data.loans = [];
    this.data.installments = [];
    this.data.cashFlows = [];
    this.data.deletedEntities = { clients: {}, loans: {}, installments: {}, cashFlows: {} };
    this.logAudit('WIPE_ALL', 'Todos os dados do sistema foram zerados', 'system', null);
    localStorage.setItem('vandomotos_wiped', 'true');
    this._lastLocalSave = Date.now();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    this.notify();

    if (isSupabaseConfigured()) {
      await wipeAllFromSupabase().catch(err => {
        console.warn('Erro ao zerar dados no Supabase:', err);
      });
    }
  }

  // --- PARCELAS E PAGAMENTOS ---
  getInstallments(filter = {}) {
    let list = this.data.installments || [];
    if (filter.loanId) {
      list = list.filter(i => i.loanId === filter.loanId);
    }
    if (filter.clientId) {
      list = list.filter(i => i.clientId === filter.clientId);
    }
    return list;
  }

  getInstallmentById(id) {
    return this.data.installments.find(i => i.id === id);
  }

  /**
   * Realiza o pagamento (total ou parcial) de uma parcela
   */
  payInstallment(installmentId, paymentInfo) {
    const inst = this.getInstallmentById(installmentId);
    if (!inst) throw new Error('Parcela não encontrada.');

    const nowIso = new Date().toISOString();
    const rawAmount = paymentInfo.amountPaid !== undefined ? paymentInfo.amountPaid : paymentInfo.paidAmount;
    const amountPaid = Number(rawAmount !== undefined ? rawAmount : inst.installmentAmount);
    const paymentDate = paymentInfo.paymentDate || paymentInfo.paidDate || formatDateForInput();
    const paymentMethod = paymentInfo.paymentMethod || paymentInfo.method || 'PIX';
    const notes = paymentInfo.notes || '';
    const discount = Number(paymentInfo.discount || 0);
    const lateChargesPaid = Number(paymentInfo.lateChargesPaid || 0);

    const currentPaid = Number(inst.paidAmount || 0);
    const newTotalPaid = currentPaid + amountPaid;
    const op = this.getActiveOperatorInfo();

    const receipt = {
      id: generateId('rec'),
      date: paymentDate,
      amount: amountPaid,
      discount,
      lateChargesPaid,
      method: paymentMethod,
      operatorName: op.name,
      notes
    };

    inst.paidAmount = newTotalPaid;
    inst.paymentHistory = inst.paymentHistory || [];
    inst.paymentHistory.push(receipt);
    inst.updatedAt = nowIso; // Marca timestamp para merge inteligente no Supabase

    // Se o valor pago cobriu o total da parcela (com tolerância de centavos)
    if (newTotalPaid + discount >= Number(inst.installmentAmount) - 0.01) {
      inst.status = 'paid';
      inst.paidDate = paymentDate;
      inst.paidMethod = paymentMethod;
      inst.paymentMethod = paymentMethod;
      inst.promisedDate = null;
      inst.promiseNote = '';
    } else {
      inst.status = 'partial';
      inst.paidMethod = paymentMethod;
      inst.paymentMethod = paymentMethod;
    }

    // Verifica se todas as parcelas do empréstimo foram pagas
    const loanInstallments = this.data.installments.filter(i => i.loanId === inst.loanId);
    const allPaid = loanInstallments.every(i => i.status === 'paid');
    const loan = this.getLoanById(inst.loanId);
    if (loan && allPaid) {
      loan.status = 'paid';
      loan.updatedAt = nowIso;
    }

    const client = this.getClientById(inst.clientId);
    this.logAudit(
      'PAY_INSTALLMENT',
      `Baixa Parcela #${inst.number} (${client ? client.name : inst.clientId}) • ${formatBRL(amountPaid)} (${paymentMethod})`,
      'installment',
      inst.id
    );
    this.save();
    return { installment: inst, receipt };
  }

  /**
   * Estornar pagamento de parcela
   */
  revertPayment(installmentId) {
    const inst = this.getInstallmentById(installmentId);
    if (!inst) return;
    const nowIso = new Date().toISOString();
    const client = this.getClientById(inst.clientId);
    inst.paidAmount = 0;
    inst.paidDate = null;
    inst.paidMethod = null;
    inst.paymentMethod = null;
    inst.status = 'pending';
    inst.paymentHistory = [];
    inst.updatedAt = nowIso;

    const loan = this.getLoanById(inst.loanId);
    if (loan && loan.status === 'paid') {
      loan.status = 'active';
      loan.updatedAt = nowIso;
    }

    this.logAudit(
      'REVERT_PAYMENT',
      `Estorno de baixa da Parcela #${inst.number} (${client ? client.name : inst.clientId})`,
      'installment',
      inst.id
    );
    this.save();
  }

  /**
   * Agenda ou limpa promessa de pagamento de uma parcela
   */
  setInstallmentPromise(installmentId, { promisedDate, promiseNote = '' }) {
    const inst = this.getInstallmentById(installmentId);
    if (!inst) throw new Error('Parcela não encontrada.');
    if (!promisedDate) throw new Error('Informe a data prometida para o pagamento.');

    const nowIso = new Date().toISOString();
    const op = this.getActiveOperatorInfo();
    const client = this.getClientById(inst.clientId);
    inst.promisedDate = promisedDate;
    inst.promiseNote = (promiseNote || '').trim();
    inst.promiseCreatedAt = nowIso;
    inst.promiseOperator = op.name;
    inst.updatedAt = nowIso;

    this.logAudit(
      'SET_PROMISE',
      `Promessa Parcela #${inst.number} (${client ? client.name : inst.clientId}) para ${formatDate(promisedDate)}${inst.promiseNote ? `: ${inst.promiseNote}` : ''}`,
      'installment',
      inst.id
    );
    this.save();
    return inst;
  }

  clearInstallmentPromise(installmentId) {
    const inst = this.getInstallmentById(installmentId);
    if (!inst) return;
    inst.promisedDate = null;
    inst.promiseNote = '';
    inst.promiseCreatedAt = null;
    inst.promiseOperator = null;
    inst.updatedAt = new Date().toISOString();
    this.save();
  }

  /**
   * Rolagem de Dívida / Renovação Contínua de Juros (Modelo Seu Vando)
   * O devedor quita os 20% de juros do ciclo (e encargos de mora se houver).
   * O valor principal permanece em aberto e a data de vencimento é prorrogada para o próximo mês.
   * Suporta também amortização parcial opcional do principal caso o devedor queira pagar a mais.
   */
  rollOverInstallment(installmentId, {
    amountPaid,
    paymentMethod = 'PIX',
    paymentDate = formatDateForInput(),
    newDueDate,
    notes = '',
    principalAmortization = 0,
    lateChargesPaid = 0
  }) {
    const inst = this.getInstallmentById(installmentId);
    if (!inst) throw new Error('Parcela não encontrada.');

    const loan = this.getLoanById(inst.loanId);
    if (!loan) throw new Error('Empréstimo não encontrado.');

    const amount = Number(amountPaid);
    if (amount <= 0) throw new Error('O valor dos juros pagos deve ser maior que zero.');

    const nowIso = new Date().toISOString();

    // Se nova data não foi informada, avança 1 ciclo (1 mês ou período correspondente)
    const rawNext = newDueDate || addMonths(inst.dueDate, 1);
    const nextDate = typeof rawNext === 'string' ? rawNext : formatDateForInput(rawNext);
    const op = this.getActiveOperatorInfo();

    const pAmort = Math.max(0, Number(principalAmortization || 0));
    const lCharges = Math.max(0, Number(lateChargesPaid || 0));
    const totalCollected = amount + pAmort;
    const baseInterestPaid = Math.max(0, Math.round((amount - lCharges) * 100) / 100);

    const rolloverReceipt = {
      id: generateId('rec_roll'),
      date: paymentDate,
      amount: totalCollected,
      interestPaid: baseInterestPaid,
      lateChargesPaid: lCharges,
      principalAmortized: pAmort,
      method: paymentMethod,
      operatorName: op.name,
      type: 'interest_rollover',
      notes: notes || `Rolagem de dívida. Juros de ${formatBRL(amount)} quitados.${pAmort > 0 ? ` Amortizou ${formatBRL(pAmort)} do capital.` : ''} Próximo vencimento: ${formatDate(nextDate)}.`
    };

    inst.paymentHistory = inst.paymentHistory || [];
    inst.paymentHistory.push(rolloverReceipt);

    // Contabiliza os juros recebidos nessa rolagem
    inst.rolloverInterestPaid = (Number(inst.rolloverInterestPaid) || 0) + amount;
    inst.rolloverCount = (Number(inst.rolloverCount) || 0) + 1;
    inst.previousDueDate = inst.dueDate;
    inst.dueDate = nextDate;
    inst.status = 'pending'; // Parcela renovada e ativa para o novo vencimento
    inst.promisedDate = null;
    inst.promiseNote = '';
    inst.updatedAt = nowIso; // Marca timestamp para merge inteligente

    // Se houve amortização parcial do principal, reduz o saldo devedor e recalcula juros do próximo ciclo
    if (pAmort > 0) {
      const currentPrincipal = inst.amortizationAmount !== undefined && inst.amortizationAmount !== null
        ? Number(inst.amortizationAmount)
        : Math.max(0, Number(inst.installmentAmount) - Number(inst.interestAmount || 0));
      const newPrincipal = Math.max(0, Math.round((currentPrincipal - pAmort) * 100) / 100);
      const ratePct = Number(loan.interestRate ?? 20);
      const newInterest = Math.round((newPrincipal * (ratePct / 100)) * 100) / 100;
      inst.amortizationAmount = newPrincipal;
      inst.interestAmount = newInterest;
      inst.installmentAmount = Math.round((newPrincipal + newInterest) * 100) / 100;

      const loanInsts = this.data.installments.filter(i => i.loanId === loan.id && i.status !== 'renegotiated');
      loan.principal = Math.round(loanInsts.reduce((s, i) => s + Number(i.amortizationAmount || 0), 0) * 100) / 100;
      loan.totalInterest = Math.round(loanInsts.reduce((s, i) => s + Number(i.interestAmount || 0), 0) * 100) / 100;
      loan.totalPayable = Math.round(loanInsts.reduce((s, i) => s + Number(i.installmentAmount || 0), 0) * 100) / 100;
      loan.updatedAt = nowIso;
    }

    if (loan.status === 'overdue') {
      loan.status = 'active';
      loan.updatedAt = nowIso;
    }

    const client = this.getClientById(inst.clientId);
    this.logAudit(
      'ROLLOVER_INSTALLMENT',
      `Rolagem Parcela #${inst.number} (${client ? client.name : inst.clientId}) • Juros ${formatBRL(amount)} -> Novo venc. ${formatDate(nextDate)}${pAmort > 0 ? ` (Amortizou ${formatBRL(pAmort)} do capital)` : ''}`,
      'installment',
      inst.id
    );
    this.save();
    return { installment: inst, receipt: rolloverReceipt };
  }

  /**
   * Indicadores de Rentabilidade e Lucro Real sobre Juros
   */
  getInterestProfitStats() {
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();
    const in30Days = addDays(now, 30);
    const in30DaysStr = formatDateForInput(in30Days);
    const todayStr = formatDateForInput(now);

    let capitalNaRua = 0;
    let jurosRecebidosMes = 0;
    let principalRecebidoMes = 0;
    let jurosHistoricoTotal = 0;
    let principalHistoricoTotal = 0;
    let jurosProjetados30Dias = 0;

    const allInstallments = this.data.installments || [];

    allInstallments.forEach(inst => {
      const isPaid = inst.status === 'paid' || inst.status === 'renegotiated';
      const instAmt = Number(inst.installmentAmount || 0);
      const remRatio = instAmt > 0 ? Math.max(0, (instAmt - Number(inst.paidAmount || 0)) / instAmt) : 0;
      const basePrincipal = inst.amortizationAmount !== undefined && inst.amortizationAmount !== null
        ? Number(inst.amortizationAmount)
        : Math.max(0, instAmt - Number(inst.interestAmount || 0));
      const pendingPrincipal = Math.round((basePrincipal * (inst.status === 'partial' ? remRatio : 1)) * 100) / 100;

      if (!isPaid) {
        capitalNaRua += pendingPrincipal;

        // Projeção dos próximos 30 dias
        if (inst.dueDate >= todayStr && inst.dueDate <= in30DaysStr) {
          jurosProjetados30Dias += Number(inst.interestAmount || 0);
        }
      }

      // Histórico de pagamentos (usa extração correta para rolagens com ou sem amortização parcial)
      if (inst.paymentHistory && inst.paymentHistory.length > 0) {
        inst.paymentHistory.forEach(rec => {
          const recDate = toLocalDateObj(rec.date || inst.paidDate || new Date());
          const isThisMonth = recDate.getMonth() === currentMonth && recDate.getFullYear() === currentYear;
          const bd = extractPaymentBreakdown(rec, inst);
          const recInterestAndLate = bd.interest + bd.lateCharges;

          jurosHistoricoTotal += recInterestAndLate;
          principalHistoricoTotal += bd.principal;

          if (isThisMonth) {
            jurosRecebidosMes += recInterestAndLate;
            principalRecebidoMes += bd.principal;
          }
        });
      }
    });

    // Rentabilidade real mensal (% sobre o capital na rua)
    const baseCapital = capitalNaRua > 0 ? capitalNaRua : (principalRecebidoMes > 0 ? principalRecebidoMes : 1);
    const rentabilidadeRealMensal = capitalNaRua > 0 ? ((jurosRecebidosMes / baseCapital) * 100) : 0;

    return {
      capitalNaRua,
      jurosRecebidosMes,
      principalRecebidoMes,
      totalRecebidoMes: jurosRecebidosMes + principalRecebidoMes,
      rentabilidadeRealMensal,
      jurosProjetados30Dias,
      jurosHistoricoTotal,
      principalHistoricoTotal
    };
  }

  /**
   * Extrato Financeiro Consolidado da Conta Corrente do Cliente
   * Gera o Livro Razão completo de débitos e créditos com cálculo dinâmico de saldo
   */
  getClientFinancialStatement(clientId) {
    const client = this.getClientById(clientId);
    if (!client) throw new Error('Cliente não encontrado.');

    const clientLoans = (this.data.loans || []).filter(l => l.clientId === clientId);
    const clientInsts = (this.data.installments || []).filter(i => i.clientId === clientId);

    let totalPrincipalEmprestado = 0;
    let totalAmortizado = 0;
    let totalJurosPagos = 0;
    let totalEncargosPagos = 0;
    let totalGeralPago = 0;

    clientLoans.forEach(l => {
      totalPrincipalEmprestado += Number(l.principal || 0);
    });

    const ledgerEntries = [];

    // 1. Lançamentos de Liberação de Empréstimos (Débito inicial do cliente)
    clientLoans.forEach(loan => {
      ledgerEntries.push({
        id: `loan_${loan.id}`,
        date: loan.startDate || loan.createdAt?.split('T')[0] || formatDateForInput(),
        title: `Contrato de Crédito #${loan.id.slice(-6)}`,
        type: 'loan_grant',
        description: `Liberação de principal: ${loan.installmentsCount}x de taxa ${loan.interestRate}%`,
        principalAmount: Number(loan.principal || 0),
        interestAmount: Number(loan.totalInterest || 0),
        amount: Number(loan.principal || 0),
        impact: +1
      });
    });

    // 2. Lançamentos de Pagamentos, Rolagens e Quitações
    clientInsts.forEach(inst => {
      if (inst.paymentHistory && inst.paymentHistory.length > 0) {
        inst.paymentHistory.forEach(rec => {
          const recAmount = Number(rec.amount || 0);
          totalGeralPago += recAmount;

          if (rec.type === 'interest_rollover') {
            totalJurosPagos += recAmount;
            ledgerEntries.push({
              id: rec.id,
              date: rec.date?.split('T')[0] || formatDateForInput(),
              title: `Rolagem de Dívida • Parcela #${inst.number}`,
              type: 'rollover',
              description: `Pagamento exclusivo de juros do ciclo (${rec.method || 'PIX'}). Principal prorrogado.`,
              amount: recAmount,
              impact: 0
            });
          } else {
            // Pagamento regular
            const instTotal = Number(inst.installmentAmount || 1);
            const instInterest = Number(inst.interestAmount || 0);
            const interestRatio = instTotal > 0 ? (instInterest / instTotal) : 0;
            const portionInterest = recAmount * interestRatio;
            const portionAmort = recAmount - portionInterest;

            totalJurosPagos += portionInterest;
            totalAmortizado += portionAmort;
            if (rec.lateChargesPaid) totalEncargosPagos += Number(rec.lateChargesPaid);

            ledgerEntries.push({
              id: rec.id,
              date: rec.date?.split('T')[0] || formatDateForInput(),
              title: `Pagamento • Parcela #${inst.number}`,
              type: 'payment',
              description: `${rec.method || 'PIX'} • Amortização: ${formatBRL(portionAmort)} | Juros: ${formatBRL(portionInterest)}${rec.discount ? ` | Desc: ${formatBRL(rec.discount)}` : ''}`,
              amount: recAmount,
              impact: -1
            });
          }
        });
      }
    });

    // Ordena o livro razão cronologicamente
    ledgerEntries.sort((a, b) => new Date(a.date) - new Date(b.date));

    // Saldo devedor atual (apenas parcelas não pagas)
    let saldoDevedorCapital = 0;
    let saldoDevedorTotalComJuros = 0;
    let parcelasAtrasadasQtd = 0;
    let parcelasPendentesQtd = 0;
    const todayStr = formatDateForInput();

    clientInsts.forEach(inst => {
      if (inst.status !== 'paid' && inst.status !== 'renegotiated') {
        const remaining = Number(inst.installmentAmount) - Number(inst.paidAmount || 0);
        saldoDevedorTotalComJuros += remaining;
        saldoDevedorCapital += Number(inst.amortizationAmount || remaining);
        if (inst.dueDate < todayStr) {
          parcelasAtrasadasQtd++;
        } else {
          parcelasPendentesQtd++;
        }
      }
    });

    // Próximo vencimento
    const upcomingInsts = clientInsts
      .filter(i => i.status !== 'paid' && i.status !== 'renegotiated' && i.dueDate >= todayStr)
      .sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate));
    const nextDueDate = upcomingInsts[0]?.dueDate || null;

    return {
      client,
      totalPrincipalEmprestado,
      totalAmortizado,
      totalJurosPagos,
      totalEncargosPagos,
      totalGeralPago,
      saldoDevedorCapital,
      saldoDevedorTotalComJuros,
      parcelasAtrasadasQtd,
      parcelasPendentesQtd,
      nextDueDate,
      ledgerEntries
    };
  }

  /**
   * Módulo de Renegociação de Dívidas
   * Agrupa parcelas vencidas/pendentes de um cliente em um novo contrato formal
   */
  renegotiateLoan({
    clientId,
    installmentIds = [],
    newPrincipal,
    interestRate = 0,
    interestType = 'simple',
    periodicity = 'monthly',
    installmentsCount = 1,
    startDate = formatDateForInput(),
    penaltyRate = 2.0,
    dailyInterestRate = 0.1,
    notes = ''
  }) {
    if (!clientId) throw new Error('Cliente obrigatório para renegociação.');
    if (!installmentIds.length) throw new Error('Nenhuma parcela selecionada para renegociação.');

    const client = this.getClientById(clientId);
    if (!client) throw new Error('Cliente não encontrado.');

    // 1. Marca as parcelas antigas selecionadas como renegociadas
    const nowIso = new Date().toISOString();
    const affectedLoanIds = new Set();

    installmentIds.forEach(id => {
      const inst = this.getInstallmentById(id);
      if (inst) {
        inst.status = 'renegotiated';
        inst.notes = (inst.notes ? inst.notes + ' | ' : '') + `Renegociada em ${formatDateForInput()}`;
        inst.updatedAt = nowIso;
        affectedLoanIds.add(inst.loanId);
      }
    });

    // Se todas as parcelas restantes do(s) empréstimo(s) original(is) foram encerradas
    affectedLoanIds.forEach(loanId => {
      const originalLoan = this.getLoanById(loanId);
      if (originalLoan) {
        const remaining = this.data.installments.filter(i => i.loanId === loanId && i.status !== 'paid' && i.status !== 'renegotiated');
        if (remaining.length === 0) {
          originalLoan.status = 'renegotiated';
          originalLoan.updatedAt = nowIso;
        }
      }
    });

    // 2. Calcula cronograma do novo empréstimo
    const schedule = calculateAmortizationSchedule({
      principal: Number(newPrincipal),
      interestRate: Number(interestRate),
      interestType,
      periodicity,
      installmentsCount: Number(installmentsCount),
      startDate
    });

    // 3. Cria o novo contrato formal
    const newLoan = {
      id: generateId('loan'),
      clientId,
      principal: Number(newPrincipal),
      interestRate: Number(interestRate),
      interestType,
      periodicity,
      installmentsCount: Number(installmentsCount),
      startDate,
      penaltyRate: Number(penaltyRate),
      dailyInterestRate: Number(dailyInterestRate),
      totalPayable: schedule.totalPayable,
      totalInterest: schedule.totalInterest,
      status: 'active',
      isRenegotiation: true,
      originalInstallmentIds: [...installmentIds],
      notes: notes || `Renegociação formal de ${installmentIds.length} parcela(s) - Vando Motos Locadora LTDA`,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    const scheduleRows = schedule.schedule || schedule.installments || [];
    const newInstallments = scheduleRows.map(item => ({
      id: generateId('inst'),
      loanId: newLoan.id,
      clientId,
      number: item.number,
      dueDate: item.dueDate,
      installmentAmount: item.installmentAmount,
      amortizationAmount: item.amortizationAmount,
      interestAmount: item.interestAmount,
      paidAmount: 0,
      paidDate: null,
      status: 'pending',
      paymentHistory: [],
      createdAt: nowIso,
      updatedAt: nowIso
    }));

    this.data.loans.unshift(newLoan);
    this.data.installments.push(...newInstallments);
    this.logAudit(
      'RENEGOTIATE',
      `Renegociação p/ ${client.name} • ${installmentIds.length} parcela(s) -> Novo saldo ${formatBRL(newPrincipal)} (${installmentsCount}x)`,
      'loan',
      newLoan.id
    );
    this.save();

    return { loan: newLoan, installments: newInstallments };
  }

  // --- FLUXO DE CAIXA REAL (ENTRADAS VS SAÍDAS) ---
  getCashFlows() {
    return this.data.cashFlows || [];
  }

  addCashFlow({ date = formatDateForInput(), type = 'outflow', category = 'Despesa', method = 'Dinheiro', amount, description = '' }) {
    const val = Number(amount);
    if (!val || val <= 0) throw new Error('Informe um valor maior que zero.');
    const op = this.getActiveOperatorInfo();
    this.data.cashFlows = this.data.cashFlows || [];
    const entry = {
      id: generateId('cf'),
      date,
      type, // 'outflow' | 'inflow'
      category,
      method,
      amount: val,
      description: description || category,
      operatorName: op.name,
      createdAt: new Date().toISOString()
    };
    this.data.cashFlows.unshift(entry);
    this.logAudit(
      'CASH_FLOW',
      `${type === 'outflow' ? 'Saída' : 'Entrada avulsa'} (${category} / ${method}): ${formatBRL(val)} - ${entry.description}`,
      'cashflow',
      entry.id
    );
    this.save();
    return entry;
  }

  deleteCashFlow(id) {
    this._markDeleted('cashFlows', id, new Date().toISOString());
    this.data.cashFlows = (this.data.cashFlows || []).filter(c => c.id !== id);
    this.logAudit('DELETE_CASH_FLOW', `Movimentação manual de caixa removida (${id})`, 'cashflow', id);
    this.save();
  }

  /**
   * Fechamento de Caixa Diário Completo (Entradas vs. Saídas e Saldo Líquido)
   */
  getCashRegisterReport(targetDate = formatDateForInput()) {
    const list = [];
    const outflows = [];
    const allMovements = [];

    let totalCollected = 0;
    let totalPixIn = 0;
    let totalCashIn = 0;
    let totalTransferIn = 0;
    let totalOtherIn = 0;

    let totalManualInflows = 0;
    let totalLoanOutflows = 0;
    let totalManualOutflows = 0;
    let totalCashOut = 0;
    let totalPixOut = 0;
    let totalTransferOut = 0;

    const allInstallments = this.data.installments || [];
    const allLoans = this.data.loans || [];
    const manualCashFlows = this.data.cashFlows || [];

    const classifyMethod = (rawMethod) => {
      const m = String(rawMethod || 'PIX').toUpperCase();
      if (m.includes('PIX')) return 'PIX';
      if (m.includes('DINHEIRO') || m.includes('ESPÉCIE')) return 'CASH';
      if (m.includes('TRANSF') || m.includes('TED') || m.includes('DOC')) return 'TRANSFER';
      return 'OTHER';
    };

    // 1. Entradas de Parcelas
    allInstallments.forEach(inst => {
      if (inst.paymentHistory && inst.paymentHistory.length > 0) {
        inst.paymentHistory.forEach(rec => {
          const recDateOnly = String(rec.date).split('T')[0];
          if (recDateOnly === targetDate) {
            const client = this.getClientById(inst.clientId) || { name: 'Cliente', phone: '' };
            const amount = Number(rec.amount || 0);
            totalCollected += amount;

            const mType = classifyMethod(rec.method);
            if (mType === 'PIX') totalPixIn += amount;
            else if (mType === 'CASH') totalCashIn += amount;
            else if (mType === 'TRANSFER') totalTransferIn += amount;
            else totalOtherIn += amount;

            const entryObj = {
              id: rec.id,
              receiptId: rec.id,
              flowType: 'inflow',
              source: 'installment',
              date: rec.date,
              installmentId: inst.id,
              installmentNumber: inst.number,
              loanId: inst.loanId,
              clientId: inst.clientId,
              clientName: client.name,
              clientPhone: client.phone,
              method: rec.method || 'PIX',
              amount,
              discount: rec.discount || 0,
              lateChargesPaid: rec.lateChargesPaid || 0,
              notes: rec.notes || ''
            };
            list.push(entryObj);
            allMovements.push(entryObj);
          }
        });
      }
    });

    // 2. Saídas por Empréstimos Liberados na Data (exclui renegociações onde não houve saída de dinheiro novo)
    allLoans.forEach(loan => {
      const loanStartOnly = String(loan.startDate || '').split('T')[0];
      if (loanStartOnly === targetDate && !loan.isRenegotiation && loan.disbursementMethod !== 'Sem Movimentação') {
        const client = this.getClientById(loan.clientId) || { name: 'Cliente', phone: '' };
        const amount = Number(loan.principal || 0);
        const method = loan.disbursementMethod || 'PIX';
        totalLoanOutflows += amount;

        const mType = classifyMethod(method);
        if (mType === 'PIX') totalPixOut += amount;
        else if (mType === 'CASH') totalCashOut += amount;
        else if (mType === 'TRANSFER') totalTransferOut += amount;

        const outObj = {
          id: `disb_${loan.id}`,
          flowType: 'outflow',
          source: 'loan_disbursement',
          date: loan.createdAt || loan.startDate,
          loanId: loan.id,
          clientId: loan.clientId,
          clientName: client.name,
          clientPhone: client.phone,
          method,
          amount,
          notes: `Liberação de Empréstimo (${loan.installmentsCount}x)`
        };
        outflows.push(outObj);
        allMovements.push(outObj);
      }
    });

    // 3. Movimentações Manuais de Caixa (Despesas, Sangrias, Aportes)
    manualCashFlows.forEach(cf => {
      const cfDateOnly = String(cf.date || '').split('T')[0];
      if (cfDateOnly === targetDate) {
        const amount = Number(cf.amount || 0);
        const mType = classifyMethod(cf.method);
        if (cf.type === 'inflow') {
          totalManualInflows += amount;
          if (mType === 'PIX') totalPixIn += amount;
          else if (mType === 'CASH') totalCashIn += amount;
          else if (mType === 'TRANSFER') totalTransferIn += amount;
          else totalOtherIn += amount;
        } else {
          totalManualOutflows += amount;
          if (mType === 'PIX') totalPixOut += amount;
          else if (mType === 'CASH') totalCashOut += amount;
          else if (mType === 'TRANSFER') totalTransferOut += amount;
        }

        const movObj = {
          id: cf.id,
          cashFlowId: cf.id,
          flowType: cf.type,
          source: 'manual',
          date: cf.createdAt || cf.date,
          clientName: cf.category || (cf.type === 'outflow' ? 'Saída' : 'Aporte'),
          clientPhone: '',
          method: cf.method || 'Dinheiro',
          amount,
          notes: cf.description || ''
        };
        if (cf.type === 'outflow') outflows.push(movObj);
        allMovements.push(movObj);
      }
    });

    list.sort((a, b) => (b.date > a.date ? 1 : -1));
    allMovements.sort((a, b) => (String(b.date) > String(a.date) ? 1 : -1));

    const totalInflows = totalCollected + totalManualInflows;
    const totalOutflows = totalLoanOutflows + totalManualOutflows;
    const netBalance = totalInflows - totalOutflows;
    const netCashInDrawer = totalCashIn - totalCashOut;

    return {
      date: targetDate,
      totalCollected,
      totalManualInflows,
      totalInflows,
      totalLoanOutflows,
      totalManualOutflows,
      totalOutflows,
      netBalance,
      netCashInDrawer,
      totalPix: totalPixIn,
      totalCash: totalCashIn,
      totalTransfer: totalTransferIn,
      totalOther: totalOtherIn,
      totalPixOut,
      totalCashOut,
      totalTransferOut,
      count: list.length,
      entries: list,
      outflows,
      allMovements
    };
  }

  /**
   * Previsão de Recebíveis (Próximos 7, 15, 30 dias) e Retorno de Capital
   */
  getReceivablesProjection() {
    const todayStr = formatDateForInput();
    const d7 = formatDateForInput(addDays(new Date(), 7));
    const d15 = formatDateForInput(addDays(new Date(), 15));
    const d30 = formatDateForInput(addDays(new Date(), 30));

    let overdueTotal = 0;
    let next7Days = 0;
    let next15Days = 0;
    let next30Days = 0;
    let next30Principal = 0;
    let next30Interest = 0;
    let totalOpenBalance = 0;

    (this.data.installments || []).forEach(inst => {
      if (inst.status === 'paid' || inst.status === 'renegotiated') return;
      const rem = Math.max(0, Number(inst.installmentAmount || 0) - Number(inst.paidAmount || 0));
      if (rem <= 0) return;
      totalOpenBalance += rem;

      const due = String(inst.dueDate || '').split('T')[0];
      if (!due) return;

      if (due < todayStr) {
        overdueTotal += rem;
      } else {
        if (due <= d7) next7Days += rem;
        if (due <= d15) next15Days += rem;
        if (due <= d30) {
          next30Days += rem;
          const totalInst = Number(inst.installmentAmount || 1);
          const ratio = totalInst > 0 ? rem / totalInst : 1;
          next30Principal += Number(inst.amortizationAmount || 0) * ratio;
          next30Interest += Number(inst.interestAmount || 0) * ratio;
        }
      }
    });

    let totalPrincipalDisbursed = 0;
    (this.data.loans || []).forEach(l => {
      if (!l.isRenegotiation) totalPrincipalDisbursed += Number(l.principal || 0);
    });

    return {
      overdueTotal: Math.round(overdueTotal * 100) / 100,
      next7Days: Math.round(next7Days * 100) / 100,
      next15Days: Math.round(next15Days * 100) / 100,
      next30Days: Math.round(next30Days * 100) / 100,
      next30Principal: Math.round(next30Principal * 100) / 100,
      next30Interest: Math.round(next30Interest * 100) / 100,
      totalOpenBalance: Math.round(totalOpenBalance * 100) / 100,
      totalPrincipalDisbursed: Math.round(totalPrincipalDisbursed * 100) / 100
    };
  }

  // --- OPERADORES & AUDITORIA ---
  getOperators() {
    return (this.data.settings && this.data.settings.operators) || [];
  }

  saveOperator(op) {
    const pinStr = String(op.pin || '').trim();
    if (!/^\d{4}$/.test(pinStr)) {
      throw new Error('O PIN do operador deve ter exatamente 4 dígitos numéricos.');
    }
    const list = [...this.getOperators()];
    const adminPin = localStorage.getItem('vandomotos_pin') || '1234';
    if (pinStr === adminPin && op.role !== 'admin') {
      throw new Error('Este PIN já é o PIN Mestre do Administrador.');
    }
    const duplicate = list.find(o => o.pin === pinStr && o.id !== op.id);
    if (duplicate) {
      throw new Error(`O PIN ${pinStr} já está em uso pelo operador ${duplicate.name}.`);
    }

    if (!op.id) {
      op.id = generateId('op');
      op.createdAt = new Date().toISOString();
      op.active = op.active !== false;
      list.push(op);
      this.logAudit('CREATE_OPERATOR', `Operador criado: ${op.name} (${op.role === 'admin' ? 'Admin' : 'Cobrador'})`, 'operator', op.id);
    } else {
      const idx = list.findIndex(o => o.id === op.id);
      if (idx !== -1) list[idx] = { ...list[idx], ...op };
      this.logAudit('UPDATE_OPERATOR', `Operador atualizado: ${op.name}`, 'operator', op.id);
    }

    this.saveSettings({ operators: list });
    return op;
  }

  deleteOperator(opId) {
    const list = this.getOperators();
    const target = list.find(o => o.id === opId);
    const nextList = list.filter(o => o.id !== opId);
    this.logAudit('DELETE_OPERATOR', `Operador removido: ${target ? target.name : opId}`, 'operator', opId);
    this.saveSettings({ operators: nextList });
  }

  getAuditLogs(limit = 100) {
    return (this.data.auditLogs || []).slice(0, limit);
  }

  // --- CONFIGURAÇÕES ---
  getSettings() {
    return this.data.settings;
  }

  saveSettings(newSettings) {
    this.data.settings = { ...this.data.settings, ...newSettings };
    this.save();
  }

  getGeminiApiKey() {
    return this.data.settings?.geminiApiKey || (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GEMINI_API_KEY) || '';
  }

  setGeminiApiKey(key) {
    this.saveSettings({ geminiApiKey: (key || '').trim() });
  }

  // --- EXPORTAR / IMPORTAR BACKUP ---
  exportBackup() {
    return JSON.stringify(this.data, null, 2);
  }

  importBackup(jsonString) {
    try {
      const parsed = JSON.parse(jsonString);
      if (!parsed.clients || !parsed.loans || !parsed.installments) {
        throw new Error('Formato de arquivo de backup inválido.');
      }
      this.data = parsed;
      this.data.cashFlows = this.data.cashFlows || [];
      this.data.auditLogs = this.data.auditLogs || [];
      this.save();
      return true;
    } catch (err) {
      throw new Error('Falha ao restaurar dados: ' + err.message);
    }
  }

  // --- SEED DESATIVADO PERMANENTEMENTE ---
  loadSeedData() {
    // REGRA DO USUÁRIO: Proibido criar dados fictícios automaticamente.
    console.warn('[REGRA DO SISTEMA]: Geração de dados fictícios foi desativada permanentemente.');
  }
}

export const state = new StateManager();
