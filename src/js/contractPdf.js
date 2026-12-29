// src/js/contractPdf.js
// Gerador Real de Arquivo PDF Oficial (.pdf) para Assinatura Eletrônica GOV.BR (assinador.iti.br)
// Compatível com Android, iPhone, WhatsApp Browser e Desktop - Vando Motos Locadora LTDA

import { jsPDF } from 'jspdf';
import { formatBRL, formatDate, formatDateExtenso, numeroParaExtenso } from './utils.js';

function sanitizeFileSlug(name) {
  return String(name || 'cliente')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'cliente';
}

function getMesCapitalizado(dateInput) {
  const ext = formatDateExtenso(dateInput);
  if (!ext.mes) return '';
  return ext.mes.charAt(0).toUpperCase() + ext.mes.slice(1);
}

/**
 * Gera um PDF A4 autêntico contendo a Nota Promissória e o Contrato de Confissão de Dívida
 * pronto para upload no Assinador Oficial GOV.BR (https://assinador.iti.br/).
 */
export function generateContractPdf({ loan = {}, client = {}, installments = [], settings = {}, docMode = 'both' }) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = 210;
  const margin = 15;
  const contentWidth = pageWidth - margin * 2;

  const praca = settings.creditorCity || 'PORTO VELHO RONDONIA';
  const beneficiario = settings.businessName || 'Vando motos locadora LTDA';
  const cnpjBeneficiario = settings.creditorCpfCnpj || '28.623.431-0001-23';
  const totalPayable = Number(loan.totalPayable || loan.principal || 0);
  const principal = Number(loan.principal || 0);
  const interestRate = Number(loan.interestRate || 0);
  const totalCount = Number(loan.installmentsCount || installments.length || 1);

  const listInsts = Array.isArray(installments) && installments.length > 0
    ? installments
    : [{
        number: 1,
        dueDate: loan.dueDate || loan.startDate || new Date().toISOString().split('T')[0],
        installmentAmount: totalPayable
      }];

  const acordo = formatDateExtenso(loan.startDate || new Date());
  const acordoMesCap = getMesCapitalizado(loan.startDate || new Date());
  const firstInst = listInsts[0];
  const g = loan.guarantee && (loan.guarantee.type || loan.guarantee.description || loan.guarantee.plateRenavam || loan.guarantee.identifier) ? loan.guarantee : null;
  const av = loan.guarantor && loan.guarantor.name ? loan.guarantor : null;

  let sig = loan.signature || null;
  if (!sig && loan.id && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(`vando_signed_${loan.id}`);
      if (raw) sig = JSON.parse(raw);
    } catch (e) {}
  }

  let hasWrittenPage = false;

  const drawSignatureBox = (x, y, w, labelName, roleLine) => {
    doc.setDrawColor(19, 81, 180);
    doc.setLineWidth(0.35);
    doc.rect(x, y, w, 19);
    doc.setFillColor(240, 246, 255);
    doc.rect(x + 0.3, y + 0.3, w - 0.6, 18.4, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(19, 81, 180);
    if (sig && labelName === (client.name || 'Devedor')) {
      const sigDate = sig.dateFormatted || (sig.timestamp ? formatDate(sig.timestamp) : '');
      doc.setTextColor(22, 101, 52);
      doc.text('ASSINADO ELETRONICAMENTE', x + w / 2, y + 6.5, { align: 'center' });
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.8);
      doc.text(
        `${sigDate ? `Em ${sigDate}` : ''}${sig.protocol ? ` • Prot: ${sig.protocol}` : ' • GOV.BR'}`,
        x + w / 2,
        y + 11.2,
        { align: 'center' }
      );
    } else {
      doc.text('AREA RESERVADA P/ ASSINATURA GOV.BR', x + w / 2, y + 6.5, { align: 'center' });
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.6);
      doc.setTextColor(71, 85, 105);
      doc.text('Assinador Oficial: https://assinador.iti.br • Lei 14.063/2020', x + w / 2, y + 11, { align: 'center' });
    }

    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.3);
    doc.line(x + 4, y + 23, x + w - 4, y + 23);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.setTextColor(15, 23, 42);
    doc.text(String(labelName || '').slice(0, 42), x + w / 2, y + 27, { align: 'center' });
    if (roleLine) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.2);
      doc.setTextColor(71, 85, 105);
      doc.text(roleLine, x + w / 2, y + 30.8, { align: 'center' });
    }
  };

  // =========================================================================
  // PÁGINA 1: NOTA(S) PROMISSÓRIA(S)
  // =========================================================================
  if (docMode === 'both' || docMode === 'promissory') {
    hasWrittenPage = true;
    const cardsToPrint = docMode === 'promissory' ? listInsts : [firstInst];

    cardsToPrint.forEach((inst, idx) => {
      if (idx > 0 && idx % 2 === 0) {
        doc.addPage();
      }
      const boxY = (idx % 2 === 0) ? 16 : 154;
      const boxH = 124;

      // Borda dupla externa estilo cartório
      doc.setDrawColor(15, 23, 42);
      doc.setLineWidth(0.7);
      doc.rect(margin, boxY, contentWidth, boxH);
      doc.setLineWidth(0.25);
      doc.rect(margin + 1.5, boxY + 1.5, contentWidth - 3, boxH - 3);

      const innerX = margin + 6;
      const innerW = contentWidth - 12;
      const venc = formatDateExtenso(inst.dueDate);
      const mesCap = getMesCapitalizado(inst.dueDate);
      const valorInst = Number(inst.installmentAmount || totalPayable);
      const extenso = numeroParaExtenso(valorInst).toUpperCase();
      const numLabel = totalCount === 1
        ? 'UNICA'
        : `${String(inst.number || 1).padStart(2, '0')} / ${String(totalCount).padStart(2, '0')}`;

      // Cabeçalho da Nota Promissória
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(13);
      doc.setTextColor(15, 23, 42);
      doc.text('NOTA PROMISSORIA', innerX, boxY + 11);
      doc.setFontSize(10);
      doc.text(`N° ${numLabel}`, innerX + 54, boxY + 11);

      // Quadro Vencimento + Valor à direita
      const boxRightX = margin + contentWidth - 78;
      doc.setLineWidth(0.3);
      doc.rect(boxRightX, boxY + 5, 72, 14);
      doc.line(boxRightX, boxY + 12, boxRightX + 72, boxY + 12);
      doc.line(boxRightX + 24, boxY + 5, boxRightX + 24, boxY + 19);

      doc.setFontSize(7.8);
      doc.setFont('helvetica', 'bold');
      doc.text('Vencimento', boxRightX + 2, boxY + 9.8);
      doc.text('Valor', boxRightX + 2, boxY + 16.8);
      doc.setFont('helvetica', 'normal');
      doc.text(`${venc.dia} de ${mesCap} de ${venc.ano}`, boxRightX + 26, boxY + 9.8);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.text(formatBRL(valorInst), boxRightX + 26, boxY + 17);

      // Corpo legal da Nota Promissória
      let curY = boxY + 26;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(15, 23, 42);

      const line1 = `Ao(s) ${venc.dia} dia(s) do mes de ${venc.mes} do ano de ${venc.ano}, pagarei por esta unica via de NOTA PROMISSORIA a ${beneficiario}, inscrito(a) no CNPJ/CPF sob n° ${cnpjBeneficiario}, ou a sua ordem, a quantia liquida e certa de:`;
      const wrapped1 = doc.splitTextToSize(line1, innerW);
      doc.text(wrapped1, innerX, curY);
      curY += wrapped1.length * 4.6 + 2;

      // Quadro do Valor por Extenso
      const wrappedExt = doc.splitTextToSize(extenso, innerW - 6);
      const extBoxH = Math.max(9, wrappedExt.length * 4.5 + 4);
      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(148, 163, 184);
      doc.rect(innerX, curY, innerW, extBoxH, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.8);
      doc.text(wrappedExt, innerX + 3, curY + 5.5);
      curY += extBoxH + 5;

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9.2);
      doc.text(`Em moeda corrente deste pais, pagavel na praca de ${praca}.`, innerX, curY);
      curY += 8;

      // Rodapé: Emitente à esquerda + Assinatura GOV.BR à direita
      const boxEmitW = 86;
      doc.setDrawColor(148, 163, 184);
      doc.rect(innerX, curY, boxEmitW, 33);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8);
      doc.text(`Emitente: ${String(client.name || 'Cliente').slice(0, 34)}`, innerX + 3, curY + 6);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.8);
      doc.text(`CPF/CNPJ: ${client.cpf || 'Nao informado'}`, innerX + 3, curY + 11.5);
      const addrLines = doc.splitTextToSize(`Endereco: ${client.address || 'Nao informado'}`, boxEmitW - 6);
      doc.text(addrLines.slice(0, 2), innerX + 3, curY + 17);
      if (av) {
        doc.text(`Avalista: ${String(av.name).slice(0, 32)}`, innerX + 3, curY + 28);
      }

      const sigX = innerX + boxEmitW + 8;
      const sigW = innerW - boxEmitW - 8;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.text(`${praca}, ${acordo.dia} de ${acordoMesCap} de ${acordo.ano}.`, sigX + sigW / 2, curY + 3, { align: 'center' });
      drawSignatureBox(sigX, curY + 6, sigW, client.name || 'Devedor', `CPF: ${client.cpf || 'N/I'}`);
    });
  }

  // =========================================================================
  // PÁGINA 2: INSTRUMENTO PARTICULAR DE CONFISSÃO DE DÍVIDA
  // =========================================================================
  if (docMode === 'both' || docMode === 'contract') {
    if (hasWrittenPage) {
      doc.addPage();
    }
    let y = 16;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text(beneficiario.toUpperCase(), pageWidth / 2, y, { align: 'center' });
    y += 5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105);
    doc.text(`CNPJ/CPF: ${cnpjBeneficiario} • Praca de Pagamento: ${praca}`, pageWidth / 2, y, { align: 'center' });
    y += 7;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(15, 23, 42);
    doc.text('INSTRUMENTO PARTICULAR DE CONFISSAO DE DIVIDA E MUTUO FINANCEIRO', pageWidth / 2, y, { align: 'center' });
    y += 3;
    doc.setLineWidth(0.5);
    doc.line(margin, y, pageWidth - margin, y);
    y += 7;

    const addSectionText = (title, paragraph) => {
      if (y > 255) {
        doc.addPage();
        y = 18;
      }
      if (title) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(9.2);
        doc.setTextColor(15, 23, 42);
        doc.text(title, margin, y);
        y += 4.5;
      }
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.8);
      doc.setTextColor(30, 41, 59);
      const lines = doc.splitTextToSize(paragraph, contentWidth);
      doc.text(lines, margin, y);
      y += lines.length * 4.2 + 3.5;
    };

    addSectionText(
      '1. QUALIFICACAO DAS PARTES',
      `CREDOR(A): ${beneficiario}, pessoa juridica/fisica inscrita no CNPJ/CPF sob n° ${cnpjBeneficiario}, com praca de pagamento em ${praca}.\n` +
      `DEVEDOR(A): ${client.name || 'Cliente'}, inscrito(a) no CPF/CNPJ sob n° ${client.cpf || 'Nao informado'}, telefone ${client.phone || 'Nao informado'}, residente em ${client.address || 'Nao informado'}.` +
      (av ? `\nAVALISTA / FIADOR SOLIDARIO: ${av.name}, CPF ${av.cpf || 'N/I'}, Tel. ${av.phone || 'N/I'}.` : '')
    );

    const lateClause = loan.lateFeeMode === 'daily_compound'
      ? `Em caso de atraso apos o vencimento, incidirao juros diarios compostos calculados sobre o saldo total atualizado pelo divisor de ${loan.lateDailyDivisor || 30} dias ao dia, sem prejuizo da execucao integral do titulo.`
      : `O atraso no pagamento acarretara multa moratoria de ${loan.penaltyRate ?? 2}% e juros diarios de ${loan.dailyInterestRate ?? 0.1}% ao dia, facultando ao CREDOR o vencimento antecipado da divida.`;

    addSectionText(
      '2. DO OBJETO E DA CONFISSAO DE DIVIDA',
      `O(A) DEVEDOR(A) confessa e reconhece dever ao(a) CREDOR(A) a quantia liquida e certa total de ${formatBRL(totalPayable)} (${numeroParaExtenso(totalPayable)}), originaria de mutuo financeiro no capital principal de ${formatBRL(principal)} acrescido de juros pactuados de ${interestRate}% (${totalCount === 1 ? 'pagamento unico' : `parcelado em ${totalCount}x`}).`
    );

    // Quadro resumo de parcelas
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(15, 23, 42);
    doc.text('CRONOGRAMA DE VENCIMENTOS:', margin, y);
    y += 4;

    listInsts.slice(0, 12).forEach((inst) => {
      if (y > 260) {
        doc.addPage();
        y = 18;
      }
      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(203, 213, 225);
      doc.rect(margin, y, contentWidth, 6.2, 'FD');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.2);
      doc.setTextColor(15, 23, 42);
      const nLbl = totalCount === 1 ? 'Parcela Unica' : `Parcela #${String(inst.number).padStart(2, '0')}/${String(totalCount).padStart(2, '0')}`;
      doc.text(`${nLbl} — Vencimento: ${formatDate(inst.dueDate)}`, margin + 3, y + 4.3);
      doc.setFont('helvetica', 'bold');
      doc.text(formatBRL(inst.installmentAmount), pageWidth - margin - 3, y + 4.3, { align: 'right' });
      y += 6.2;
    });
    y += 5;

    if (g) {
      addSectionText(
        '3. DA GARANTIA CONTRATUAL',
        `O(A) DEVEDOR(A) vincula em garantia do fiel cumprimento desta obrigacao o bem descrito como: ${g.type || 'Bem'} — ${g.description || 'Conforme acordo'}${g.identifier || g.plateRenavam ? ` (${g.identifier || g.plateRenavam})` : ''}${g.value || g.estimatedValue ? `, avaliado em ${formatBRL(g.value || g.estimatedValue)}` : ''}.`
      );
    }

    addSectionText(
      `${g ? '4' : '3'}. DO INADIMPLEMENTO E FORO`,
      `${lateClause} As partes reconhecem a plena validade juridica da assinatura eletronica avancada via plataforma GOV.BR (https://assinador.iti.br) nos termos da Lei Federal n° 14.063/2020 e MP n° 2.200-2/2001, elegendo o foro da comarca de ${praca} para dirimir quaisquer controversias.`
    );

    if (y > 230) {
      doc.addPage();
      y = 20;
    }

    y += 4;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.8);
    doc.setTextColor(15, 23, 42);
    doc.text(`${praca}, ${acordo.dia} de ${acordoMesCap} de ${acordo.ano}.`, margin, y);
    y += 8;

    const halfW = (contentWidth - 10) / 2;
    // Box Credor
    doc.setDrawColor(148, 163, 184);
    doc.rect(margin, y, halfW, 19);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text(beneficiario, margin + halfW / 2, y + 8, { align: 'center' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.text(`CNPJ/CPF: ${cnpjBeneficiario}`, margin + halfW / 2, y + 13, { align: 'center' });
    doc.setDrawColor(15, 23, 42);
    doc.line(margin + 4, y + 23, margin + halfW - 4, y + 23);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.2);
    doc.text('CREDOR(A) / BENEFICIARIO', margin + halfW / 2, y + 27, { align: 'center' });

    // Box Devedor (GOV.BR)
    drawSignatureBox(margin + halfW + 10, y, halfW, client.name || 'Devedor', `DEVEDOR(A) • CPF: ${client.cpf || 'N/I'}`);
  }

  const slug = sanitizeFileSlug(client.name);
  const filename = `Contrato_Promissoria_${slug}.pdf`;
  const blob = doc.output('blob');

  return { doc, blob, filename };
}

/**
 * Baixa ou compartilha o arquivo .pdf real (suporta Android, iOS Share Sheet, WhatsApp Browser e Desktop).
 */
export async function downloadContractPdf(params) {
  const { blob, filename } = generateContractPdf(params);
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  if (isIOS && navigator.share) {
    try {
      const pdfFile = new File([blob], filename, { type: 'application/pdf' });
      if (!navigator.canShare || navigator.canShare({ files: [pdfFile] })) {
        await navigator.share({
          files: [pdfFile],
          title: 'Contrato e Nota Promissória (Gov.br)',
          text: `Salve este PDF no aparelho e envie no site assinador.iti.br para assinar pelo Gov.br.`
        });
        return { method: 'share', filename, size: blob.size };
      }
    } catch (err) {
      if (err && err.name === 'AbortError') {
        return { method: 'cancelled', filename, size: blob.size };
      }
    }
  }

  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);

  return { method: 'download', filename, size: blob.size };
}
