// src/js/finance.js
// Motor de Cálculo Financeiro: Tabela Price, SAC, Juros Simples, Só Juros e Encargos de Atraso

/**
 * Gera o cronograma de parcelas com base nos parâmetros do empréstimo.
 * 
 * @param {Object} params
 * @param {number} params.principal - Valor do empréstimo (PV)
 * @param {number} params.interestRate - Taxa de juros percentual (ex: 10 para 10%)
 * @param {string} params.interestType - 'price', 'sac', 'simple', 'interest_only'
 * @param {string} params.periodicity - 'daily', 'weekly', 'biweekly', 'monthly'
 * @param {number} params.installmentsCount - Número de parcelas (n)
 * @param {string} params.startDate - Data de início/liberação (YYYY-MM-DD)
 * @param {number} params.firstPaymentDays - Dias até a primeira parcela (carência)
 */
function parseLocalDate(dateInput) {
  if (!dateInput) return new Date();
  if (dateInput instanceof Date) return new Date(dateInput.getTime());
  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateInput.trim())) {
    const [y, m, d] = dateInput.trim().split('T')[0].split('-').map(Number);
    if (y && m && d) return new Date(y, m - 1, d, 12, 0, 0);
  }
  return new Date(dateInput);
}

function formatLocalISO(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addMonthsClamped(baseDate, monthsToAdd) {
  const d = new Date(baseDate.getTime());
  const origDay = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + Number(monthsToAdd));
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  d.setDate(Math.min(origDay, lastDay));
  return d;
}

export function calculateAmortizationSchedule(params) {
  const PV = Number(params.principal) || 0;
  const n = parseInt(params.installmentsCount, 10) || 1;
  const ratePct = Number(params.interestRate) || 0;
  const i = ratePct / 100;
  const type = params.interestType || 'price';
  const periodicity = params.periodicity || 'monthly';
  const startDate = parseLocalDate(params.startDate || new Date());
  const graceDays = parseInt(params.firstPaymentDays, 10) || 0;

  let schedule = [];
  let totalInterest = 0;
  let totalPayable = 0;

  // Função auxiliar para calcular data de cada parcela sem deslocamento de fuso UTC
  function getDueDate(index) {
    let d = new Date(startDate.getTime());

    // Se houver carência específica na primeira parcela
    if (index === 1 && graceDays > 0) {
      d.setDate(d.getDate() + graceDays);
      return formatLocalISO(d);
    }

    if (periodicity === 'daily') {
      d.setDate(d.getDate() + (graceDays > 0 ? graceDays + (index - 1) : index));
    } else if (periodicity === 'weekly') {
      d.setDate(d.getDate() + (graceDays > 0 ? graceDays + (index - 1) * 7 : index * 7));
    } else if (periodicity === 'biweekly') {
      d.setDate(d.getDate() + (graceDays > 0 ? graceDays + (index - 1) * 15 : index * 15));
    } else { // monthly
      d = addMonthsClamped(d, index);
      if (graceDays > 0) {
        d.setDate(d.getDate() + graceDays);
      }
    }
    return formatLocalISO(d);
  }

  if (type === 'price') {
    // Tabela Price: Parcelas Iguais (PMT)
    let PMT = 0;
    if (i === 0) {
      PMT = PV / n;
    } else {
      PMT = PV * (i * Math.pow(1 + i, n)) / (Math.pow(1 + i, n) - 1);
    }

    let remainingBalance = PV;

    for (let k = 1; k <= n; k++) {
      const interest = remainingBalance * i;
      let amortization = PMT - interest;
      
      // Ajuste na última parcela para zerar resíduos de centavos
      if (k === n) {
        amortization = remainingBalance;
        PMT = amortization + interest;
      }

      remainingBalance = Math.max(0, remainingBalance - amortization);
      totalInterest += interest;
      totalPayable += PMT;

      schedule.push({
        number: k,
        dueDate: getDueDate(k),
        installmentAmount: round(PMT),
        interestAmount: round(interest),
        amortizationAmount: round(amortization),
        remainingBalance: round(remainingBalance)
      });
    }

  } else if (type === 'sac') {
    // Tabela SAC: Amortização Constante (A = PV / n)
    const constantAmortization = PV / n;
    let remainingBalance = PV;

    for (let k = 1; k <= n; k++) {
      const interest = remainingBalance * i;
      let amortization = constantAmortization;
      
      if (k === n) {
        amortization = remainingBalance;
      }
      
      const PMT = amortization + interest;
      remainingBalance = Math.max(0, remainingBalance - amortization);
      totalInterest += interest;
      totalPayable += PMT;

      schedule.push({
        number: k,
        dueDate: getDueDate(k),
        installmentAmount: round(PMT),
        interestAmount: round(interest),
        amortizationAmount: round(amortization),
        remainingBalance: round(remainingBalance)
      });
    }

  } else if (type === 'simple') {
    // Juros Simples: J = PV * i * n. Total = PV + J. Parcela = Total / n
    const interestPerPeriod = PV * i;
    const amortizationPerPeriod = PV / n;
    const PMT = amortizationPerPeriod + interestPerPeriod;
    let remainingBalance = PV;

    for (let k = 1; k <= n; k++) {
      let amortization = amortizationPerPeriod;
      if (k === n) {
        amortization = remainingBalance;
      }
      remainingBalance = Math.max(0, remainingBalance - amortization);
      totalInterest += interestPerPeriod;
      totalPayable += PMT;

      schedule.push({
        number: k,
        dueDate: getDueDate(k),
        installmentAmount: round(PMT),
        interestAmount: round(interestPerPeriod),
        amortizationAmount: round(amortization),
        remainingBalance: round(remainingBalance)
      });
    }

  } else if (type === 'interest_only' || type === 'vando_rollover') {
    // Modelo Seu Vando / Só Juros: Durante os períodos cobra-se 20% de juros. No final, devolve o principal. Se renovar, rola os juros para o próximo mês.
    const interestPerPeriod = PV * i;

    for (let k = 1; k <= n; k++) {
      const isLast = (k === n);
      const amortization = isLast ? PV : 0;
      const PMT = interestPerPeriod + amortization;
      const remainingBalance = isLast ? 0 : PV;

      totalInterest += interestPerPeriod;
      totalPayable += PMT;

      schedule.push({
        number: k,
        dueDate: getDueDate(k),
        installmentAmount: round(PMT),
        interestAmount: round(interestPerPeriod),
        amortizationAmount: round(amortization),
        remainingBalance: round(remainingBalance)
      });
    }
  }

  return {
    principal: round(PV),
    totalInterest: round(totalInterest),
    totalPayable: round(totalPayable),
    schedule
  };
}

/**
 * Retorna as opções de cálculo de atraso combinando configurações do contrato e globais.
 */
export function getLoanLateOptions(loan = {}, settings = {}) {
  return {
    penaltyRate: Number(loan?.penaltyRate ?? settings?.defaultPenaltyRate ?? 2),
    dailyInterestRate: Number(loan?.dailyInterestRate ?? settings?.defaultDailyRate ?? 0.1),
    lateFeeMode: loan?.lateFeeMode || settings?.defaultLateFeeMode || 'standard',
    dailyDivisor: Math.max(1, Number(loan?.lateDailyDivisor ?? settings?.defaultLateDailyDivisor ?? 30))
  };
}

/**
 * Calcula encargos de atraso:
 * - 'standard': Multa fixa (%) + Mora diária simples (%)
 * - 'daily_compound': Juros compostos diários sobre o valor total (Total ÷ divisor por dia, ex: ÷ 30 = +400, +413,33...)
 */
export function calculateLateCharges(installment, targetDate = new Date(), penaltyRate = 2, dailyInterestRate = 0.1, options = {}) {
  const dueDate = parseLocalDate(installment.dueDate);
  dueDate.setHours(0, 0, 0, 0);

  const checkDate = parseLocalDate(targetDate);
  checkDate.setHours(0, 0, 0, 0);

  const diffTime = checkDate.getTime() - dueDate.getTime();
  const daysOverdue = Math.max(0, Math.round(diffTime / (1000 * 60 * 60 * 24)));

  const lateFeeMode = options?.lateFeeMode || 'standard';
  const dailyDivisor = Math.max(1, Number(options?.dailyDivisor ?? 30));
  const effPenaltyRate = Math.max(0, Number(penaltyRate ?? 2));
  const effDailyRate = Math.max(0, Number(dailyInterestRate ?? 0.1));
  const baseAmount = Math.max(0, Number(installment.installmentAmount) - Number(installment.paidAmount || 0));

  if (daysOverdue <= 0 || baseAmount <= 0) {
    return {
      daysOverdue: 0,
      penaltyAmount: 0,
      dailyInterestAmount: 0,
      totalLateCharges: 0,
      totalUpdatedAmount: round(baseAmount),
      mode: lateFeeMode,
      dailyDivisor,
      dailyBreakdown: []
    };
  }

  if (lateFeeMode === 'daily_compound') {
    let runningTotal = round(baseAmount);
    const dailyBreakdown = [];
    const maxDays = Math.min(daysOverdue, 3650);

    for (let day = 1; day <= maxDays; day++) {
      const fee = round(runningTotal / dailyDivisor);
      runningTotal = round(runningTotal + fee);
      if (day <= 31) {
        dailyBreakdown.push({ day, fee, total: runningTotal });
      }
    }

    const totalLateCharges = round(Math.max(0, runningTotal - baseAmount));
    return {
      daysOverdue,
      penaltyAmount: 0,
      dailyInterestAmount: totalLateCharges,
      totalLateCharges,
      totalUpdatedAmount: runningTotal,
      mode: 'daily_compound',
      dailyDivisor,
      dailyBreakdown
    };
  }

  // Multa fixa percentual (ex: 2%)
  const penaltyAmount = baseAmount * (effPenaltyRate / 100);

  // Mora diária (ex: 0.1% ao dia)
  const dailyInterestAmount = baseAmount * (effDailyRate / 100) * daysOverdue;

  const totalLateCharges = penaltyAmount + dailyInterestAmount;
  const totalUpdatedAmount = baseAmount + totalLateCharges;

  return {
    daysOverdue,
    penaltyAmount: round(penaltyAmount),
    dailyInterestAmount: round(dailyInterestAmount),
    totalLateCharges: round(totalLateCharges),
    totalUpdatedAmount: round(totalUpdatedAmount),
    mode: 'standard',
    dailyDivisor,
    dailyBreakdown: []
  };
}

/**
 * Extrai a composição real (principal vs juros vs mora) de um registro de pagamento ou rolagem.
 * Trata corretamente rolagens onde o cliente paga apenas os 20% de juros sem amortizar o principal.
 */
export function extractPaymentBreakdown(rec, inst) {
  const total = Number(rec ? (rec.amount ?? 0) : (inst?.paidAmount || inst?.installmentAmount || 0));
  const lateCharges = Number(rec?.lateChargesPaid || 0);
  const discount = Number(rec?.discount || 0);

  if (rec && rec.type === 'interest_rollover') {
    const principal = Number(rec.principalAmortized || 0);
    const interest = rec.interestPaid !== undefined
      ? Number(rec.interestPaid || 0)
      : Math.max(0, round(total - principal - lateCharges));
    return {
      isRollover: true,
      principal: round(principal),
      interest: round(interest),
      lateCharges: round(lateCharges),
      discount: round(discount),
      total: round(total)
    };
  }

  const basePaid = Math.max(0, total - lateCharges);
  const instTotal = Number(inst?.installmentAmount || 0);
  const instInterest = Number(inst?.interestAmount || 0);

  if (instTotal > 0 && instInterest >= 0) {
    const interestRatio = Math.min(1, instInterest / instTotal);
    const interest = round(basePaid * interestRatio);
    const principal = round(Math.max(0, basePaid - interest));
    return {
      isRollover: false,
      principal,
      interest,
      lateCharges: round(lateCharges),
      discount: round(discount),
      total: round(total)
    };
  }

  return {
    isRollover: false,
    principal: round(basePaid),
    interest: 0,
    lateCharges: round(lateCharges),
    discount: round(discount),
    total: round(total)
  };
}

function round(val) {
  return Math.round((Number(val) + Number.EPSILON) * 100) / 100;
}
