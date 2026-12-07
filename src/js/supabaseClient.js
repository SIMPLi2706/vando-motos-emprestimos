// src/js/supabaseClient.js
// Cliente Supabase e Mecanismo de Sincronização em Nuvem (PostgreSQL) - Vando Motos Locadora LTDA

import { createClient } from '@supabase/supabase-js';

let supabaseInstance = null;
let realtimeChannel = null;

const STORAGE_URL_KEY = 'vandomotos_supabase_url';
const STORAGE_KEY_KEY = 'vandomotos_supabase_key';
const DEFAULT_SUPABASE_URL = 'https://xhpqzvddhmauuelqmmrp.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhocHF6dmRkaG1hdXVlbHFtbXJwIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTIxOTUxMTYsImV4cCI6MjEwNzc3MTExNn0.yEyBq0iw1zfSfE9HBKrTISudvdr5D-LfRlrGuDDImLM';

/**
 * Retorna as credenciais configuradas de forma segura dentro do projeto
 */
export function getSupabaseConfig() {
  const url = (import.meta.env?.VITE_SUPABASE_URL || localStorage.getItem(STORAGE_URL_KEY) || DEFAULT_SUPABASE_URL).trim();
  const key = (import.meta.env?.VITE_SUPABASE_ANON_KEY || localStorage.getItem(STORAGE_KEY_KEY) || DEFAULT_SUPABASE_ANON_KEY).trim();
  return { url, key };
}

/**
 * Salva as credenciais do Supabase no navegador
 */
export function saveSupabaseConfig(url, key) {
  const cleanUrl = (url || '').trim();
  const cleanKey = (key || '').trim();

  if (cleanUrl) {
    localStorage.setItem(STORAGE_URL_KEY, cleanUrl);
  } else {
    localStorage.removeItem(STORAGE_URL_KEY);
  }

  if (cleanKey) {
    localStorage.setItem(STORAGE_KEY_KEY, cleanKey);
  } else {
    localStorage.removeItem(STORAGE_KEY_KEY);
  }

  // Reseta instância anterior
  supabaseInstance = null;
  if (realtimeChannel) {
    realtimeChannel.unsubscribe();
    realtimeChannel = null;
  }
}

/**
 * Verifica se o Supabase está configurado
 */
export function isSupabaseConfigured() {
  const { url, key } = getSupabaseConfig();
  return !!(url && key && url.startsWith('http'));
}

/**
 * Retorna ou inicializa o cliente Supabase
 */
export function getSupabase() {
  if (supabaseInstance) return supabaseInstance;

  const { url, key } = getSupabaseConfig();
  if (!url || !key || !url.startsWith('http')) {
    return null;
  }

  try {
    supabaseInstance = createClient(url, key, {
      auth: { persistSession: false },
      realtime: { params: { eventsPerSecond: 10 } }
    });
    return supabaseInstance;
  } catch (err) {
    console.error('Erro ao inicializar cliente Supabase:', err);
    return null;
  }
}

/**
 * Testa a conexão com o Supabase
 */
export async function testSupabaseConnection() {
  const client = getSupabase();
  if (!client) {
    return { success: false, error: 'Supabase não configurado. Forneça URL e Chave Anon.' };
  }

  try {
    const { data, error } = await client.from('clients').select('id').limit(1);
    if (error) throw error;
    return { success: true, message: 'Conexão estabelecida com sucesso com o banco de dados PostgreSQL!' };
  } catch (err) {
    return { success: false, error: err.message || 'Falha ao conectar. Verifique o esquema SQL e as chaves.' };
  }
}

/**
 * Envia todos os dados locais atuais (clientes, empréstimos, parcelas, configs) para o Supabase
 */
export async function pushAllToSupabase(localData) {
  const client = getSupabase();
  if (!client) throw new Error('Supabase não conectado.');

  const deleted = localData.deletedEntities || {};
  const delClients = deleted.clients || {};
  const delLoans = deleted.loans || {};
  const delInsts = deleted.installments || {};
  const delCashFlows = deleted.cashFlows || {};

  // Filtra registros ativos respeitando tombstones de exclusão e integridade referencial
  const activeClients = (localData.clients || []).filter(c => !delClients[c.id]);
  const activeClientIds = new Set(activeClients.map(c => c.id));

  const activeLoans = (localData.loans || []).filter(
    l => !delLoans[l.id] && !delClients[l.clientId] && activeClientIds.has(l.clientId)
  );
  const activeLoanIds = new Set(activeLoans.map(l => l.id));

  const activeInstallments = (localData.installments || []).filter(
    i => !delInsts[i.id] && !delLoans[i.loanId] && !delClients[i.clientId] && activeLoanIds.has(i.loanId)
  );

  // 1. Clientes
  if (activeClients.length > 0) {
    const payloadClients = activeClients.map(c => ({
      id: c.id,
      name: c.name,
      cpf: c.cpf || null,
      phone: c.phone || null,
      address: c.address || null,
      notes: c.notes || null,
      credit_limit: Number(c.creditLimit || 0),
      created_at: c.createdAt || new Date().toISOString(),
      updated_at: c.updatedAt || c.createdAt || new Date().toISOString()
    }));

    const { error: errCli } = await client.from('clients').upsert(payloadClients, { onConflict: 'id' });
    if (errCli) throw new Error(`Erro ao enviar clientes: ${errCli.message}`);
  }

  // 2. Empréstimos
  if (activeLoans.length > 0) {
    const payloadLoans = activeLoans.map(l => ({
      id: l.id,
      client_id: l.clientId,
      principal: Number(l.principal || 0),
      interest_rate: Number(l.interestRate || 0),
      interest_type: l.interestType || 'price',
      periodicity: l.periodicity || 'monthly',
      installments_count: Number(l.installmentsCount || 1),
      start_date: l.startDate || '',
      total_payable: Number(l.totalPayable || 0),
      total_interest: Number(l.totalInterest || 0),
      penalty_rate: Number(l.penaltyRate ?? 2.0),
      daily_interest_rate: Number(l.dailyInterestRate ?? 0.1),
      first_payment_days: Number(l.firstPaymentDays || 0),
      notes: l.notes || '',
      status: l.status || 'active',
      created_at: l.createdAt || new Date().toISOString(),
      updated_at: l.updatedAt || l.createdAt || new Date().toISOString()
    }));

    const { error: errLoans } = await client.from('loans').upsert(payloadLoans, { onConflict: 'id' });
    if (errLoans) throw new Error(`Erro ao enviar empréstimos: ${errLoans.message}`);
  }

  // 3. Parcelas
  if (activeInstallments.length > 0) {
    const payloadInsts = activeInstallments.map(i => ({
      id: i.id,
      loan_id: i.loanId,
      client_id: i.clientId,
      number: Number(i.number || 1),
      due_date: i.dueDate || '',
      installment_amount: Number(i.installmentAmount || 0),
      amortization_amount: Number(i.amortizationAmount || 0),
      interest_amount: Number(i.interestAmount || 0),
      paid_amount: Number(i.paidAmount || 0),
      paid_date: i.paidDate || null,
      status: i.status || 'pending',
      payment_method: i.paidMethod || i.paymentMethod || null,
      payment_history: i.paymentHistory || [],
      updated_at: i.updatedAt || i.createdAt || new Date().toISOString()
    }));

    // Envia em blocos para evitar limites de payload
    const CHUNK_SIZE = 100;
    for (let idx = 0; idx < payloadInsts.length; idx += CHUNK_SIZE) {
      const chunk = payloadInsts.slice(idx, idx + CHUNK_SIZE);
      const { error: errInst } = await client.from('installments').upsert(chunk, { onConflict: 'id' });
      if (errInst) throw new Error(`Erro ao enviar parcelas: ${errInst.message}`);
    }
  }

  // 4. Configurações e Extensões JSONB
  if (localData.settings) {
    const { error: errSet } = await client.from('settings').upsert({
      id: 'global',
      data: localData.settings,
      updated_at: new Date().toISOString()
    }, { onConflict: 'id' });
    if (errSet) throw new Error(`Erro ao enviar configurações: ${errSet.message}`);
  }

  // 5. Extensões (Garantias, Avalistas, Assinaturas, Bloqueios, Promessas, Rolagens, Fluxo de Caixa, Auditoria, Exclusões)
  const clientExtras = {};
  activeClients.forEach(c => {
    if (c.blocked || c.blockedReason || c.referredBy) {
      clientExtras[c.id] = {
        blocked: !!c.blocked,
        blockedReason: c.blockedReason || '',
        blockedAt: c.blockedAt || null,
        referredBy: c.referredBy || ''
      };
    }
  });

  const loanExtras = {};
  const attachmentsByLoan = {};
  activeLoans.forEach(l => {
    if (l.guarantee || l.guarantor || l.disbursementMethod || l.signature || l.signedAt || l.signProtocol || l.operatorName || l.settledEarlyDiscount || l.isRenegotiation || (l.lateFeeMode && l.lateFeeMode !== 'standard') || (l.lateDailyDivisor && l.lateDailyDivisor !== 30)) {
      loanExtras[l.id] = {
        guarantee: l.guarantee || null,
        guarantor: l.guarantor || null,
        disbursementMethod: l.disbursementMethod || 'PIX',
        signature: l.signature || null,
        signedAt: l.signedAt || null,
        signProtocol: l.signProtocol || null,
        operatorId: l.operatorId || null,
        operatorName: l.operatorName || null,
        settledEarlyDiscount: Number(l.settledEarlyDiscount || 0),
        isRenegotiation: !!l.isRenegotiation,
        lateFeeMode: l.lateFeeMode || 'standard',
        lateDailyDivisor: Number(l.lateDailyDivisor || 30)
      };
    }
    if (l.attachments && l.attachments.length > 0) {
      attachmentsByLoan[l.id] = l.attachments;
    }
  });

  const installmentExtras = {};
  activeInstallments.forEach(i => {
    if (
      i.promisedDate ||
      i.promiseNote ||
      i.rolloverCount ||
      i.rolloverInterestPaid ||
      i.previousDueDate ||
      i.notes ||
      i.paidMethod ||
      i.paymentMethod
    ) {
      installmentExtras[i.id] = {
        promisedDate: i.promisedDate || null,
        promiseNote: i.promiseNote || '',
        promiseCreatedAt: i.promiseCreatedAt || null,
        promiseOperator: i.promiseOperator || null,
        rolloverCount: Number(i.rolloverCount || 0),
        rolloverInterestPaid: Number(i.rolloverInterestPaid || 0),
        previousDueDate: i.previousDueDate || null,
        notes: i.notes || '',
        paidMethod: i.paidMethod || i.paymentMethod || null
      };
    }
  });

  const extensionsPayload = {
    clientExtras,
    loanExtras,
    installmentExtras,
    cashFlows: (localData.cashFlows || []).filter(cf => !delCashFlows[cf.id]),
    auditLogs: (localData.auditLogs || []).slice(0, 300),
    deletedEntities: {
      clients: delClients,
      loans: delLoans,
      installments: delInsts,
      cashFlows: delCashFlows
    }
  };

  const { error: errExt } = await client.from('settings').upsert({
    id: 'extensions',
    data: extensionsPayload,
    updated_at: new Date().toISOString()
  }, { onConflict: 'id' });
  if (errExt) throw new Error(`Erro ao enviar extensões: ${errExt.message}`);

  if (Object.keys(attachmentsByLoan).length > 0) {
    const { error: errAtt } = await client.from('settings').upsert({
      id: 'attachments',
      data: { byLoan: attachmentsByLoan },
      updated_at: new Date().toISOString()
    }, { onConflict: 'id' });
    if (errAtt) throw new Error(`Erro ao enviar anexos: ${errAtt.message}`);
  } else {
    await client.from('settings').delete().eq('id', 'attachments');
  }

  return { success: true, count: { clients: activeClients.length, loans: activeLoans.length, installments: activeInstallments.length } };
}

/**
 * Puxa todos os dados do Supabase e retorna a estrutura unificada para o StateManager
 */
export async function pullAllFromSupabase() {
  const client = getSupabase();
  if (!client) throw new Error('Supabase não conectado.');

  const [resCli, resLoans, resInsts, resSettingsAll] = await Promise.all([
    client.from('clients').select('*').order('created_at', { ascending: false }),
    client.from('loans').select('*').order('created_at', { ascending: false }),
    client.from('installments').select('*').order('number', { ascending: true }),
    client.from('settings').select('*').in('id', ['global', 'extensions', 'attachments'])
  ]);

  if (resCli.error) throw resCli.error;
  if (resLoans.error) throw resLoans.error;
  if (resInsts.error) throw resInsts.error;

  const settingsRows = resSettingsAll.data || [];
  const globalRow = settingsRows.find(r => r.id === 'global');
  const extRow = settingsRows.find(r => r.id === 'extensions');
  const attRow = settingsRows.find(r => r.id === 'attachments');

  const extData = (extRow && extRow.data) || {};
  const attData = (attRow && attRow.data && attRow.data.byLoan) || {};

  const clients = (resCli.data || []).map(c => {
    const ex = (extData.clientExtras && extData.clientExtras[c.id]) || {};
    return {
      id: c.id,
      name: c.name,
      cpf: c.cpf || '',
      phone: c.phone || '',
      address: c.address || '',
      notes: c.notes || '',
      creditLimit: Number(c.credit_limit || 0),
      createdAt: c.created_at,
      updatedAt: c.updated_at || c.created_at,
      blocked: !!ex.blocked,
      blockedReason: ex.blockedReason || '',
      blockedAt: ex.blockedAt || null,
      referredBy: ex.referredBy || ''
    };
  });

  const loans = (resLoans.data || []).map(l => {
    const ex = (extData.loanExtras && extData.loanExtras[l.id]) || {};
    return {
      id: l.id,
      clientId: l.client_id,
      principal: Number(l.principal || 0),
      interestRate: Number(l.interest_rate || 0),
      interestType: l.interest_type || 'price',
      periodicity: l.periodicity || 'monthly',
      installmentsCount: Number(l.installments_count || 1),
      startDate: l.start_date,
      totalPayable: Number(l.total_payable || 0),
      totalInterest: Number(l.total_interest || 0),
      penaltyRate: Number(l.penalty_rate ?? 2.0),
      dailyInterestRate: Number(l.daily_interest_rate ?? 0.1),
      firstPaymentDays: Number(l.first_payment_days || 0),
      notes: l.notes || '',
      status: l.status || 'active',
      createdAt: l.created_at,
      updatedAt: l.updated_at || l.created_at,
      guarantee: ex.guarantee || null,
      guarantor: ex.guarantor || null,
      disbursementMethod: ex.disbursementMethod || 'PIX',
      signature: ex.signature || null,
      signedAt: ex.signedAt || null,
      signProtocol: ex.signProtocol || null,
      operatorId: ex.operatorId || null,
      operatorName: ex.operatorName || null,
      settledEarlyDiscount: Number(ex.settledEarlyDiscount || 0),
      isRenegotiation: !!ex.isRenegotiation,
      lateFeeMode: ex.lateFeeMode || 'standard',
      lateDailyDivisor: Number(ex.lateDailyDivisor || 30),
      attachments: attData[l.id] || []
    };
  });

  const installments = (resInsts.data || []).map(i => {
    const ex = (extData.installmentExtras && extData.installmentExtras[i.id]) || {};
    const method = i.payment_method || ex.paidMethod || null;
    const hist = Array.isArray(i.payment_history) ? i.payment_history : [];
    const rolloverHist = hist.filter(r => r && r.type === 'interest_rollover');
    const derivedRollCount = rolloverHist.length;
    const derivedRollInterest = rolloverHist.reduce((sum, r) => sum + Number(r.interestPaid !== undefined ? r.interestPaid : (r.amount || 0)), 0);
    return {
      id: i.id,
      loanId: i.loan_id,
      clientId: i.client_id,
      number: Number(i.number || 1),
      dueDate: i.due_date,
      previousDueDate: ex.previousDueDate || null,
      installmentAmount: Number(i.installment_amount || 0),
      amortizationAmount: Number(i.amortization_amount || 0),
      interestAmount: Number(i.interest_amount || 0),
      paidAmount: Number(i.paid_amount || 0),
      paidDate: i.paid_date || null,
      status: i.status || 'pending',
      paidMethod: method,
      paymentMethod: method,
      paymentHistory: hist,
      notes: ex.notes || '',
      rolloverCount: Number(ex.rolloverCount || derivedRollCount || 0),
      rolloverInterestPaid: Number(ex.rolloverInterestPaid || derivedRollInterest || 0),
      promisedDate: ex.promisedDate || null,
      promiseNote: ex.promiseNote || '',
      promiseCreatedAt: ex.promiseCreatedAt || null,
      promiseOperator: ex.promiseOperator || null,
      createdAt: i.created_at,
      updatedAt: i.updated_at || i.created_at
    };
  });

  let settings = null;
  if (globalRow && globalRow.data) {
    settings = globalRow.data;
  }

  return {
    clients,
    loans,
    installments,
    settings,
    cashFlows: extData.cashFlows || [],
    auditLogs: extData.auditLogs || [],
    deletedEntities: extData.deletedEntities || { clients: {}, loans: {}, installments: {}, cashFlows: {} }
  };
}

/**
 * Configura escuta em tempo real (Realtime Channel)
 */
export function setupRealtimeSync(onUpdateCallback) {
  const client = getSupabase();
  if (!client) return null;

  if (realtimeChannel) {
    realtimeChannel.unsubscribe();
    realtimeChannel = null;
  }

  realtimeChannel = client
    .channel('vandomotos-sync-channel')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'installments' }, () => {
      onUpdateCallback('installments');
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'loans' }, () => {
      onUpdateCallback('loans');
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'clients' }, () => {
      onUpdateCallback('clients');
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'settings' }, () => {
      onUpdateCallback('settings');
    })
    .subscribe();

  return realtimeChannel;
}

/**
 * Exclui um cliente e seus dados relacionados do Supabase
 */
export async function deleteClientFromSupabase(clientId) {
  const client = getSupabase();
  if (!client || !clientId) return;

  const { error: errInst } = await client.from('installments').delete().eq('client_id', clientId);
  if (errInst) throw new Error(`Erro ao excluir parcelas do cliente no Supabase: ${errInst.message}`);

  const { error: errLoans } = await client.from('loans').delete().eq('client_id', clientId);
  if (errLoans) throw new Error(`Erro ao excluir empréstimos do cliente no Supabase: ${errLoans.message}`);

  const { error: errCli } = await client.from('clients').delete().eq('id', clientId);
  if (errCli) throw new Error(`Erro ao excluir cliente no Supabase: ${errCli.message}`);
}

/**
 * Exclui um empréstimo e suas parcelas do Supabase
 */
export async function deleteLoanFromSupabase(loanId) {
  const client = getSupabase();
  if (!client || !loanId) return;

  const { error: errInst } = await client.from('installments').delete().eq('loan_id', loanId);
  if (errInst) throw new Error(`Erro ao excluir parcelas do contrato no Supabase: ${errInst.message}`);

  const { error: errLoan } = await client.from('loans').delete().eq('id', loanId);
  if (errLoan) throw new Error(`Erro ao excluir contrato no Supabase: ${errLoan.message}`);
}

/**
 * Zera todas as tabelas no Supabase (limpa clientes, empréstimos e parcelas)
 */
export async function wipeAllFromSupabase() {
  const client = getSupabase();
  if (!client) return;

  try {
    await client.from('installments').delete().neq('id', '___none___');
    await client.from('loans').delete().neq('id', '___none___');
    await client.from('clients').delete().neq('id', '___none___');
    await client.from('settings').delete().in('id', ['extensions', 'attachments']);
  } catch (err) {
    console.error('Erro ao zerar dados no Supabase:', err);
    throw err;
  }
}
