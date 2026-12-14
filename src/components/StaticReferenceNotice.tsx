import React from 'react';
import { AlertTriangle, Database } from 'lucide-react';

interface StaticReferenceNoticeProps {
  /** O que esta tela mostra com base nesses dados */
  what: string;
  /**
   * Data em que o robô diário gerou os dados (ISO). Sem ela, a tela está usando a tabela
   * de referência fixa embutida no código.
   */
  generatedAt?: string | null;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Sao_Paulo' });
}

/**
 * Aviso sobre a origem dos números da tela: dados diários (CVM + cotações de fechamento)
 * ou tabela de referência estática.
 */
export const StaticReferenceNotice: React.FC<StaticReferenceNoticeProps> = ({ what, generatedAt }) => (
  <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-4">
    {generatedAt ? (
      <div
        role="note"
        className="flex items-start gap-3 rounded-[12px] border border-[#3ddc97]/30 bg-[#3ddc97]/5 px-4 py-3 text-xs text-[#c2b9ac]"
      >
        <Database className="w-4 h-4 mt-0.5 shrink-0 text-[#3ddc97]" aria-hidden="true" />
        <p className="leading-relaxed">
          <strong className="font-mono uppercase tracking-wider text-[#f5efe6]">
            Dados de {formatDate(generatedAt)}.
          </strong>{' '}
          {what} usa indicadores calculados pela NorteInvest a partir das demonstrações e informes entregues à
          CVM (Dados Abertos, licença ODbL) e cotações de fechamento. Os dados são atualizados uma vez por dia,{' '}
          <strong>não em tempo real</strong>. Conteúdo educacional, não é recomendação de investimento.
        </p>
      </div>
    ) : (
      <div
        role="note"
        className="flex items-start gap-3 rounded-[12px] border border-[#d4af6a]/35 bg-[#d4af6a]/10 px-4 py-3 text-xs text-[#f0d9a8]"
      >
        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-[#d4af6a]" aria-hidden="true" />
        <p className="leading-relaxed">
          <strong className="font-mono uppercase tracking-wider">Dados de referência estáticos.</strong>{' '}
          {what} usa uma tabela fixa de preços e indicadores, <strong>não atualizada em tempo real</strong> e
          que pode estar desatualizada. Serve apenas para fins educacionais e de demonstração das ferramentas;
          não use estes números para decidir investimentos. Para a cotação atual, consulte a página do ativo.
        </p>
      </div>
    )}
  </div>
);
