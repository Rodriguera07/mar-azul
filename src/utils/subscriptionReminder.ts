// Fonte única da regra de vencimento da mensalidade do app (sempre dia 02).
// Usada tanto pelo banner (DashboardScreen) quanto pelo lembrete em forma de
// notificação disparado na abertura do app — assim os dois nunca divergem.
export type MensalidadeStatus = 'upcoming' | 'normal';

export const MENSALIDADE_DUE_DAY = 2;

// Aviso simples: aparece só no dia 01 de cada mês, avisando que o
// vencimento (dia 02) está próximo. Nenhum outro dia mostra aviso.
export function getMensalidadeStatus(now: Date): { status: MensalidadeStatus; days: number } {
  const isWarningDay = now.getDate() === MENSALIDADE_DUE_DAY - 1;
  return isWarningDay ? { status: 'upcoming', days: 1 } : { status: 'normal', days: 0 };
}

export function getMensalidadeCopy(_status: MensalidadeStatus, _days: number): { title: string; subtitle: string } {
  return {
    title: 'Mensalidade vence amanhã',
    subtitle: 'O vencimento é sempre todo dia 02. Organize o pagamento com antecedência.',
  };
}
